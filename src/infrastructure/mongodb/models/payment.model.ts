import mongoose, { Schema } from 'mongoose';

/**
 * One checkout. The API makes the reference (the _id) and saves what is being bought BEFORE the person pays;
 * a plan is granted only after Paystack confirms that reference with the same amount and currency.
 *
 * status: 'pending'  not finished (Paystack: not found, ongoing, failed or abandoned: a person can fail and then
 *                    pay with the same reference, or pay late, so none of these is final)
 *         'granting' the subscription is being created (taken over by another server after 2 minutes)
 *         'paid'     final: one subscription (subscriptionId)
 *         'mismatch' final: Paystack's amount or currency differs from what was saved; no plan, the team is told
 *
 * No index is declared here (and autoIndex is off): they are made by `npm run payment-indexes`, which asks first.
 */
export const PAYMENT_STATES = ['pending', 'granting', 'paid', 'mismatch'] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

export interface IPayment {
  _id: string; // the reference
  authId: mongoose.Types.ObjectId;
  email: string; // the account's email when the checkout started
  planId: mongoose.Types.ObjectId;
  planName: string;
  durationInDays: number;
  region: string;
  amount: number; // in naira, cedis ... (what the plan costs)
  currency: string;
  amountMinor: number; // what Paystack must report: amount x 100 (kobo, pesewas, cents)
  method: 'Paystack';
  source: 'checkout' | 'legacy'; // legacy: an old subscribe page, checked by reference
  status: PaymentState;
  gatewayStatus?: string; // Paystack's last answer: success, failed, abandoned, ongoing, not_found ...
  checks: number;
  lastCheckedAt?: Date;
  nextCheckAt?: Date | null; // null: no more scheduled checks (webhook and confirm still work)
  checkingUntil?: Date; // a check is running (claimed by one server)
  grantingAt?: Date;
  subscriptionId?: mongoose.Types.ObjectId;
  transactionId?: string; // Paystack's transaction id
  paidAt?: Date;
  gateway?: Record<string, unknown>; // the useful part of Paystack's answer
  notifiedAt?: Date; // Telegram alert and referral reward done
  IPAddress?: string;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>({
  _id: { type: String, required: true },
  authId: { type: Schema.Types.ObjectId, required: true },
  email: { type: String, required: true },
  planId: { type: Schema.Types.ObjectId, required: true },
  planName: { type: String, required: true },
  durationInDays: { type: Number, required: true },
  region: { type: String, required: true },
  amount: { type: Number, required: true },
  currency: { type: String, required: true },
  amountMinor: { type: Number, required: true },
  method: { type: String, required: true, default: 'Paystack' },
  source: { type: String, required: true, default: 'checkout' },
  status: { type: String, required: true, enum: PAYMENT_STATES, default: 'pending' },
  gatewayStatus: { type: String },
  checks: { type: Number, default: 0 },
  lastCheckedAt: { type: Date },
  nextCheckAt: { type: Date, default: null },
  checkingUntil: { type: Date },
  grantingAt: { type: Date },
  subscriptionId: { type: Schema.Types.ObjectId },
  transactionId: { type: String },
  paidAt: { type: Date },
  gateway: { type: Object },
  notifiedAt: { type: Date },
  IPAddress: { type: String },
}, { timestamps: true, autoIndex: false, autoCreate: false, versionKey: false });

export default mongoose.model<IPayment>('payment', paymentSchema);
