import crypto from 'crypto';
import config from '../utils/config';
import logger from '../utils/logger';

/**
 * Paystack, from the server only: the secret key never leaves it. Only reads (verify) are done here.
 * Every answer becomes one of these, so the callers never have to read Paystack's raw replies:
 *   success   paid (the caller still compares the amount and currency)
 *   failed / abandoned / ongoing / pending / processing / queued / reversed   not paid (yet)
 *   not_found Paystack has no transaction with this reference (yet): the checkout was never opened, or is open
 *   error     no usable answer (network, Paystack down, key refused): try again later
 */
export type VerifyResult = {
  state: string;
  data?: {
    id?: number | string;
    reference?: string;
    status?: string;
    amount?: number;
    currency?: string;
    paid_at?: string | null;
    channel?: string;
    customer?: { email?: string };
  };
  message?: string;
};

/** True when every MongoDB host is this computer (or a test container named in PAYSTACK_TEST_DB_HOSTS). */
export function isTestDatabase(uri: string, testHosts: string[] = config.paystack.testDbHosts) {
  const m = /^mongodb:\/\/([^/?#]*)/i.exec(String(uri ?? '').trim()); // mongodb+srv:// is always a remote cluster
  if (!m) return false;
  const hosts = m[1].slice(m[1].lastIndexOf('@') + 1).split(',').map((h) => {
    const host = h.trim().toLowerCase();
    return host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.replace(/:\d+$/, '');
  });
  const local = ['localhost', '127.0.0.1', '::1', ...testHosts];
  return hosts.length > 0 && hosts.every((h) => h !== '' && local.includes(h));
}

/** Why payments are off, or null when they work. */
export function paystackBlockReason(): string | null {
  const key = config.paystack.secretKey;
  if (!key) return 'PAYSTACK_SECRET_KEY is not set';
  if (key.startsWith('sk_test_') && !isTestDatabase(config.db.connectionString)) {
    return 'PAYSTACK_SECRET_KEY is a test key (sk_test_) but MongoDB is not on this computer or a test container: ' +
      'payments are off, so a test payment can never give a plan in a real database';
  }
  return null;
}

const warned = new Set<string>();
export const paystackReady = () => {
  const reason = paystackBlockReason();
  if (reason) {
    if (!warned.has(reason)) {
      warned.add(reason);
      logger.error(`${reason}. Payments are refused before checkout, and no payment can be checked.`);
    }
    return false;
  }
  return true;
};

const TIMEOUT_MS = 15_000;

export async function verifyTransaction(reference: string): Promise<VerifyResult> {
  if (!paystackReady()) return { state: 'error', message: paystackBlockReason() ?? 'Payments are off' };
  const url = `${config.paystack.baseURL}/transaction/verify/${encodeURIComponent(reference)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${config.paystack.secretKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error: any) {
    logger.warn(`Paystack verify ${reference}: no answer (${error?.name ?? 'error'})`);
    return { state: 'error', message: 'Paystack did not answer' };
  }
  let body: any = null;
  try { body = await response.json(); } catch { /* not JSON */ }
  const message = typeof body?.message === 'string' ? body.message : '';
  // "Transaction reference not found": the checkout was not (yet) paid. Pending, not an error.
  if (response.status === 404 || (response.status === 400 && /not found/i.test(message))) return { state: 'not_found', message };
  if (response.status === 401 || response.status === 403) {
    logger.error(`Paystack refused the secret key (${response.status}): check PAYSTACK_SECRET_KEY`);
    return { state: 'error', message: 'Paystack refused the key' };
  }
  if (!response.ok || body?.status !== true || !body?.data) {
    logger.warn(`Paystack verify ${reference}: HTTP ${response.status} ${message.slice(0, 120)}`);
    return { state: 'error', message: message || `HTTP ${response.status}` };
  }
  const d = body.data;
  return {
    state: typeof d.status === 'string' ? d.status.toLowerCase() : 'error',
    data: {
      id: d.id,
      reference: d.reference,
      status: d.status,
      amount: Number(d.amount),
      currency: typeof d.currency === 'string' ? d.currency.toUpperCase() : undefined,
      paid_at: d.paid_at ?? d.paidAt ?? null,
      channel: d.channel,
      customer: { email: d.customer?.email },
    },
  };
}

/** The webhook's x-paystack-signature: HMAC-SHA512 of the raw body with the secret key. */
export function validWebhookSignature(rawBody: Buffer, signature: unknown) {
  if (!paystackReady() || typeof signature !== 'string' || !/^[a-f0-9]{128}$/i.test(signature)) return false;
  const expected = crypto.createHmac('sha512', config.paystack.secretKey).update(rawBody).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature.toLowerCase(), 'hex'));
}

export type ListedTransaction = {
  id: number | string;
  reference: string;
  status: string;
  amount: number; // minor units
  currency: string;
  paidAt: string | null;
  channel: string;
  email: string;
  username: string | null; // from the metadata our Pay button sends
};

const usernameIn = (metadata: unknown): string | null => {
  let m: any = metadata;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch { return null; } }
  const field = Array.isArray(m?.custom_fields) ? m.custom_fields.find((f: any) => f?.variable_name === 'username') : null;
  const value = field?.value ?? m?.username;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

/** READ ONLY: one page of successful transactions (GET /transaction). */
export async function listSuccessfulTransactions(page: number, perPage = 100): Promise<{ items: ListedTransaction[]; pageCount: number } | { error: string }> {
  if (!paystackReady()) return { error: paystackBlockReason() ?? 'Payments are off' };
  const url = `${config.paystack.baseURL}/transaction?status=success&perPage=${perPage}&page=${page}`;
  let response: Response;
  try {
    response = await fetch(url, { headers: { Authorization: `Bearer ${config.paystack.secretKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error: any) {
    return { error: `Paystack did not answer (${error?.name ?? 'error'})` };
  }
  let body: any = null;
  try { body = await response.json(); } catch { /* not JSON */ }
  if (!response.ok || body?.status !== true || !Array.isArray(body?.data)) return { error: `HTTP ${response.status} ${String(body?.message ?? '').slice(0, 120)}` };
  return {
    pageCount: Number(body.meta?.pageCount) || 1,
    items: body.data.map((t: any) => ({
      id: t.id,
      reference: String(t.reference ?? ''),
      status: String(t.status ?? ''),
      amount: Number(t.amount),
      currency: String(t.currency ?? '').toUpperCase(),
      paidAt: t.paid_at ?? t.paidAt ?? t.created_at ?? t.createdAt ?? null,
      channel: String(t.channel ?? ''),
      email: String(t.customer?.email ?? ''),
      username: usernameIn(t.metadata),
    })),
  };
}
