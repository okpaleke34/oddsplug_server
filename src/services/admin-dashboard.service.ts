import AuthenticationModel from '../infrastructure/mongodb/models/authentication.model';
import SubscriptionModel from '../infrastructure/mongodb/models/subscription.model';
import ArbitrageModel from '../infrastructure/mongodb/models/arbitrage.model';
import SupportService from './support.service';
import AuthService from './authentication.service';
import { getCatalog, DEFAULT_REGION } from './catalog.service';

const DAY = 86400000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/**
 * Numbers for the admin dashboard: users, paid plans and money, arbitrages, where users come from, support,
 * and the latest sign-ups and payments. Everything is read-only.
 */
export async function adminDashboard() {
  const now = new Date();
  const today = startOfDay(now);
  const weekAgo = new Date(today.getTime() - 6 * DAY);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const thirtyAgo = new Date(today.getTime() - 29 * DAY);
  const paid = { status: 1, amount: { $gt: 0 }, paymentMethod: { $ne: 'referral' } }; // free referral days are not money

  const [users] = await AuthenticationModel.aggregate([
    { $match: { role: 'user' } },
    {
      $facet: {
        total: [{ $count: 'n' }],
        today: [{ $match: { createdAt: { $gte: today } } }, { $count: 'n' }],
        week: [{ $match: { createdAt: { $gte: weekAgo } } }, { $count: 'n' }],
        month: [{ $match: { createdAt: { $gte: monthStart } } }, { $count: 'n' }],
        verified: [{ $match: { verifications: { $elemMatch: { type: 'email', verifiedOn: { $type: 'date' } } } } }, { $count: 'n' }],
        telegram: [{ $match: { telegramChatId: { $nin: [null, ''] } } }, { $count: 'n' }],
        push: [{ $match: { devices: { $elemMatch: { status: 1, notificationSubscription: { $nin: [null, ''] } } } } }, { $count: 'n' }],
        daily: [
          { $match: { createdAt: { $gte: thirtyAgo } } },
          { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Africa/Lagos' } }, n: { $sum: 1 } } },
        ],
        latest: [
          { $sort: { createdAt: -1 } },
          { $limit: 6 },
          { $lookup: { from: 'user_settings', localField: '_id', foreignField: 'authId', as: 's' } },
          { $project: { username: 1, createdAt: 1, source: { $ifNull: ['$referral.referralSource', 'unknown'] }, region: { $ifNull: [{ $arrayElemAt: ['$s.region', 0] }, DEFAULT_REGION] } } },
        ],
      },
    },
  ]);
  const count = (rows: any[]) => rows?.[0]?.n ?? 0;

  const [plans] = await SubscriptionModel.aggregate([
    {
      $facet: {
        running: [
          { $match: { status: 1, endDate: { $gte: now } } },
          { $group: { _id: { $ifNull: ['$region', DEFAULT_REGION] }, plans: { $sum: 1 }, users: { $addToSet: '$authId' } } },
          { $project: { plans: 1, users: { $size: '$users' } } },
        ],
        runningUsers: [{ $match: { status: 1, endDate: { $gte: now } } }, { $group: { _id: '$authId' } }, { $count: 'n' }],
        endingSoon: [{ $match: { status: 1, endDate: { $gte: now, $lte: new Date(now.getTime() + 3 * DAY) } } }, { $group: { _id: '$authId' } }, { $count: 'n' }],
        revenue: [
          { $match: paid },
          {
            $group: {
              _id: '$currency',
              all: { $sum: '$amount' },
              month: { $sum: { $cond: [{ $gte: ['$paymentDate', monthStart] }, '$amount', 0] } },
              lastMonth: { $sum: { $cond: [{ $and: [{ $gte: ['$paymentDate', lastMonthStart] }, { $lt: ['$paymentDate', monthStart] }] }, '$amount', 0] } },
              paymentsThisMonth: { $sum: { $cond: [{ $gte: ['$paymentDate', monthStart] }, 1, 0] } },
            },
          },
        ],
        daily: [
          { $match: { ...paid, paymentDate: { $gte: thirtyAgo } } },
          { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$paymentDate', timezone: 'Africa/Lagos' } }, currency: '$currency' }, amount: { $sum: '$amount' }, n: { $sum: 1 } } },
        ],
        failedThisMonth: [{ $match: { status: -2, paymentDate: { $gte: monthStart } } }, { $count: 'n' }],
        latest: [
          { $match: paid },
          { $sort: { paymentDate: -1 } },
          { $limit: 6 },
          { $lookup: { from: 'authentications', localField: 'authId', foreignField: '_id', as: 'a' } },
          { $lookup: { from: 'plans', localField: 'planId', foreignField: '_id', as: 'p' } },
          { $project: { amount: 1, currency: 1, paymentDate: 1, paymentMethod: 1, region: { $ifNull: ['$region', DEFAULT_REGION] }, username: { $arrayElemAt: ['$a.username', 0] }, plan: { $arrayElemAt: ['$p.name', 0] } } },
        ],
      },
    },
  ]);

  const [arbs] = await ArbitrageModel.aggregate([
    { $match: { status: 1 } },
    {
      $facet: {
        byType: [{ $group: { _id: { $toLower: '$gameType' }, n: { $sum: 1 }, best: { $max: '$arbPercentage' } } }],
        bySport: [{ $group: { _id: '$sport', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 }],
        lastSeen: [{ $sort: { updatedAt: -1 } }, { $limit: 1 }, { $project: { updatedAt: 1 } }],
      },
    },
  ]);

  const sources = await new AuthService().sourceCounts('user');
  const unreadSupport = await new SupportService().countSupport({ status: 0 } as any);
  const { regions } = await getCatalog();
  const regionName = Object.fromEntries(regions.map((r) => [r.code, r.name]));

  // one entry per day for the last 30 days, also days without sign-ups or payments
  const days: string[] = [];
  for (let i = 29; i >= 0; i--) days.push(new Date(today.getTime() - i * DAY).toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' }));
  const signups = new Map((users?.daily ?? []).map((d: any) => [d._id, d.n]));
  const currencies = Array.from(new Set((plans?.daily ?? []).map((d: any) => d._id.currency))) as string[];

  return {
    users: {
      total: count(users?.total),
      today: count(users?.today),
      week: count(users?.week),
      month: count(users?.month),
      verified: count(users?.verified),
      telegram: count(users?.telegram),
      push: count(users?.push),
      latest: (users?.latest ?? []).map((u: any) => ({ ...u, regionName: regionName[u.region] ?? u.region })),
    },
    plans: {
      runningUsers: count(plans?.runningUsers),
      endingSoon: count(plans?.endingSoon),
      failedThisMonth: count(plans?.failedThisMonth),
      byRegion: (plans?.running ?? []).map((r: any) => ({ region: r._id, name: regionName[r._id] ?? r._id, plans: r.plans, users: r.users })),
      revenue: (plans?.revenue ?? []).map((r: any) => ({ currency: r._id, all: r.all, month: r.month, lastMonth: r.lastMonth, paymentsThisMonth: r.paymentsThisMonth })),
      latest: (plans?.latest ?? []).map((p: any) => ({ ...p, regionName: regionName[p.region] ?? p.region })),
    },
    arbitrages: {
      prematch: arbs?.byType?.find((t: any) => t._id === 'prematch') ?? { n: 0, best: 0 },
      live: arbs?.byType?.find((t: any) => t._id === 'live') ?? { n: 0, best: 0 },
      bySport: (arbs?.bySport ?? []).map((s: any) => ({ sport: s._id, n: s.n })),
      lastSeen: arbs?.lastSeen?.[0]?.updatedAt ?? null, // when a scan last touched an active arbitrage
    },
    sources: sources.sources,
    unreadSupport,
    daily: {
      days,
      signups: days.map((d) => signups.get(d) ?? 0),
      revenue: currencies.map((c) => ({
        currency: c,
        amounts: days.map((d) => (plans?.daily ?? []).filter((x: any) => x._id.day === d && x._id.currency === c).reduce((s: number, x: any) => s + x.amount, 0)),
      })),
    },
  };
}

// ---- One user, for the admin user page

/** Remove what an administrator never needs to see: push keys, codes in progress, link tokens, chat ids. */
export function maskUser(auth: any) {
  const pending = (v: any) => ({ ...v, verifiedOn: v?.verifiedOn instanceof Date || typeof v?.verifiedOn === 'string' ? v.verifiedOn : v?.verifiedOn === false ? false : 'pending' });
  const settings = auth.settings ? { ...auth.settings } : auth.settings;
  if (settings) delete settings.telegramLink;
  return {
    ...auth,
    telegramChatId: undefined,
    telegramConnected: !!auth.telegramChatId,
    Oauth: auth.Oauth ? { service: auth.Oauth.service, email: auth.Oauth.email, name: auth.Oauth.name } : undefined,
    devices: (Array.isArray(auth.devices) ? auth.devices : []).map((d: any) => {
      const { notificationSubscription, ...rest } = d ?? {};
      return { ...rest, pushEnabled: !!notificationSubscription };
    }),
    verifications: (Array.isArray(auth.verifications) ? auth.verifications : []).map(pending),
    verificationsArchive: (Array.isArray(auth.verificationsArchive) ? auth.verificationsArchive : []).map(pending),
    settings,
  };
}

/** What matters about a user at a glance: region and bookmakers, plans, money, alerts, referrals. */
export async function userOverview(auth: any) {
  const { accessFor, activePlansOf } = await import('./access.service');
  const settings = auth.settings ?? {};
  const plans = await activePlansOf(auth._id);
  const access = await accessFor(settings, plans);
  const { regions } = await getCatalog();
  const name = (code: string) => regions.find((r) => r.code === code)?.name ?? code;
  const subs: any[] = Array.isArray(auth.subscriptions) ? auth.subscriptions : [];
  const paidSubs = subs.filter((s) => s.status === 1 && Number(s.amount) > 0 && s.paymentMethod !== 'referral');
  const paidBy: Record<string, number> = {};
  for (const s of paidSubs) paidBy[s.currency] = (paidBy[s.currency] ?? 0) + Number(s.amount);
  const code = auth.referral?.myReferralCode;
  const invited = code ? await AuthenticationModel.countDocuments({ 'referral.referralCode': code }) : 0;
  const invitedPaid = code ? await AuthenticationModel.countDocuments({ 'referral.referralCode': code, 'referral.rewardedAt': { $exists: true } }) : 0;
  const lastDevice = [...(auth.devices ?? [])].sort((a: any, b: any) => new Date(b?.lastLogin ?? 0).getTime() - new Date(a?.lastLogin ?? 0).getTime())[0];
  const rules: any[] = Array.isArray(settings.alertRules) ? settings.alertRules : [];
  const level = Number(settings.arbitrageAlert);
  return {
    region: { code: access.homeRegion, name: name(access.homeRegion), planRegions: access.planRegions.map((r) => ({ code: r, name: name(r) })) },
    bookmakers: {
      on: access.allowed.length,
      available: access.available.length,
      off: access.disabled.filter((n) => access.available.some((b) => b.name === n)),
      borrowed: access.borrowed.map((b) => b.name),
      sites: access.groups.map((g) => ({ group: g.members.join(' / '), uses: g.chosen, on: g.on })),
    },
    plans: {
      running: plans.plans.map((p) => ({ region: p.region, regionName: name(p.region), endDate: p.endDate, durationInDays: p.durationInDays })),
      monthly: plans.monthly,
      payments: paidSubs.length,
      paidBy,
      lastPayment: paidSubs.sort((a, b) => new Date(b.paymentDate).getTime() - new Date(a.paymentDate).getTime())[0]?.paymentDate ?? null,
      failed: subs.filter((s) => s.status === -2).length,
    },
    alerts: {
      push: (auth.devices ?? []).some((d: any) => d?.status === 1 && d?.notificationSubscription),
      telegram: !!auth.telegramChatId,
      level: Number.isFinite(level) && level < 100 ? level : null,
      rules: rules.length,
      activeRules: rules.filter((r) => r.active !== false).length,
    },
    preferences: { currency: settings.currency ?? 'NGN', timezone: settings.timezone ?? 'Africa/Lagos', oddType: settings.oddType ?? 'decimal', sortBy: settings.sortBy ?? null },
    referral: { source: auth.referral?.referralSource ?? 'unknown', invitedBy: auth.referral?.referralCode ?? null, code: code ?? null, invited, invitedPaid },
    activity: { lastLogin: lastDevice?.lastLogin ?? null, lastLocation: lastDevice?.location ?? null, devices: (auth.devices ?? []).length },
  };
}
