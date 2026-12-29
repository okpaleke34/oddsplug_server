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

export const UNSUBSCRIBE_SOURCES = ['link', 'one-click', 'bounce', 'complaint'] as const;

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

  /** One page of the list for the admin page, searched and sorted in the database. */
  public async page(params: { source?: string; page?: number; limit?: number; search?: string; sortKey?: string; sortDir?: string }): Promise<{ rows: any[]; total: number }> {
    const limit = Math.min(Math.max(Math.floor(Number(params.limit)) || 10, 1), 100);
    const page = Math.max(Math.floor(Number(params.page)) || 1, 1);
    const sortFields: Record<string, string> = { email: 'email', source: 'source', date: 'updatedAt' };
    const sortField = sortFields[String(params.sortKey)] ?? 'updatedAt';
    const direction = params.sortDir === 'asc' ? 1 : -1;
    const search = String(params.search ?? '').trim().slice(0, 100);

    const match: any = {};
    if (UNSUBSCRIBE_SOURCES.includes(params.source as any)) match.source = params.source;
    if (search) match.email = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

    const [result] = await db.emailUnsubscribe.findByAggregate([
      { $match: match },
      { $sort: { [sortField]: direction, _id: direction } },
      {
        $facet: {
          rows: [
            { $skip: (page - 1) * limit },
            { $limit: limit },
            // the subject of the broadcast whose link was used, when known
            { $lookup: { from: 'broadcasts', localField: 'broadcastId', foreignField: '_id', as: 'b', pipeline: [{ $project: { subject: 1 } }] } },
            { $project: { _id: 1, email: 1, source: 1, createdAt: 1, updatedAt: 1, broadcast: { $ifNull: [{ $first: '$b.subject' }, ''] } } },
          ],
          total: [{ $count: 'n' }],
        },
      },
    ]);
    return { rows: result?.rows ?? [], total: result?.total?.[0]?.n ?? 0 };
  }

  /** How many addresses each reason holds: { link, 'one-click', bounce, complaint }. */
  public async countsBySource(): Promise<Record<string, number>> {
    const rows = await db.emailUnsubscribe.findByAggregate([{ $group: { _id: '$source', n: { $sum: 1 } } }]);
    const counts: Record<string, number> = Object.fromEntries(UNSUBSCRIBE_SOURCES.map((s) => [s, 0]));
    for (const r of rows) if (r._id in counts) counts[r._id] = r.n;
    return counts;
  }

  public async resubscribe(email: string): Promise<void> {
    await db.emailUnsubscribe.deleteByEmail(normalizeEmail(email));
  }
}
