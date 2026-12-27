import crypto from 'crypto';
import mongoose from 'mongoose';
import PaymentModel, { IPayment } from '../infrastructure/mongodb/models/payment.model';
import SubscriptionModel from '../infrastructure/mongodb/models/subscription.model';
import PlanModel from '../infrastructure/mongodb/models/plan.model';
import ReferralService from './referral.service';
import { getCatalog, isOpenRegion, priceFor, DEFAULT_REGION } from './catalog.service';
import { paystackReady, verifyTransaction, VerifyResult } from './paystack.service';
import { sendTelegramAlert } from '../utils/helpers';
import config from '../utils/config';
import logger from '../utils/logger';

/**
 * Paying for a plan with Paystack. The browser never decides anything:
 *  1. start:   the API makes the reference and saves the user, plan, region, amount and currency with it
 *  2. check:   the API asks Paystack about that reference (confirm from the browser, the webhook, or the re-check
 *              job). Granted only for status success with exactly the saved amount (in kobo/pesewas/cents) and currency.
 *  3. grant:   one subscription per reference, also with requests at the same time on several servers
 *              (a claim in the database first, and a unique index on subscriptions.paymentReference).
 * Only "paid" and "mismatch" are final: failed, abandoned and not found are checked again, and a later success
 * is still granted.
 */
export class PaymentError extends Error {
  constructor(message: string, public code = 400, public retryAfterSeconds?: number) { super(message); }
}

// checkouts a user may start (opening and closing Paystack's window is normal, so these are generous)
export const START_LIMITS = [
  { windowMs: 30 * 60_000, max: 10, label: '30 minutes' },
  { windowMs: 24 * 3600_000, max: 30, label: '24 hours' },
];
export const CHECK_FOR_MS = 48 * 3600_000; // scheduled re-checks stop 48 hours after the checkout started
export const GRANT_TAKEOVER_MS = 2 * 60_000; // "granting" older than this is finished by another server
const CHECK_LEASE_MS = 45_000; // one check at a time per payment
const CONFIRM_EVERY_MS = 10_000; // the browser's confirm asks Paystack at most this often per payment
const RECHECK_MINUTES = [1, 2, 5, 10, 30]; // then every hour
const LEGACY_DAYS = 7;
const LEGACY_PAID_WITHIN_MS = 24 * 3600_000;

const toMinor = (amount: number) => Math.round(Number(amount) * 100); // 100 kobo = 1 naira (also pesewas, cents)
/** "in 12 minutes", "in about 3 hours" */
export const waitText = (ms: number) => {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 90) return `in ${minutes} minute${minutes === 1 ? '' : 's'}`;
  return `in about ${Math.round(minutes / 60)} hours`;
};

/** Refuses a new checkout when the user started too many lately, saying when they can try again. */
async function checkStartLimits(authId: unknown, now: Date) {
  const longest = Math.max(...START_LIMITS.map((l) => l.windowMs));
  const most = Math.max(...START_LIMITS.map((l) => l.max));
  const recent: any[] = await PaymentModel.find({ authId, source: 'checkout', createdAt: { $gte: new Date(now.getTime() - longest) } })
    .select('createdAt').sort({ createdAt: -1 }).limit(most).lean();
  let retryAt = 0;
  let hit: (typeof START_LIMITS)[number] | null = null;
  for (const limit of START_LIMITS) {
    const inWindow = recent.filter((p) => new Date(p.createdAt).getTime() >= now.getTime() - limit.windowMs);
    if (inWindow.length >= limit.max) {
      // one more is allowed when the oldest of the last `max` checkouts leaves the window
      const at = new Date(inWindow[limit.max - 1].createdAt).getTime() + limit.windowMs;
      if (at > retryAt) { retryAt = at; hit = limit; }
    }
  }
  if (hit) {
    const wait = retryAt - now.getTime();
    throw new PaymentError(
      `You have started ${hit.max} payments in the last ${hit.label}. You can try again ${waitText(wait)}. ` +
      'If you have paid, your plan starts as soon as Paystack confirms it.',
      429, Math.ceil(wait / 1000));
  }
}

const newReference = () => `op_${crypto.randomBytes(12).toString('hex')}`;
const REFERENCE_RE = /^[A-Za-z0-9._=-]{1,100}$/;

/** When to ask Paystack next, or null when the scheduled checks are over (webhook and confirm still work). */
export function nextCheckTime(createdAt: Date, checks: number, now = new Date()): Date | null {
  if (now.getTime() - new Date(createdAt).getTime() >= CHECK_FOR_MS) return null;
  const minutes = RECHECK_MINUTES[checks] ?? 60;
  return new Date(now.getTime() + minutes * 60_000);
}

/** What the browser is told: paid, checking (not finished yet) or mismatch. */
export const publicState = (p: Pick<IPayment, 'status'> | null) =>
  !p ? 'unknown' : p.status === 'paid' ? 'paid' : p.status === 'mismatch' ? 'mismatch' : 'checking';

const answer = async (reference: string) => {
  const p: any = await PaymentModel.findById(reference).lean();
  const sub: any = p?.subscriptionId ? await SubscriptionModel.findById(p.subscriptionId).select('startDate endDate').lean() : null;
  return {
    reference,
    state: publicState(p),
    gatewayStatus: p?.gatewayStatus ?? null,
    planName: p?.planName ?? null,
    durationInDays: p?.durationInDays ?? null,
    subscription: sub ? { startDate: sub.startDate, endDate: sub.endDate } : null,
  };
};

// ---------------------------------------------------------------------------------------------------------
// 1. Start
// ---------------------------------------------------------------------------------------------------------
export async function startPayment(auth: any, input: { planId?: unknown; region?: unknown }, ip?: string) {
  // refused before anyone pays: without the key no payment could ever be checked
  if (!paystackReady()) throw new PaymentError('Payments are not available right now. You have not been charged. Please try again later.', 503);
  if (!auth?._id || !auth?.email) throw new PaymentError('Log in again to pay', 401);
  const planId = typeof input?.planId === 'string' && mongoose.isValidObjectId(input.planId) ? input.planId : null;
  const plan: any = planId ? await PlanModel.findById(planId).lean() : null;
  // a region that was sent must be open (no quiet switch to another region's price)
  const regionCode = input?.region === undefined || input?.region === null || input?.region === '' ? DEFAULT_REGION : await isOpenRegion(input.region);
  const region = regionCode ? (await getCatalog()).regions.find((r) => r.code === regionCode) : undefined;
  if (!plan || plan.status === 0 || !region) throw new PaymentError('Choose a plan and a region');
  const price = priceFor(plan, region);
  if (!price || !(price.amount > 0)) throw new PaymentError(`The ${plan.name} plan is not sold in ${region.name}`);
  const currency = String(price.currency).toUpperCase();
  if (!config.paystack.currencies.includes(currency)) {
    throw new PaymentError(`Paying in ${currency} is not available yet. You have not been charged.`);
  }
  const amountMinor = toMinor(price.amount);
  const now = new Date();

  // a new reference every time: Paystack may already know an earlier one (a window opened and closed) and refuse it
  await checkStartLimits(auth._id, now);

  const payment = await PaymentModel.create({
    _id: newReference(), authId: auth._id, email: String(auth.email), planId: plan._id, planName: plan.name,
    durationInDays: Number(plan.durationInDays), region: regionCode, amount: price.amount, currency, amountMinor,
    method: 'Paystack', source: 'checkout', status: 'pending', checks: 0, nextCheckAt: nextCheckTime(now, 0, now), IPAddress: ip,
  });
  return { reference: payment._id, amount: price.amount, amountMinor, currency, email: payment.email, planName: plan.name };
}

// ---------------------------------------------------------------------------------------------------------
// 2. Check (confirm / webhook / job)
// ---------------------------------------------------------------------------------------------------------
type By = 'confirm' | 'webhook' | 'job';

/** Ask Paystack about one payment and grant it when it is paid. Safe to call many times, from any server. */
export async function checkPayment(reference: string, by: By, authId?: unknown) {
  if (typeof reference !== 'string' || !REFERENCE_RE.test(reference)) throw new PaymentError('Payment not found', 404);
  const found: any = await PaymentModel.findById(reference).lean();
  if (!found || (authId !== undefined && String(found.authId) !== String(authId))) throw new PaymentError('Payment not found', 404);
  if (found.status === 'paid' || found.status === 'mismatch') return answer(reference);
  const now = new Date();

  if (found.status === 'granting') {
    // checked and paid already; the subscription is being made. Finish it only if that stopped (a server died).
    await takeOverGrant(reference, now);
    return answer(reference);
  }
  if (by === 'confirm' && found.lastCheckedAt && now.getTime() - new Date(found.lastCheckedAt).getTime() < CONFIRM_EVERY_MS) {
    return answer(reference); // asked a moment ago: no new call to Paystack
  }

  // claim the check: only one server asks Paystack about this payment at a time. The claim itself also requires
  // that it is still due (job) or was not just checked (confirm): another server may have checked it a moment ago.
  const leaseUntil = new Date(now.getTime() + CHECK_LEASE_MS);
  const due = by === 'job' ? { nextCheckAt: { $ne: null, $lte: now } }
    : by === 'confirm' ? { $or: [{ lastCheckedAt: { $exists: false } }, { lastCheckedAt: null }, { lastCheckedAt: { $lt: new Date(now.getTime() - CONFIRM_EVERY_MS) } }] }
    : {};
  const claimed: any = await PaymentModel.findOneAndUpdate(
    { _id: reference, status: 'pending', $and: [{ $or: [{ checkingUntil: { $exists: false } }, { checkingUntil: null }, { checkingUntil: { $lt: now } }] }, due] },
    { $set: { checkingUntil: leaseUntil } },
    { new: true }
  ).lean();
  if (!claimed) return answer(reference); // another server is checking it right now

  let result: VerifyResult;
  try {
    result = await verifyTransaction(reference);
  } catch (error: any) {
    result = { state: 'error', message: error?.message };
  }
  await applyResult(claimed, result, leaseUntil);
  return answer(reference);
}

async function applyResult(payment: any, result: VerifyResult, lease: Date) {
  const now = new Date();
  const mine = { _id: payment._id, status: 'pending', checkingUntil: lease }; // only the holder of this check writes
  if (result.state === 'success') {
    const d = result.data ?? {};
    const sameRef = d.reference === payment._id;
    const sameAmount = Number(d.amount) === payment.amountMinor;
    const sameCurrency = String(d.currency ?? '').toUpperCase() === payment.currency;
    const gateway = { id: d.id, status: d.status, amount: d.amount, currency: d.currency, paid_at: d.paid_at, channel: d.channel, email: d.customer?.email };
    if (!sameRef || !sameAmount || !sameCurrency) {
      const done = await PaymentModel.updateOne(mine, {
        $set: { status: 'mismatch', gatewayStatus: 'success', gateway, transactionId: d.id != null ? String(d.id) : undefined, lastCheckedAt: now, nextCheckAt: null },
        $unset: { checkingUntil: '' }, $inc: { checks: 1 },
      });
      if (done.modifiedCount) {
        logger.error(`Payment ${payment._id}: Paystack reports ${d.currency} ${d.amount} (minor units), expected ${payment.currency} ${payment.amountMinor}. No plan given.`);
        await sendTelegramAlert(`⚠️ Payment needs checking\n Reference ${payment._id}: Paystack reports ${d.currency} ${Number(d.amount) / 100}, expected ${payment.currency} ${payment.amount}. No plan was given.`);
      }
      return;
    }
    const moved = await PaymentModel.updateOne(mine, {
      $set: { status: 'granting', grantingAt: now, gatewayStatus: 'success', gateway, transactionId: d.id != null ? String(d.id) : undefined,
        paidAt: d.paid_at ? new Date(d.paid_at) : now, lastCheckedAt: now, nextCheckAt: null },
      $unset: { checkingUntil: '' }, $inc: { checks: 1 },
    });
    if (moved.modifiedCount) await grant(payment._id);
    return;
  }
  // not paid (yet): failed, abandoned, ongoing, not found or no answer. Never final.
  await PaymentModel.updateOne(mine, {
    $set: { gatewayStatus: result.state, lastCheckedAt: now, nextCheckAt: nextCheckTime(payment.createdAt, (payment.checks ?? 0) + 1, now) },
    $unset: { checkingUntil: '' }, $inc: { checks: 1 },
  });
}

// ---------------------------------------------------------------------------------------------------------
// 3. Grant: exactly one subscription per reference
// ---------------------------------------------------------------------------------------------------------
async function takeOverGrant(reference: string, now = new Date()) {
  const taken = await PaymentModel.findOneAndUpdate(
    { _id: reference, status: 'granting', grantingAt: { $lt: new Date(now.getTime() - GRANT_TAKEOVER_MS) } },
    { $set: { grantingAt: now } },
    { new: true }
  ).lean();
  if (taken) {
    logger.warn(`Payment ${reference}: finishing a grant another server did not finish`);
    await grant(reference);
  }
}

async function grant(reference: string) {
  const payment: any = await PaymentModel.findById(reference).lean();
  if (!payment || payment.status !== 'granting') return;
  let sub: any = await SubscriptionModel.findOne({ paymentReference: reference }).lean();
  if (!sub) {
    // a new plan for a region that already has one starts when that one ends (as before)
    const running: any = await SubscriptionModel.findOne({
      authId: payment.authId, status: 1, endDate: { $gte: new Date() },
      $or: [{ region: payment.region }, ...(payment.region === DEFAULT_REGION ? [{ region: { $exists: false } }] : [])],
    }).sort({ endDate: -1 }).lean();
    const startDate = running ? new Date(running.endDate) : new Date();
    const endDate = new Date(startDate);
    endDate.setDate(startDate.getDate() + Number(payment.durationInDays));
    try {
      sub = (await SubscriptionModel.create({
        authId: payment.authId, planId: payment.planId, amount: payment.amount, currency: payment.currency, region: payment.region,
        startDate, endDate, paymentMethod: 'Paystack', transactionId: payment.transactionId ?? reference,
        transactionData: { reference, ...(payment.gateway ?? {}) }, paymentDate: payment.paidAt ?? new Date(),
        IPAddress: payment.IPAddress, status: 1, paymentReference: reference,
      } as any)).toObject();
    } catch (error: any) {
      if (error?.code !== 11000) throw error; // another server made it at the same moment (unique paymentReference)
      sub = await SubscriptionModel.findOne({ paymentReference: reference }).lean();
      if (!sub) throw error;
    }
  }
  await PaymentModel.updateOne({ _id: reference, status: 'granting' }, { $set: { status: 'paid', subscriptionId: sub._id } });
  await notifyOnce(reference, sub);
}

/** Telegram alert and referral reward, once per payment, only after the plan was granted. */
async function notifyOnce(reference: string, sub: any) {
  const claimed: any = await PaymentModel.findOneAndUpdate(
    { _id: reference, status: 'paid', notifiedAt: { $exists: false } },
    { $set: { notifiedAt: new Date() } },
    { new: true }
  ).lean();
  if (!claimed) return;
  try {
    const region = (await getCatalog()).regions.find((r) => r.code === claimed.region);
    await sendTelegramAlert(`💰New subscription 🤑\n User paid ${claimed.currency}${claimed.amount} for ${claimed.planName} in ${region?.name ?? claimed.region} using Paystack (checked)`);
    const reward = await new ReferralService().rewardInviter(claimed.authId, { _id: sub._id, planId: claimed.planId, currency: claimed.currency, amount: Number(claimed.amount), status: 1 });
    if (reward) await sendTelegramAlert(`🎁 Referral reward\n ${reward.inviter} got ${reward.days} free days`);
  } catch (error: any) {
    logger.error(`Payment ${reference}: alert or referral reward failed (the plan is granted): ${error?.message ?? error}`);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Re-check job: runs on every container of both servers; each check is claimed in the database first
// ---------------------------------------------------------------------------------------------------------
export async function runPaymentChecks(limit = 25) {
  const now = new Date();
  const due: any[] = await PaymentModel.find({
    $or: [
      { status: 'pending', nextCheckAt: { $ne: null, $lte: now }, $and: [{ $or: [{ checkingUntil: { $exists: false } }, { checkingUntil: null }, { checkingUntil: { $lt: now } }] }] },
      { status: 'granting', grantingAt: { $lt: new Date(now.getTime() - GRANT_TAKEOVER_MS) } },
    ],
  }).select('_id').sort({ nextCheckAt: 1 }).limit(limit).lean();
  for (const p of due) {
    try { await checkPayment(p._id, 'job'); } catch (error: any) { logger.error(`Payment check ${p._id} failed: ${error?.message ?? error}`); }
  }
  return due.length;
}

export function startPaymentCheckJob(everyMs = 30_000) {
  if (!config.paymentCheckJob) {
    logger.info('Payment re-check job is off (NODE_ENV is not production; PAYMENT_CHECK_JOB=on turns it on)');
    return null;
  }
  logger.info('Payment re-check job is on');
  let running = false;
  const tick = async () => {
    if (running || !paystackReady()) return;
    running = true;
    try { await runPaymentChecks(); } catch (error: any) { logger.error(`Payment check job failed: ${error?.message ?? error}`); }
    finally { running = false; }
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return timer;
}

// ---------------------------------------------------------------------------------------------------------
// Webhook: the signature only says Paystack sent it. The payment is still verified with Paystack.
// ---------------------------------------------------------------------------------------------------------
export async function handleWebhookEvent(event: any) {
  const reference = event?.data?.reference;
  if (event?.event !== 'charge.success' || typeof reference !== 'string' || !REFERENCE_RE.test(reference)) return 'ignored';
  const known = await PaymentModel.exists({ _id: reference });
  if (!known) {
    logger.warn(`Paystack webhook: charge.success for an unknown reference ${reference}`);
    return 'unknown';
  }
  await checkPayment(reference, 'webhook');
  return 'checked';
}

// ---------------------------------------------------------------------------------------------------------
// Old subscribe pages (opened before this was deployed): their Paystack reference is checked, strictly
// ---------------------------------------------------------------------------------------------------------
export function legacySubscribeOpen(now = new Date()) {
  const from = config.legacySubscribeFrom ? new Date(config.legacySubscribeFrom) : null;
  if (!from || Number.isNaN(from.getTime())) return false;
  return now.getTime() < from.getTime() + LEGACY_DAYS * 24 * 3600_000;
}

export async function legacySubscribe(auth: any, body: any, ip?: string) {
  if (!legacySubscribeOpen()) {
    const ref = typeof body?.transactionData?.reference === 'string' ? body.transactionData.reference.slice(0, 100) : '';
    if (ref) {
      logger.warn(`Old subscribe page used after it was switched off (reference ${ref})`);
      await sendTelegramAlert(`⚠️ Old subscribe page\n A payment came from an old page after it was switched off. Reference ${ref}. Check it in Paystack.`);
    }
    throw new PaymentError('This page is out of date. Reload it to pay. If you have just paid, contact support with your payment reference.', 410);
  }
  if (!paystackReady()) throw new PaymentError('Payments cannot be checked right now. If you have paid, contact support with your payment reference.', 503);
  if (String(body?.paymentMethod ?? '').toLowerCase() !== 'paystack') throw new PaymentError('This payment method cannot be checked. Reload the page and pay with Paystack.');
  const td = body?.transactionData ?? {};
  const reference = typeof td.reference === 'string' ? td.reference : typeof td.trxref === 'string' ? td.trxref : '';
  if (!REFERENCE_RE.test(reference)) throw new PaymentError('The payment reference is missing. Contact support if you have paid.');

  const plan: any = body?.plan?._id && mongoose.isValidObjectId(body.plan._id) ? await PlanModel.findById(body.plan._id).lean() : null;
  const regionCode = (await isOpenRegion(body?.region ?? body?.plan?.region)) ?? DEFAULT_REGION;
  const region = (await getCatalog()).regions.find((r) => r.code === regionCode);
  if (!plan || !region) throw new PaymentError('Choose a plan and a region');
  const price = priceFor(plan, region);
  if (!price) throw new PaymentError(`The ${plan.name} plan is not sold in ${region.name}`);

  const result = await verifyTransaction(reference);
  const d = result.data ?? {};
  if (result.state !== 'success' || d.reference !== reference) throw new PaymentError('Paystack does not report this payment as successful. Contact support if you have paid.', 402);
  const ids = Array.from(new Set([reference, d.id != null ? String(d.id) : '', typeof body?.transactionId === 'string' ? body.transactionId : ''].filter(Boolean)));
  const usedBySub = await SubscriptionModel.exists({ $or: [
    { transactionId: { $in: ids } }, { paymentReference: { $in: ids } },
    { 'transactionData.reference': { $in: ids } }, { 'transactionData.trxref': { $in: ids } },
    { 'transactionData.trans': { $in: ids } }, { 'transactionData.transaction': { $in: ids } },
  ] });
  const usedByPayment = await PaymentModel.exists({ $or: [{ _id: { $in: ids } }, { transactionId: { $in: ids } }] });
  if (usedBySub || usedByPayment) throw new PaymentError('This payment has already been used.', 409);
  const paidAt = d.paid_at ? new Date(d.paid_at) : null;
  if (!paidAt || Number.isNaN(paidAt.getTime()) || Date.now() - paidAt.getTime() > LEGACY_PAID_WITHIN_MS) {
    throw new PaymentError('This payment is too old to use here. Contact support.', 409);
  }
  if (String(d.customer?.email ?? '').trim().toLowerCase() !== String(auth?.email ?? '').trim().toLowerCase()) {
    throw new PaymentError("This payment was made with another account's email. Contact support.", 409);
  }
  const currency = String(price.currency).toUpperCase();
  const amountMinor = toMinor(price.amount);
  if (Number(d.amount) !== amountMinor || String(d.currency ?? '').toUpperCase() !== currency) {
    await sendTelegramAlert(`⚠️ Payment needs checking\n Old page, reference ${reference}: Paystack reports ${d.currency} ${Number(d.amount) / 100}, the plan costs ${currency} ${price.amount}. No plan was given.`);
    throw new PaymentError('The amount paid does not match the plan. Contact support.', 409);
  }

  // the reference becomes a payment (its _id): a second request with it can never create another one
  const now = new Date();
  try {
    await PaymentModel.create({
      _id: reference, authId: auth._id, email: String(auth.email), planId: plan._id, planName: plan.name, durationInDays: Number(plan.durationInDays),
      region: regionCode, amount: price.amount, currency, amountMinor, method: 'Paystack', source: 'legacy', status: 'granting', grantingAt: now,
      gatewayStatus: 'success', gateway: { id: d.id, status: d.status, amount: d.amount, currency: d.currency, paid_at: d.paid_at, channel: d.channel, email: d.customer?.email },
      transactionId: d.id != null ? String(d.id) : undefined, paidAt, checks: 1, lastCheckedAt: now, nextCheckAt: null, IPAddress: ip,
    });
  } catch (error: any) {
    if (error?.code === 11000) throw new PaymentError('This payment has already been used.', 409);
    throw error;
  }
  await grant(reference);
  const p: any = await PaymentModel.findById(reference).lean();
  return p?.subscriptionId ? SubscriptionModel.findById(p.subscriptionId).lean() : null;
}
