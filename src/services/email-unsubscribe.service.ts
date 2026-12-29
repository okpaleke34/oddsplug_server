import crypto from 'crypto';
import mongoose from 'mongoose';
import db from '../infrastructure/index';
import config from '../utils/config';

// Unsubscribe links for broadcast emails. A link carries the address and a signature of it,
// so nobody can unsubscribe someone else's address and no login is needed.
// The signature uses the secret of the email verification links (VERIFICATION_TOKEN_SECRET).

export const normalizeEmail = (email: unknown) => String(email ?? '').trim().toLowerCase();

const sign = (email: string) =>
  crypto.createHmac('sha256', config.verificationToken).update(`unsubscribe:${email}`).digest('hex');

export const unsubscribeToken = (email: string) => {
  if (!config.verificationToken) throw new Error('VERIFICATION_TOKEN_SECRET is not set: cannot make unsubscribe links');
  return sign(normalizeEmail(email));
};

export const validUnsubscribeToken = (email: unknown, token: unknown) => {
  const address = normalizeEmail(email);
  const given = String(token ?? '');
  if (!config.verificationToken || !address || !/^[a-f0-9]{64}$/.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(sign(address), 'hex'), Buffer.from(given, 'hex'));
};

/** The two links of one recipient: the page on the website, and the mail app's one-click address (RFC 8058). */
export const unsubscribeLinks = (email: string, broadcastId?: string) => {
  const query = new URLSearchParams({ e: normalizeEmail(email), t: unsubscribeToken(email) });
  if (broadcastId) query.set('b', broadcastId);
  return {
    unsubscribeUrl: `${config.websiteURL}/unsubscribe?${query}`,
    unsubscribeOneClickUrl: `${config.apiPublicURL}/v1/email/unsubscribe/one-click?${query}`,
  };
};

export default class EmailUnsubscribeService {

  /** The addresses (lowercase) among `emails` that unsubscribed */
  public async unsubscribedAmong(emails: string[]): Promise<Set<string>> {
    const rows = await db.emailUnsubscribe.findByEmails([...new Set(emails.map(normalizeEmail).filter(Boolean))]);
    return new Set(rows.map((r) => r.email));
  }

  public async unsubscribe(email: string, source: 'link' | 'one-click' | 'bounce' | 'complaint', broadcastId?: unknown): Promise<void> {
    const values: any = { source };
    if (typeof broadcastId === 'string' && mongoose.isValidObjectId(broadcastId)) {
      values.broadcastId = new mongoose.Types.ObjectId(broadcastId);
    }
    await db.emailUnsubscribe.upsertByEmail(normalizeEmail(email), values);
  }

  public async resubscribe(email: string): Promise<void> {
    await db.emailUnsubscribe.deleteByEmail(normalizeEmail(email));
  }
}
