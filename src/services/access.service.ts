import mongoose from 'mongoose';
import SubscriptionModel from '../infrastructure/mongodb/models/subscription.model';
import { getCatalog, findBookmaker, DEFAULT_REGION, LEGACY_BOOKMAKER_NAMES, Bookmaker } from './catalog.service';
import { playerKey } from '../utils/player';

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
  groups: Alternative[];      // sites that show the same odds, in their regions: they use one of each group
  aliases: Record<string, string>; // site of a group -> the site of that group they use
};

export type Alternative = { key: string; group: string; region: string; members: string[]; chosen: string; on: boolean };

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

  // Groups: sites of one group in one region show the same odds. They use one of them (their choice, else the
  // one they kept on when they had turned the other off, else the group's main site); the group is off only
  // when they turned all of its sites off.
  const byGroup = new Map<string, Bookmaker[]>();
  for (const b of available) {
    if (!b.group) continue;
    for (const r of b.regions.filter((x) => regions.includes(x))) {
      const key = `${b.group}:${r}`;
      byGroup.set(key, [...(byGroup.get(key) ?? []).filter((m) => m.name !== b.name), b]);
    }
  }
  const saved: Record<string, string> = settings?.alternatives && typeof settings.alternatives === 'object' ? settings.alternatives : {};
  const groups: Alternative[] = [];
  const aliases: Record<string, string> = {};
  for (const [key, members] of byGroup) {
    if (members.length < 2) continue;
    const group = key.split(':')[0];
    const on = members.filter((m) => !disabled.includes(m.name));
    const chosen =
      members.find((m) => m.name === saved[key])?.name ??
      (on.length === 1 ? on[0].name : (members.find((m) => m.key === group) ?? members[0]).name);
    groups.push({ key, group, region: key.split(':')[1], members: members.map((m) => m.name), chosen, on: on.length > 0 });
    if (on.length > 0) for (const m of members) aliases[m.name] = chosen;
  }
  const grouped = new Set(groups.flatMap((g) => g.members));

  const allowed = Array.from(new Set([
    ...available.filter((b) => !grouped.has(b.name) && !disabled.includes(b.name)).map((b) => b.name),
    // every site of a group that is on: an arbitrage scanned at either one is shown under the site they use
    ...groups.filter((g) => g.on).flatMap((g) => g.members),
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
    groups,
    aliases,
  };
}

/** A match link of one site of a group, turned into the same match at another site of the group. */
export function rewriteLink(link: unknown, target?: Bookmaker) {
  if (!target) return link;
  if (target.linkFind && typeof link === 'string' && link.includes(target.linkFind)) return link.split(target.linkFind).join(target.linkReplace ?? '');
  return target.link || link;
}

/**
 * Arbitrages as this user sees them: a site of a group is shown as the site of that group they use (its name,
 * logo and link), with a note that the odds were read at the other site and without the other site's booking
 * codes. An arbitrage whose two sides end up at the same site is dropped, and when the same opportunity was
 * scanned at both sites only one is kept (the one read at the site they use).
 */
export function applyAlternatives(arbs: any[], aliases: Record<string, string>) {
  if (!aliases || Object.keys(aliases).length === 0) return arbs;
  const out: any[] = [];
  const index = new Map<string, number>();
  for (const arb of arbs) {
    let swapped = 0;
    const books = (arb.bookmakers ?? []).map((b: any) => {
      const to = aliases[b.bookmaker];
      if (!to || to === b.bookmaker) return b;
      swapped++;
      const target = findBookmaker(to);
      return { ...b, bookmaker: to, icon: target?.icon || b.icon, link: rewriteLink(b.link, target), alternativeOf: b.bookmaker };
    });
    if (new Set(books.map((b: any) => b.bookmaker)).size < books.length) continue; // both sides at the same site
    let bookingCodes = arb.bookingCodes;
    if (swapped && bookingCodes && typeof bookingCodes === 'object') {
      bookingCodes = { ...bookingCodes };
      for (const b of books) if (b.alternativeOf) delete bookingCodes[b.market]; // that site's code does not work here
    }
    const next = { ...arb, bookmakers: books, bookingCodes };
    // a player arbitrage also needs its player and line: p_assists of two players is two opportunities
    const key = `${arb.matchId}|${arb.marketCode}|${playerKey(arb)}|${books.map((b: any) => `${b.bookmaker}:${b.market}`).sort().join(',')}`;
    const at = index.get(key);
    if (at === undefined) { index.set(key, out.length); out.push({ arb: next, swapped }); }
    else if (swapped < out[at].swapped) out[at] = { arb: next, swapped };
  }
  return out.map((x) => x.arb);
}

/** True when every bookmaker of the arbitrage is one this user sees. */
export const arbitrageAllowed = (arbBookmakers: { bookmaker: string }[], allowed: string[]) => {
  const set = new Set(allowed.map((n) => n.toLowerCase()));
  return arbBookmakers.every((b) => set.has(String(b.bookmaker).toLowerCase()));
};
