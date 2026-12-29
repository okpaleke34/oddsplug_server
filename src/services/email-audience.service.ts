import AuthenticationModel from '../infrastructure/mongodb/models/authentication.model';
import { COUNTRY, LAST_DEVICE } from './authentication.service';
import { DEFAULT_REGION } from './catalog.service';
import { normalizeEmail } from './email-unsubscribe.service';

/**
 * A group of users to email, worked out in the database when the email is sent (the browser never holds the list).
 * Every field is optional: an empty filter means every user with an email address.
 */
export type AudienceFilter = {
  countries?: string[];          // from the latest login's location ("Lagos, Nigeria" -> "Nigeria"); based on the IP
  regions?: string[];            // the region the user picked (NG, GH...); missing = NG
  subscription?: 'any' | 'active' | 'expired' | 'never';
  emailVerified?: 'any' | 'yes' | 'no';
  signedUpFrom?: string;         // YYYY-MM-DD, inclusive
  signedUpTo?: string;           // YYYY-MM-DD, inclusive
  sources?: string[];            // how they found the site (set at sign up); 'unknown' when not known
};

export type AudienceRecipient = { email: string; name: string; authId: string };

const SUBSCRIPTION = ['any', 'active', 'expired', 'never'];
const VERIFIED = ['any', 'yes', 'no'];
const MAX_LIST = 200; // countries / regions / sources accepted in one filter

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.map((v) => String(v ?? '').trim()).filter(Boolean))].slice(0, MAX_LIST) : [];

const day = (value: unknown, endOfDay = false): Date | null => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  return endOfDay ? new Date(date.getTime() + 24 * 60 * 60 * 1000) : date;
};

/** Only the known fields, with known values: anything else in the request is dropped. */
export function cleanAudienceFilter(raw: any): AudienceFilter {
  const filter: AudienceFilter = {};
  const countries = stringList(raw?.countries);
  if (countries.length) filter.countries = countries;
  const regions = stringList(raw?.regions).map((r) => r.toUpperCase());
  if (regions.length) filter.regions = regions;
  if (SUBSCRIPTION.includes(raw?.subscription)) filter.subscription = raw.subscription;
  if (VERIFIED.includes(raw?.emailVerified)) filter.emailVerified = raw.emailVerified;
  if (day(raw?.signedUpFrom)) filter.signedUpFrom = raw.signedUpFrom;
  if (day(raw?.signedUpTo)) filter.signedUpTo = raw.signedUpTo;
  const sources = stringList(raw?.sources);
  if (sources.length) filter.sources = sources;
  return filter;
}

/** The aggregation that finds the users of a filter (without the unsubscribe check). */
function audiencePipeline(filter: AudienceFilter): any[] {
  const match: any = { role: 'user', email: { $type: 'string', $ne: '' } };
  const from = day(filter.signedUpFrom);
  const to = day(filter.signedUpTo, true);
  if (from || to) match.createdAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) };
  if (filter.sources?.length) {
    const known = filter.sources.filter((s) => s !== 'unknown');
    const or: any[] = [];
    if (known.length) or.push({ 'referral.referralSource': { $in: known } });
    if (filter.sources.includes('unknown')) or.push({ 'referral.referralSource': { $in: [null, ''] } });
    match.$or = or;
  }
  if (filter.emailVerified === 'yes') {
    match.verifications = { $elemMatch: { type: 'email', verifiedOn: { $type: 'date' } } };
  } else if (filter.emailVerified === 'no') {
    match.verifications = { $not: { $elemMatch: { type: 'email', verifiedOn: { $type: 'date' } } } };
  }

  const pipeline: any[] = [{ $match: match }];

  if (filter.countries?.length) {
    pipeline.push(
      { $addFields: { _last: LAST_DEVICE } },
      { $addFields: { _country: COUNTRY } },
      { $match: { _country: { $in: filter.countries } } },
    );
  }

  if (filter.regions?.length) {
    pipeline.push(
      { $lookup: { from: 'user_settings', localField: '_id', foreignField: 'authId', as: '_s', pipeline: [{ $project: { region: 1 } }] } },
      { $addFields: { _region: { $ifNull: [{ $arrayElemAt: ['$_s.region', 0] }, DEFAULT_REGION] } } },
      { $match: { _region: { $in: filter.regions } } },
    );
  }

  if (filter.subscription && filter.subscription !== 'any') {
    // Approved plans only (status 1); "active" = one of them has not ended yet
    pipeline.push(
      {
        $lookup: {
          from: 'subscriptions',
          localField: '_id',
          foreignField: 'authId',
          as: '_subs',
          pipeline: [{ $match: { status: 1 } }, { $project: { endDate: 1 } }],
        },
      },
      {
        $addFields: {
          _hasPlan: { $gt: [{ $size: '$_subs' }, 0] },
          _active: { $anyElementTrue: [{ $map: { input: '$_subs', as: 's', in: { $gt: ['$$s.endDate', '$$NOW'] } } }] },
        },
      },
    );
    if (filter.subscription === 'active') pipeline.push({ $match: { _active: true } });
    if (filter.subscription === 'expired') pipeline.push({ $match: { _hasPlan: true, _active: false } });
    if (filter.subscription === 'never') pipeline.push({ $match: { _hasPlan: false } });
  }

  return pipeline;
}

/** Marks each user that must not get broadcast emails (unsubscribed, bounced, complained). */
const UNSUBSCRIBED_STAGES = [
  { $addFields: { _emailLower: { $toLower: { $trim: { input: '$email' } } } } },
  { $lookup: { from: 'email_unsubscribes', localField: '_emailLower', foreignField: 'email', as: '_unsub', pipeline: [{ $project: { _id: 1 } }] } },
  { $addFields: { _unsubscribed: { $gt: [{ $size: '$_unsub' }, 0] } } },
];

/** The name shown in "Hi <name>,": first and last name if set, else the username. */
const NAME_STAGES = [
  { $lookup: { from: 'user_details', localField: '_id', foreignField: 'authId', as: '_d', pipeline: [{ $project: { firstName: 1, lastName: 1 } }] } },
  {
    $addFields: {
      _name: {
        $let: {
          vars: {
            full: {
              $trim: {
                input: {
                  $concat: [
                    { $ifNull: [{ $arrayElemAt: ['$_d.firstName', 0] }, ''] }, ' ',
                    { $ifNull: [{ $arrayElemAt: ['$_d.lastName', 0] }, ''] },
                  ],
                },
              },
            },
          },
          in: { $cond: [{ $eq: ['$$full', ''] }, { $ifNull: ['$username', ''] }, '$$full'] },
        },
      },
    },
  },
];

export default class EmailAudienceService {

  /** How many users the filter finds, how many of them a broadcast would skip, and a few addresses to check. */
  async count(raw: any): Promise<{ total: number; unsubscribed: number; willReceive: number; sample: string[] }> {
    const filter = cleanAudienceFilter(raw);
    const [result]: any[] = await AuthenticationModel.aggregate([
      ...audiencePipeline(filter),
      ...UNSUBSCRIBED_STAGES,
      {
        $facet: {
          counts: [{ $group: { _id: null, total: { $sum: 1 }, unsubscribed: { $sum: { $cond: ['$_unsubscribed', 1, 0] } } } }],
          sample: [{ $match: { _unsubscribed: false } }, { $sort: { createdAt: -1 } }, { $limit: 5 }, { $project: { _id: 0, email: 1 } }],
        },
      },
    ]).exec();
    const total = result?.counts?.[0]?.total ?? 0;
    const unsubscribed = result?.counts?.[0]?.unsubscribed ?? 0;
    return { total, unsubscribed, willReceive: total - unsubscribed, sample: (result?.sample ?? []).map((r: any) => r.email) };
  }

  /** The users a broadcast to this filter goes to: unsubscribed addresses left out, one entry per address. */
  async recipients(raw: any): Promise<AudienceRecipient[]> {
    const filter = cleanAudienceFilter(raw);
    const rows: any[] = await AuthenticationModel.aggregate([
      ...audiencePipeline(filter),
      ...UNSUBSCRIBED_STAGES,
      { $match: { _unsubscribed: false } },
      ...NAME_STAGES,
      { $sort: { createdAt: 1 } },
      { $project: { _id: 1, email: 1, _name: 1 } },
    ]).allowDiskUse(true).exec();
    const seen = new Set<string>();
    const recipients: AudienceRecipient[] = [];
    for (const row of rows) {
      const key = normalizeEmail(row.email);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      recipients.push({ email: String(row.email).trim(), name: row._name || '', authId: String(row._id) });
    }
    return recipients;
  }
}
