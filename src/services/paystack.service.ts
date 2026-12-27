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

let warnedNoKey = false;
export const paystackReady = () => {
  if (!config.paystack.secretKey) {
    if (!warnedNoKey) {
      warnedNoKey = true;
      logger.error('PAYSTACK_SECRET_KEY is not set: payments are refused before checkout, and no payment can be checked');
    }
    return false;
  }
  return true;
};

const TIMEOUT_MS = 15_000;

export async function verifyTransaction(reference: string): Promise<VerifyResult> {
  if (!paystackReady()) return { state: 'error', message: 'PAYSTACK_SECRET_KEY is not set' };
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
