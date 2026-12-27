import mongoose from 'mongoose';
import SubscriptionModel from '../infrastructure/mongodb/models/subscription.model';
import { getCatalog, DEFAULT_REGION, LEGACY_BOOKMAKER_NAMES, Bookmaker } from './catalog.service';

export const MAX_BORROWED = 3;
export const BORROW_LOCK_DAYS = 7;
export const MONTHLY_PLAN_DAYS = 28; // a plan this long or longer counts as monthly (borrowing is for monthly plans)

export type ActivePlans = { regions: string[]; monthly: boolean; plans: { region: string; endDate: Date; durationInDays: number }[] };

/** The plans a user has running now: their regions and whether any is monthly. */
export async function activePlansOf(authId: any): Promise<ActivePlans> {
  if (!authId) return { regions: [], monthly: false, plans: [] };
  const rows: any[] = await SubscriptionModel.aggregate([
    { $match: { authId: new mongoose.Types.ObjectId(String(authId)), status: 1, endDate: { $gte: new Date() } } },
    { $lookup: { from: 'plans', localField: 'planId', foreignField: '_id', as: 'plan' } },
    { $project: { region: { $ifNull: ['$region', DEFAULT_REGION] }, endDate: 1, durationInDays: { $ifNull: [{ $arrayElemAt: ['$plan.durationInDays', 0] }, 0] } } },
  ]);
  return fromPlanRows(rows);
}

export function fromPlanRows(rows: any[]): ActivePlans {
  const plans = rows.map((r) => ({ region: String(r.region ?? DEFAULT_REGION).toUpperCase(), endDate: r.endDate, durationInDays: Number(r.durationInDays) || 0 }));
  return {
    regions: Array.from(new Set(plans.map((p) => p.region))),
    monthly: plans.some((p) => p.durationInDays >= MONTHLY_PLAN_DAYS),
    plans,
  };
}

/** Their turned-off list. Before regions existed they kept an "on" list: anything of the old list they lacked is off. */
export function disabledOf(settings: any): string[] {
  if (Array.isArray(settings?.disabledBookmakers)) return settings.disabledBookmakers;
  if (Array.isArray(settings?.bookmakers)) return LEGACY_BOOKMAKER_NAMES.filter((n) => !settings.bookmakers.includes(n));
  return [];
}

export function borrowLocksOf(settings: any, now = Date.now()): Date[] {
  return (Array.isArray(settings?.borrowLocks) ? settings.borrowLocks : [])
    .map((d: any) => new Date(d))
    .filter((d: Date) => d.getTime() > now);
}

export type Access = {
  homeRegion: string;
  regions: string[];          // home region + regions with a running plan
  planRegions: string[];
  monthly: boolean;           // can borrow
  available: Bookmaker[];     // every shown bookmaker of their regions
  disabled: string[];
  borrowed: { name: string; since: Date }[];
  freeBorrowSlots: number;
  locks: Date[];
  allowed: string[];          // names they see arbitrages for
};

/**
 * What a logged-in user sees: every bookmaker of their regions except the ones they turned off, plus up to
 * three borrowed from other regions while they have a monthly plan.
 */
export async function accessFor(settings: any, plans: ActivePlans): Promise<Access> {
  const { bookmakers } = await getCatalog();
  const homeRegion = typeof settings?.region === 'string' && settings.region ? settings.region.toUpperCase() : DEFAULT_REGION;
  const regions = Array.from(new Set([homeRegion, ...plans.regions]));
  const shown = bookmakers.filter((b) => b.status === 1);
  const available = shown.filter((b) => b.regions.some((r) => regions.includes(r)));
  const disabled = disabledOf(settings);
  const borrowedAll: { name: string; since: Date }[] = Array.isArray(settings?.borrowedBookmakers) ? settings.borrowedBookmakers : [];
  // a borrowed bookmaker counts only on a monthly plan, while it is shown, and if it is not already theirs
  const borrowed = plans.monthly
    ? borrowedAll.filter((x) => shown.some((b) => b.name === x.name) && !available.some((b) => b.name === x.name))
    : [];
  const locks = borrowLocksOf(settings);
  const allowed = Array.from(new Set([
    ...available.filter((b) => !disabled.includes(b.name)).map((b) => b.name),
    ...borrowed.map((b) => b.name),
  ]));
  return {
    homeRegion,
    regions,
    planRegions: plans.regions,
    monthly: plans.monthly,
    available,
    disabled,
    borrowed,
    freeBorrowSlots: Math.max(0, MAX_BORROWED - borrowedAll.length - locks.length),
    locks,
    allowed,
  };
}

/** True when every bookmaker of the arbitrage is one this user sees. */
export const arbitrageAllowed = (arbBookmakers: { bookmaker: string }[], allowed: string[]) => {
  const set = new Set(allowed.map((n) => n.toLowerCase()));
  return arbBookmakers.every((b) => set.has(String(b.bookmaker).toLowerCase()));
};
