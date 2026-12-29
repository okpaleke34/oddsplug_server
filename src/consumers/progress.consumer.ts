import amqp from 'amqplib';
import crypto from 'crypto';
import { notifyEmailProgress, storeEmailProgress } from '../controllers/admin.controller';
import { notifyVerificationEmail, storeVerificationEmail } from '../controllers/auth.controller';
import config from '../utils/config';
import { getSocketIO } from '../utils/socket';
import logger from '../utils/logger';

// ─── RabbitMQ ─────────────────────────────────────────────────────────────────
// Email jobs go to two queues, read by the Python mail worker:
//   email_transactional  account emails (welcome, verification, password reset): always read first
//   email_broadcast      broadcasts from the admin page
// Every job holds ONE recipient, so a worker restart never sends a whole batch again.
//
// The worker reports back on two fanout exchanges:
//   email_progress       one message per email: saved once (shared queue), shown live by every API instance
//   global_notification  messages for the admin pages, shown by every API instance
//
// The sender and each listener have their own connection and channel. A lost connection is
// reopened on its own (2s, 4s, 8s ... up to 60s).

export const EMAIL_QUEUES = {
  transactional: 'email_transactional',
  broadcast: 'email_broadcast',
} as const;
export type EmailQueue = keyof typeof EMAIL_QUEUES;

// Account emails: their progress messages update the user's verification state, not the admin page
const ACCOUNT_EMAIL_BATCHES = ['verification-email', 'new-account-email', 'reset-password-email'];

// Shared by every API instance: RabbitMQ gives each message to only one of them, so it is saved once
const PROGRESS_STORE_QUEUE = 'email_progress_store';

const backoff = (attempt: number) => Math.min(60_000, 2_000 * 2 ** Math.min(attempt, 5));

// ─── Sending ──────────────────────────────────────────────────────────────────

let publisher: any = null; // confirm channel
let publisherOpening: Promise<any> | null = null;

async function openPublisher(): Promise<any> {
  const conn = await amqp.connect(config.rabbitMQURL);
  conn.on('error', (err: any) => logger.error(`RabbitMQ (sender) connection error: ${err}`));
  conn.on('close', () => { publisher = null; });
  const ch = await conn.createConfirmChannel();
  ch.on('error', (err: any) => logger.error(`RabbitMQ (sender) channel error: ${err}`));
  ch.on('close', () => { if (publisher === ch) publisher = null; });
  for (const queue of Object.values(EMAIL_QUEUES)) {
    await ch.assertQueue(queue, { durable: true });
  }
  publisher = ch;
  return ch;
}

/** The sender's channel, opened (again) when needed. Several callers at once share one opening. */
async function publisherChannel(): Promise<any> {
  if (publisher) return publisher;
  if (!publisherOpening) {
    publisherOpening = openPublisher().finally(() => { publisherOpening = null; });
  }
  return publisherOpening;
}

/**
 * Put email jobs on a queue and wait until RabbitMQ has stored them (publisher confirms).
 * Throws if RabbitMQ cannot be reached or refuses them, so the caller can report the failure.
 */
export async function publishEmailJobs(queue: EmailQueue, jobs: any[]): Promise<void> {
  if (!jobs.length) return;
  const ch = await publisherChannel();
  for (const job of jobs) {
    const fits = ch.sendToQueue(EMAIL_QUEUES[queue], Buffer.from(JSON.stringify(job)), {
      persistent: true, // survives a RabbitMQ restart
      contentType: 'application/json',
    });
    if (!fits) await new Promise((resolve) => ch.once('drain', resolve)); // the channel's buffer is full: wait
  }
  await ch.waitForConfirms();
}

/** One job per recipient, all sharing the batch's details. */
export function splitPerRecipient(base: Record<string, any>, recipients: any[]): any[] {
  return recipients.map((recipient, index) => ({
    ...base,
    recipients: [recipient],
    total: 1,
    batchTotal: recipients.length,
    batchIndex: index,
  }));
}

// ─── Listening ────────────────────────────────────────────────────────────────

/**
 * Keep a listener running: `setup` gets a fresh channel after each (re)connect.
 * Only one reconnect is ever scheduled at a time, whatever mix of errors and closes happens.
 */
function keepListening(name: string, setup: (ch: any) => Promise<void>) {
  let attempt = 0;
  let waiting = false;

  const retry = (reason: string) => {
    if (waiting) return;
    waiting = true;
    const delay = backoff(attempt++);
    logger.error(`RabbitMQ (${name}): ${reason}. Trying again in ${Math.round(delay / 1000)}s`);
    setTimeout(() => { waiting = false; start(); }, delay);
  };

  const start = async () => {
    let conn: any;
    try {
      conn = await amqp.connect(config.rabbitMQURL);
      conn.on('error', (err: any) => logger.error(`RabbitMQ (${name}) connection error: ${err}`));
      conn.on('close', () => retry('the connection closed'));
      const ch = await conn.createChannel();
      ch.on('error', (err: any) => logger.error(`RabbitMQ (${name}) channel error: ${err}`));
      // A closed channel on a live connection: close the connection too, so 'close' reconnects
      ch.on('close', () => conn.close().catch(() => undefined));
      await setup(ch);
      attempt = 0;
      console.log(`RabbitMQ (${name}): listening`);
    } catch (err) {
      conn?.close().catch(() => undefined);
      retry(`could not start (${err})`);
    }
  };

  start();
}

/** Bind a queue to a fanout exchange and handle its messages one at a time. */
async function consume(ch: any, exchange: string, queue: { name: string; shared: boolean }, handle: (data: any) => Promise<void> | void) {
  await ch.assertExchange(exchange, 'fanout', { durable: true });
  const q = queue.shared
    ? await ch.assertQueue(queue.name, { durable: true })
    : await ch.assertQueue(queue.name, { exclusive: true, autoDelete: true });
  await ch.bindQueue(q.queue, exchange, '');
  await ch.prefetch(1);
  await ch.consume(q.queue, async (msg: any) => {
    if (!msg) return;
    let data: any;
    try {
      data = JSON.parse(msg.content.toString());
    } catch (err) {
      logger.error(`RabbitMQ (${exchange}): unreadable message dropped: ${err}`);
      ch.nack(msg, false, false);
      return;
    }
    try {
      await handle(data);
      ch.ack(msg);
    } catch (err) {
      // Try once more (for example the database was briefly unreachable), then drop it
      logger.error(`RabbitMQ (${exchange}): handling failed${msg.fields.redelivered ? ', dropped' : ', retrying once'}: ${err}`);
      ch.nack(msg, false, !msg.fields.redelivered);
    }
  }, { noAck: false });
}

const isAccountEmail = (data: any) => ACCOUNT_EMAIL_BATCHES.includes(data?.batchId);

let listening = false;

/** Start the RabbitMQ listeners of this API instance (once). */
export function startEmailListeners() {
  if (listening) return;
  listening = true;

  // Saved once: only one API instance gets each message
  keepListening('email progress: save', (ch) =>
    consume(ch, 'email_progress', { name: PROGRESS_STORE_QUEUE, shared: true }, (data) =>
      isAccountEmail(data) ? storeVerificationEmail(data) : storeEmailProgress(data)
    )
  );

  // Shown live by every API instance (each has its own queue)
  keepListening('email progress: live', (ch) =>
    consume(ch, 'email_progress', { name: `notify_q_${crypto.randomUUID()}`, shared: false }, (data) =>
      isAccountEmail(data) ? notifyVerificationEmail(data) : notifyEmailProgress(data)
    )
  );

  keepListening('global notification', (ch) =>
    consume(ch, 'global_notification', { name: `notify_q_${crypto.randomUUID()}`, shared: false }, (data) => {
      const { status, message, timestamp } = data;
      getSocketIO().emit('global_notification', { status, message, timestamp, alertType: status ? 'success' : 'error' });
    })
  );
}
