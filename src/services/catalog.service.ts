import mongoose from 'mongoose';
import BookmakerModel from '../infrastructure/mongodb/models/bookmaker.model';
import RegionModel from '../infrastructure/mongodb/models/region.model';
import PlanModel from '../infrastructure/mongodb/models/plan.model';
import { ourBookmakers } from '../utils/helpers';
import logger from '../utils/logger';
import { ICON_BASE_URL, iconExists, uploadedIconHash } from './bookmaker-icon.service';

export type Bookmaker = { _id?: string; name: string; key: string; folder: string; icon: string; link: string; regions: string[]; status: number; group?: string; linkFind?: string; linkReplace?: string };
export type Region = { _id?: string; code: string; name: string; currency: string; status: number };

export const DEFAULT_REGION = 'NG';

// Used until an admin saves the first change (then these are written to the database once)
export const DEFAULT_REGIONS: Region[] = [
  { code: 'NG', name: 'Nigeria', currency: 'NGN', status: 1 },
  { code: 'GH', name: 'Ghana', currency: 'GHS', status: 1 },
  { code: 'KE', name: 'Kenya', currency: 'KES', status: 1 },
  { code: 'UG', name: 'Uganda', currency: 'UGX', status: 1 },
  { code: 'TZ', name: 'Tanzania', currency: 'TZS', status: 1 },
  { code: 'ZA', name: 'South Africa', currency: 'ZAR', status: 1 },
];
// SportyBet and Football.com show the same odds (same matches and ids): users pick one of them
const DEFAULT_GROUPS: Record<string, string> = { Sportybet: 'sportybet', 'Football.com': 'sportybet' };
// Match links between them (Nigeria; the rule sits on the site the link is turned into). Checked by the engine on
// 1,389 matches: 1,369 exact, the rest differ only in a league/team name with the same match id.
const DEFAULT_LINK_RULES: Record<string, { linkFind: string; linkReplace: string }> = {
  'Football.com': { linkFind: 'sportybet.com/ng/sport/', linkReplace: 'football.com/ng/m/sport/' },
  Sportybet: { linkFind: 'football.com/ng/m/sport/', linkReplace: 'sportybet.com/ng/sport/' },
};
// Every bookmaker in the code today is a Nigerian site
export const DEFAULT_BOOKMAKERS: Bookmaker[] = ourBookmakers.map((b: any) => ({
  name: b.name,
  key: String(b.folder).replace(/^_/, ''),
  folder: b.folder,
  icon: b.icon,
  link: b.link,
  regions: [DEFAULT_REGION],
  status: b.status ?? 1,
  group: DEFAULT_GROUPS[b.name] ?? '',
  linkFind: DEFAULT_LINK_RULES[b.name]?.linkFind ?? '',
  linkReplace: DEFAULT_LINK_RULES[b.name]?.linkReplace ?? '',
}));
// Names users could choose before regions existed: their old "on" list is read against these only, so a
// bookmaker added later is never mistaken for one they turned off
export const LEGACY_BOOKMAKER_NAMES: string[] = ourBookmakers.map((b: any) => b.name);

const KEEP_FOR_MS = 60_000;
let cache: { at: number; bookmakers: Bookmaker[]; regions: Region[]; saved: boolean } | null = null;

const plain = (doc: any) => ({ ...doc, _id: doc._id ? String(doc._id) : undefined });

/** Bookmakers and regions: from the database, or the defaults while nothing was saved. Kept a minute. */
export async function getCatalog(force = false) {
  if (!force && cache && Date.now() - cache.at < KEEP_FOR_MS) return cache;
  try {
    const [bookmakers, regions] = await Promise.all([BookmakerModel.find().lean(), RegionModel.find().lean()]);
    cache = {
      at: Date.now(),
      bookmakers: bookmakers.length ? (bookmakers as any[]).map(plain) : DEFAULT_BOOKMAKERS,
      regions: regions.length ? (regions as any[]).map(plain) : DEFAULT_REGIONS,
      saved: bookmakers.length > 0 || regions.length > 0,
    };
  } catch (error: any) {
    logger.error(`Catalog: could not read bookmakers/regions: ${error?.message ?? error}`);
    if (!cache) cache = { at: Date.now(), bookmakers: DEFAULT_BOOKMAKERS, regions: DEFAULT_REGIONS, saved: false };
  }
  return cache;
}

/** The last catalog read (or the defaults), for code that cannot wait (e.g. formatting a list). */
export function getCatalogNow() {
  if (!cache || Date.now() - cache.at > KEEP_FOR_MS) getCatalog().catch(() => undefined); // refresh in the background
  return cache ?? { at: 0, bookmakers: DEFAULT_BOOKMAKERS, regions: DEFAULT_REGIONS, saved: false };
}

/** A bookmaker by the name used in arbitrages (or its scanner key), any letter case. */
export function findBookmaker(nameOrKey: string): Bookmaker | undefined {
  const wanted = String(nameOrKey ?? '').toLowerCase();
  return getCatalogNow().bookmakers.find((b) => b.name.toLowerCase() === wanted || b.key.toLowerCase() === wanted);
}

/** Every spelling a bookmaker may have in stored arbitrages (proper name, scanner key, in any common case). */
export function scannerSpellings(names: string[]): string[] {
  const out = new Set<string>();
  for (const name of names) {
    const b = findBookmaker(name);
    for (const v of [name, b?.name, b?.key].filter(Boolean) as string[]) {
      out.add(v); out.add(v.toLowerCase()); out.add(v.toUpperCase());
    }
  }
  return Array.from(out);
}

/** Regions people can pick: open, and with at least one shown bookmaker (an empty region is no use yet). */
export async function openRegions() {
  const { regions, bookmakers } = await getCatalog();
  return regions
    .filter((r) => r.status === 1)
    .map((r) => ({ ...r, bookmakers: bookmakers.filter((b) => b.status === 1 && b.regions.includes(r.code)) }))
    .filter((r) => r.bookmakers.length > 0);
}

export async function isOpenRegion(code: unknown) {
  const c = typeof code === 'string' ? code.toUpperCase() : '';
  return (await openRegions()).some((r) => r.code === c) ? c : null;
}

// ---- Admin changes. The first change writes the defaults to the database, so nothing is lost.
async function seedIfEmpty() {
  let seeded = false;
  if ((await BookmakerModel.estimatedDocumentCount()) === 0) {
    await BookmakerModel.insertMany(DEFAULT_BOOKMAKERS.map(({ _id, ...b }) => b), { ordered: false }).catch(() => undefined);
    seeded = true;
  }
  if ((await RegionModel.estimatedDocumentCount()) === 0) {
    await RegionModel.insertMany(DEFAULT_REGIONS.map(({ _id, ...r }) => r), { ordered: false }).catch(() => undefined);
  }
  return seeded;
}

export class CatalogError extends Error {}

const cleanCodes = (codes: unknown) =>
  Array.from(new Set((Array.isArray(codes) ? codes : []).filter((c) => typeof c === 'string' && /^[A-Za-z]{2}$/.test(c)).map((c) => c.toUpperCase())));

// The icon: an uploaded one (api.oddsplug.com/v1/users/bookmaker-icons/<hash>.png) or a link (https:// only).
// The server never downloads a link. Not sent: the saved one is kept. Unchanged: accepted as it is.
const BUCKET_PREFIX = /\/bucket\/bookmakers\/?$/;
async function cleanIcon(input: any) {
  const current: any = input?._id && mongoose.isValidObjectId(input._id) ? await BookmakerModel.findById(input._id).lean() : null;
  if (!input || !('icon' in input) || input.icon === undefined) return current?.icon ?? '';
  if (typeof input.icon !== 'string') throw new CatalogError('The icon must be an address');
  const icon = input.icon.trim();
  if (!icon) return '';
  if (BUCKET_PREFIX.test(icon)) throw new CatalogError("Add the icon's file name after .../bucket/bookmakers/ (e.g. bet9ja.png), or upload a picture");
  if (current && icon === current.icon) return icon;
  if (icon.length > 300) throw new CatalogError('The icon address is too long (at most 300 characters)');
  if (!/^https:\/\/[^\s/]+\.[^\s]+$/.test(icon)) throw new CatalogError('The icon address must start with https://');
  if (icon.startsWith(ICON_BASE_URL)) {
    const hash = uploadedIconHash(icon);
    if (!hash || !(await iconExists(hash))) throw new CatalogError('This uploaded picture was not found. Upload it again.');
  }
  return icon;
}

export async function saveBookmaker(input: any) {
  // the first change saves the defaults; if it was an edit of one of them (it has no id yet), edit that one
  const seeded = await seedIfEmpty();
  const name = typeof input?.name === 'string' ? input.name.trim().slice(0, 60) : '';
  if (!name) throw new CatalogError('The bookmaker needs a name (exactly as the scanner writes it)');
  const key = (typeof input?.key === 'string' && input.key.trim() ? input.key.trim() : name).toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 40);
  const regions = cleanCodes(input?.regions);
  if (regions.length === 0) throw new CatalogError('Choose at least one region for the bookmaker');
  const known = (await getCatalog(true)).regions.map((r) => r.code);
  const unknown = regions.filter((r) => !known.includes(r));
  if (unknown.length) throw new CatalogError(`Unknown region: ${unknown.join(', ')}. Add the region first.`);
  const data = {
    name,
    key,
    folder: typeof input?.folder === 'string' ? input.folder.trim().slice(0, 40) : key,
    icon: await cleanIcon(input),
    link: typeof input?.link === 'string' ? input.link.trim().slice(0, 300) : '',
    regions,
    status: input?.status === 0 ? 0 : 1,
    group: typeof input?.group === 'string' ? input.group.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40) : '',
    linkFind: typeof input?.linkFind === 'string' ? input.linkFind.trim().slice(0, 200) : '',
    linkReplace: typeof input?.linkReplace === 'string' ? input.linkReplace.trim().slice(0, 200) : '',
  };
  const sameName: any = await BookmakerModel.findOne({ name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }).lean();
  if (seeded && !input?._id && sameName) input = { ...input, _id: String(sameName._id) };
  if (sameName && String(sameName._id) !== String(input?._id ?? '')) throw new CatalogError(`A bookmaker called ${name} already exists`);
  const saved = input?._id
    ? await BookmakerModel.findByIdAndUpdate(input._id, data, { new: true }).lean()
    : await BookmakerModel.create(data);
  if (!saved) throw new CatalogError('Bookmaker not found');
  await getCatalog(true);
  return saved;
}

export async function saveRegion(input: any) {
  await seedIfEmpty();
  const code = typeof input?.code === 'string' ? input.code.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(code)) throw new CatalogError('The region code is the 2-letter country code, e.g. GH');
  const name = typeof input?.name === 'string' ? input.name.trim().slice(0, 60) : '';
  if (!name) throw new CatalogError('The region needs a name');
  const currency = typeof input?.currency === 'string' ? input.currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(currency)) throw new CatalogError('The currency is a 3-letter code, e.g. GHS');
  const saved = await RegionModel.findOneAndUpdate(
    { code },
    { code, name, currency, status: input?.status === 0 ? 0 : 1 },
    { new: true, upsert: true }
  ).lean();
  await getCatalog(true);
  return saved;
}

/** Set one region's price on each plan (plans.cost holds one entry per region). amount null removes it. */
export async function saveRegionPrices(regionCode: unknown, prices: unknown) {
  const code = typeof regionCode === 'string' ? regionCode.toUpperCase() : '';
  const region = (await getCatalog(true)).regions.find((r) => r.code === code);
  if (!region) throw new CatalogError('Unknown region');
  const list = Array.isArray(prices) ? prices : [];
  for (const p of list) {
    const plan: any = await PlanModel.findById(p?.planId);
    if (!plan) continue;
    const amount = p?.amount === null || p?.amount === '' ? null : Number(p.amount);
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) throw new CatalogError(`Enter a price above 0 for ${plan.name}`);
    const cost = (Array.isArray(plan.cost) ? plan.cost : []).filter((c: any) => !costIsFor(c, region));
    if (amount !== null) cost.push({ amount, currency: region.currency, country: region.name, region: region.code });
    plan.cost = cost;
    plan.markModified('cost');
    await plan.save();
  }
}

/** A plan price entry belongs to a region by code (new) or country name (older entries). */
export const costIsFor = (cost: any, region: Region) =>
  (cost?.region && String(cost.region).toUpperCase() === region.code) || (!cost?.region && cost?.country === region.name);

export function priceFor(plan: any, region: Region) {
  const cost = (Array.isArray(plan?.cost) ? plan.cost : []).find((c: any) => costIsFor(c, region));
  return cost ? { amount: Number(cost.amount), currency: cost.currency ?? region.currency } : null;
}
