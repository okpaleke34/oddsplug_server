import { Request, Response } from 'express';
import { AuthRequest } from '../types/express';
import { cleanupIPAddr } from '../utils/helpers';
import logger from '../utils/logger';
import { checkPayment, handleWebhookEvent, legacySubscribe, PaymentError, startPayment } from '../services/payment.service';
import { paystackReady, validWebhookSignature } from '../services/paystack.service';

// the IP only (no outside lookup: a payment never waits on another service)
const clientIp = (req: Request) => { try { return cleanupIPAddr(req) || undefined; } catch { return undefined; } };

const fail = (res: Response, error: any, what: string) => {
  if (error instanceof PaymentError) {
    if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
    return res.status(error.code).json({ status: false, message: error.message });
  }
  logger.error(`${what}: ${error?.message ?? error}`);
  return res.status(500).json({ status: false, message: 'Something went wrong. You have not been charged twice: check your subscriptions before trying again.' });
};

/** POST /v1/users/payments/start {planId, region}: the price and reference come from here, never from the browser. */
export const start = async (req: AuthRequest, res: Response) => {
  try {
    const data = await startPayment(req.auth, req.body ?? {}, clientIp(req));
    return res.status(200).json({ status: true, data });
  } catch (error) {
    return fail(res, error, 'Payment start failed');
  }
};

/** POST /v1/users/payments/:reference/confirm: the body is ignored; the API asks Paystack itself. Safe to repeat. */
export const confirm = async (req: AuthRequest, res: Response) => {
  try {
    const data = await checkPayment(String(req.params.reference), 'confirm', req.auth?._id);
    return res.status(200).json({ status: true, data });
  } catch (error) {
    return fail(res, error, 'Payment confirm failed');
  }
};

/** POST /v1/users/subscribe: pages opened before the payment check. Accepted only while switched on, and checked strictly. */
export const legacy = async (req: AuthRequest, res: Response) => {
  try {
    const sub = await legacySubscribe(req.auth, req.body ?? {}, clientIp(req));
    return res.status(200).json({ status: true, message: 'Subscription registration successfully', data: sub });
  } catch (error) {
    return fail(res, error, 'Old subscribe failed');
  }
};

/**
 * POST /v1/payments/paystack/webhook (mounted with express.raw BEFORE express.json, so the signature is checked on
 * the exact bytes). A correct signature never grants on its own: the payment is verified with Paystack.
 */
export const paystackWebhook = async (req: Request, res: Response) => {
  if (!paystackReady()) return res.sendStatus(503);
  const raw = Buffer.isBuffer(req.body) ? req.body : null;
  if (!raw || !validWebhookSignature(raw, req.headers['x-paystack-signature'])) return res.sendStatus(401);
  let event: any;
  try { event = JSON.parse(raw.toString('utf8')); } catch { return res.sendStatus(400); }
  try {
    await handleWebhookEvent(event);
    return res.sendStatus(200);
  } catch (error: any) {
    logger.error(`Paystack webhook failed: ${error?.message ?? error}`);
    return res.sendStatus(500); // Paystack sends it again later
  }
};
