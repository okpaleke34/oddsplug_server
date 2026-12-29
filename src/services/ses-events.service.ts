import db from '../infrastructure/index';
import logger from '../utils/logger';
import EmailUnsubscribeService from './email-unsubscribe.service';

// What SES reports about the emails we sent (through a configuration set -> SNS -> our endpoint).
// - Permanent bounce: the address does not exist. Broadcasts skip it from now on.
// - Complaint: the person marked our email as spam. Broadcasts skip them from now on.
// SES's own account-level suppression list also stops further sending to these addresses.
// Delivery rows (broadcast_recipients) are matched by the SES message id the mail worker saved.

const RECIPIENT_STATUS = { bounced: 3, complained: 4 } as const;

type Outcome = { type: string; suppressed: string[]; ignored?: string };

const addresses = (list: any): string[] =>
  (Array.isArray(list) ? list : []).map((r) => String(r?.emailAddress ?? '').trim()).filter(Boolean);

async function markDelivery(messageId: unknown, status: number) {
  if (!messageId) return;
  // One recipient per email, so the message id identifies one row
  await db.broadcastRecipient.update({ messageId: String(messageId) } as any, { status } as any);
}

export async function handleSesEvent(event: any): Promise<Outcome> {
  const type = String(event?.eventType ?? event?.notificationType ?? '');
  const messageId = event?.mail?.messageId;
  const unsubscribes = new EmailUnsubscribeService();

  if (type === 'Bounce') {
    if (event?.bounce?.bounceType !== 'Permanent') {
      // Mailbox full, server busy...: SES already retried. Nothing to block.
      return { type, suppressed: [], ignored: `${event?.bounce?.bounceType ?? 'unknown'} bounce` };
    }
    const emails = addresses(event?.bounce?.bouncedRecipients);
    for (const email of emails) await unsubscribes.unsubscribe(email, 'bounce');
    await markDelivery(messageId, RECIPIENT_STATUS.bounced);
    logger.info(`SES: permanent bounce for ${emails.length} address(es), message ${messageId}`);
    return { type, suppressed: emails };
  }

  if (type === 'Complaint') {
    const emails = addresses(event?.complaint?.complainedRecipients);
    for (const email of emails) await unsubscribes.unsubscribe(email, 'complaint');
    await markDelivery(messageId, RECIPIENT_STATUS.complained);
    logger.info(`SES: complaint for ${emails.length} address(es), message ${messageId}`);
    return { type, suppressed: emails };
  }

  return { type, suppressed: [], ignored: 'not a bounce or complaint' };
}
