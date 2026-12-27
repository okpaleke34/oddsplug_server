import SportModel from '../infrastructure/mongodb/models/sport.model';
import UtilityService from './utility.service';
import UtilityModel from '../infrastructure/mongodb/models/utility.model';
import logger from '../utils/logger';

export type Sport = { _id?: string; name: string; idName: string; icon: string; order: number; status: number };

// The sports users could choose before the list moved to the database. Users' saved choices are read against
// these only, so a sport added later (e.g. Floorball) is never mistaken for one they turned off.
export const LEGACY_SPORT_NAMES: string[] = [
  'American Football', 'Baseball', 'Basketball', 'Boxing', 'Cricket', 'Darts', 'Esports', 'Football',
  'Futsal', 'Handball', 'Ice Hockey', 'MMA', 'Rugby', 'Table Tennis', 'Tennis', 'Volleyball',
];

// Used until an admin saves the first change. Only the sports scanned today are on; icons are the template's
// (Glyphter) classes, and a sport without one is shown under "Others".
const d = (order: number, name: string, idName: string, icon: string, status = 0): Sport => ({ name, idName, icon, order, status });
export const DEFAULT_SPORTS: Sport[] = [
  d(1, 'Football', 'football', 'icon-football', 1),
  d(2, 'Basketball', 'basketball', 'icon-basketball', 1),
  d(3, 'Tennis', 'tennis', 'icon-tennis', 1),
  d(4, 'Table Tennis', 'table_tennis', 'icon-ttennis', 1),
  d(5, 'Ice Hockey', 'ice_hockey', 'icon-icehockey', 1),
  d(6, 'Baseball', 'baseball', 'icon-baseball'),
  d(7, 'American Football', 'american_football', 'icon-afootball'),
  d(8, 'Volleyball', 'volleyball', 'icon-volly'),
  d(9, 'Cricket', 'cricket', 'icon-cricket'),
  d(10, 'Darts', 'darts', 'icon-darts'),
  d(11, 'Handball', 'handball', 'icon-handball'),
  d(12, 'Rugby', 'rugby', ''),
  d(13, 'Futsal', 'futsal', ''),
  d(14, 'Boxing', 'boxing', ''),
  d(15, 'Esports', 'esports', ''),
  d(16, 'MMA', 'mma', ''),
];

/** "Ice Hockey", "ice-hockey", "ice_hockey" -> "ice_hockey" */
export const toIdName = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');

const KEEP_FOR_MS = 60_000;
let cache: { at: number; sports: Sport[]; saved: boolean } | null = null;
const plain = (doc: any): Sport => ({ ...doc, _id: doc._id ? String(doc._id) : undefined });
const byOrder = (a: Sport, b: Sport) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name);

/** Every sport (on and off), from the database or the defaults while nothing was saved. Kept a minute. */
export async function getSports(force = false) {
  if (!force && cache && Date.now() - cache.at < KEEP_FOR_MS) return cache;
  try {
    const sports = (await SportModel.find().lean()) as any[];
    cache = { at: Date.now(), sports: (sports.length ? sports.map(plain) : DEFAULT_SPORTS).sort(byOrder), saved: sports.length > 0 };
  } catch (error: any) {
    logger.error(`Sports: could not read the sports list: ${error?.message ?? error}`);
    // keep the list in memory (or the defaults) and try again in a minute, not on every request
    cache = cache ? { ...cache, at: Date.now() } : { at: Date.now(), sports: [...DEFAULT_SPORTS].sort(byOrder), saved: false };
  }
  return cache;
}

/** The last list read (or the defaults), for code that cannot wait. Refreshed in the background. */
export function getSportsNow() {
  if (!cache || Date.now() - cache.at > KEEP_FOR_MS) getSports().catch(() => undefined);
  return cache ?? { at: 0, sports: [...DEFAULT_SPORTS].sort(byOrder), saved: false };
}

/** A sport by its name or idName, any letter case, "-" or spaces for "_". */
export function findSport(nameOrId: unknown): Sport | undefined {
  const wanted = toIdName(nameOrId);
  if (!wanted) return undefined;
  return getSportsNow().sports.find((s) => s.idName === wanted || toIdName(s.name) === wanted);
}

/** The engine key of a sport; a sport that is not listed yet is turned into one ("Floorball" -> "floorball"). */
export const idNameFor = (sport: unknown) => findSport(sport)?.idName ?? toIdName(sport);

/** Sports that are on for everyone, in order. */
export async function activeSports() {
  return (await getSports()).sports.filter((s) => s.status === 1);
}
export const activeSportsNow = () => getSportsNow().sports.filter((s) => s.status === 1);

/** Is this sport (exactly as the engine sends it) on for everyone? Off: saved, but not shown and no alerts. */
export async function isSportOn(name: unknown) {
  return (await activeSports()).some((s) => s.name === name);
}

// ---------------------------------------------------------------------------------------------------------
// Sports a user turned off. New: settings.disabledSports. Old: settings.sports, the ones they had on, read
// against the fixed list of 16 only (a sport added later is on). Worked out when reading; written only when
// the user saves their settings.
// ---------------------------------------------------------------------------------------------------------
// 7 users never got these ten when they were added: for them, missing exactly these means nothing turned off
const NEVER_ADDED = ['American Football', 'Baseball', 'Boxing', 'Darts', 'Esports', 'Futsal', 'Handball', 'MMA', 'Rugby', 'Volleyball'];

export function turnedOffSports(settings: any): string[] {
  if (Array.isArray(settings?.disabledSports)) return settings.disabledSports.filter((n: unknown) => typeof n === 'string');
  if (!Array.isArray(settings?.sports)) return [];
  const missing = LEGACY_SPORT_NAMES.filter((n) => !settings.sports.includes(n));
  const sameAsNeverAdded = missing.length === NEVER_ADDED.length && NEVER_ADDED.every((n) => missing.includes(n));
  return sameAsNeverAdded ? [] : missing;
}

/** The sports this user sees: on for everyone and not turned off by them. */
export async function sportsShownTo(settings: any) {
  const off = turnedOffSports(settings);
  return (await activeSports()).map((s) => s.name).filter((n) => !off.includes(n));
}

/** For saving: only sports from the list, once each, and the old "on" list kept in step (older code reads it). */
export async function cleanDisabledSports(value: unknown) {
  const known = (await getSports()).sports.map((s) => s.name);
  const disabledSports = Array.isArray(value) ? Array.from(new Set(value.filter((n): n is string => typeof n === 'string' && known.includes(n)))) : [];
  const sports = Array.from(new Set([...LEGACY_SPORT_NAMES, ...known])).filter((n) => !disabledSports.includes(n));
  return { disabledSports, sports };
}

/** Names of the sports with their own header tab (on, with an icon); every other sport is under "Others". */
export const tabSportNames = () => activeSportsNow().filter((s) => s.icon).map((s) => s.name);

// ---------------------------------------------------------------------------------------------------------
// Market names: utilities > market_definition_<idName> (written by the engine's run_add_sport.py).
// Read for every list, every scanner post and every alert, so kept in memory: 10 minutes when found, 1 minute
// when missing. If a refresh fails, the names already in memory are kept.
// ---------------------------------------------------------------------------------------------------------
const FOUND_FOR_MS = 10 * 60_000;
const MISSING_FOR_MS = 60_000;
type Cached = { at: number; keepFor: number; data: any };
const utilityCache = new Map<string, Cached>();
const reading = new Map<string, Promise<any>>();

async function utilityData(name: string) {
  const cached = utilityCache.get(name);
  if (cached && Date.now() - cached.at < cached.keepFor) return cached.data;
  const already = reading.get(name);
  if (already) return already;
  const read = (async () => {
    try {
      const found: any = await new UtilityService().getUtilityByName(name);
      const data = found?.data ?? null;
      utilityCache.set(name, { at: Date.now(), keepFor: data ? FOUND_FOR_MS : MISSING_FOR_MS, data });
      return data;
    } catch (error: any) {
      logger.error(`Sports: could not read ${name}: ${error?.message ?? error}${cached?.data ? ' (using the copy in memory)' : ''}`);
      utilityCache.set(name, { at: Date.now(), keepFor: MISSING_FOR_MS, data: cached?.data ?? null });
      return cached?.data ?? null;
    } finally {
      reading.delete(name);
    }
  })();
  reading.set(name, read);
  return read;
}

/** {marketCode: {name, desc}} of a sport (by name or idName), or null when there are none. */
export const marketDefinitionsFor = (sport: unknown): Promise<Record<string, { name: string; desc?: string }> | null> =>
  utilityData(`market_definition_${idNameFor(sport)}`);

/** The name of one market, or the code itself when it has none. */
export async function marketNameFor(sport: unknown, marketCode: string) {
  const definitions = await marketDefinitionsFor(sport);
  return definitions?.[marketCode]?.name ?? marketCode;
}

/** The markets of a sport's mock (utilities > market_mock_<idName>), or null. Some keep them in data.markets. */
export async function marketMockFor(sport: unknown) {
  const data = await utilityData(`market_mock_${idNameFor(sport)}`);
  if (!data) return null;
  return data.markets && typeof data.markets === 'object' ? data.markets : data;
}

/**
 * For the admin match page, read now (not from memory): the mock as { markets } and the names as { data },
 * the shapes the page has always used. null when utilities has no record.
 */
export async function ourMarketsFor(sport: unknown) {
  const idName = idNameFor(sport);
  const mockName = `market_mock_${idName}`;
  const namesName = `market_definition_${idName}`;
  const rows: any[] = await (UtilityModel as any).find({ name: { $in: [mockName, namesName] } }).lean();
  const mock = rows.find((r) => r.name === mockName)?.data;
  const names = rows.find((r) => r.name === namesName)?.data;
  const markets = mock && typeof mock === 'object' ? (mock.markets && typeof mock.markets === 'object' ? mock.markets : mock) : null;
  return {
    idName,
    mock: markets ? { markets } : null,
    names: names && typeof names === 'object' ? { data: names } : null,
  };
}

/** Forget the names in memory (e.g. after an admin change), so the next read is fresh. */
export const clearMarketCache = () => utilityCache.clear();

// ---------------------------------------------------------------------------------------------------------
// Admin → Sports
// ---------------------------------------------------------------------------------------------------------
// Sport icons of the template's font (Glyphter); '' = no icon, shown under "Others"
export const SPORT_ICONS: { icon: string; label: string }[] = [
  { icon: 'icon-football', label: 'Football' }, { icon: 'icon-basketball', label: 'Basketball' },
  { icon: 'icon-tennis', label: 'Tennis' }, { icon: 'icon-ttennis', label: 'Table tennis' },
  { icon: 'icon-icehockey', label: 'Ice hockey' }, { icon: 'icon-baseball', label: 'Baseball' },
  { icon: 'icon-afootball', label: 'American football' }, { icon: 'icon-volly', label: 'Volleyball' },
  { icon: 'icon-cricket', label: 'Cricket' }, { icon: 'icon-darts', label: 'Darts' },
  { icon: 'icon-handball', label: 'Handball' }, { icon: 'icon-golf', label: 'Golf' },
  { icon: 'icon-cycling', label: 'Cycling' }, { icon: 'icon-horse', label: 'Horse racing' },
];

/** Market names per idName, counted in the database now (not from memory). */
export async function marketNameCounts(idNames: string[]): Promise<Record<string, number>> {
  const rows = await (UtilityModel as any).aggregate([
    { $match: { name: { $in: idNames.map((id) => `market_definition_${id}`) } } },
    { $project: { name: 1, count: { $cond: [{ $eq: [{ $type: '$data' }, 'object'] }, { $size: { $objectToArray: '$data' } }, 0] } } },
  ]);
  const counts: Record<string, number> = Object.fromEntries(idNames.map((id) => [id, 0]));
  for (const row of rows) counts[String(row.name).replace(/^market_definition_/, '')] = row.count;
  return counts;
}

export class SportError extends Error {}
// "Table Tennis", "table-tennis", "TableTennis" and "table_tennis" are the same name
const sameName = (value: unknown) => String(value ?? '').toLowerCase().replace(/[\s_-]+/g, '');

/** Add or change a sport. The first save writes the whole list (otherwise the defaults would disappear). */
export async function saveSport(input: any) {
  const givenName = String(input?.name ?? '').trim().replace(/\s+/g, ' ');
  const icon = String(input?.icon ?? '');
  if (icon && !SPORT_ICONS.some((i) => i.icon === icon)) throw new SportError('Choose an icon from the list, or none');
  const order = Number(input?.order ?? 0);
  if (!Number.isInteger(order) || order < 0 || order > 999) throw new SportError('Order: a whole number from 0 to 999');
  const status = Number(input?.status) === 1 ? 1 : 0;

  // checked against the saved list, or the defaults while nothing is saved (nothing is written until it passes)
  const existing: any[] = await SportModel.find().lean();
  const all: any[] = existing.length ? existing : DEFAULT_SPORTS;
  let current: any = input?._id ? existing.find((s) => String(s._id) === String(input._id)) : undefined;
  if (input?._id && !current) throw new SportError('This sport no longer exists');
  // a sport listed before anything was saved has no _id: the same idName is that sport
  // ("Add a sport" sends isNew, so it can never overwrite one)
  if (!current && !input?._id && !input?.isNew) current = all.find((s) => s.idName === String(input?.idName ?? '').trim());
  if (!current && !input?.isNew) throw new SportError('This sport no longer exists');

  // The name is fixed once saved, like idName: the list, the alerts and users' turned-off sports all compare
  // the exact name the engine sends, so "Football" -> "football" would hide the sport.
  // A default sport counts as saved (it is already in use under that name).
  if (current && givenName && givenName !== current.name) throw new SportError(`The name can't be changed once saved (it stays "${current.name}")`);
  const name = current ? current.name : givenName;
  if (name.length < 2 || name.length > 40) throw new SportError('Name: 2 to 40 characters, exactly as the engine sends it');
  const idName = current ? current.idName : String(input?.idName ?? '').trim(); // fixed once saved
  if (!current && !/^[a-z][a-z0-9_]{1,39}$/.test(idName)) throw new SportError('idName: small letters, digits and "_", e.g. table_tennis');
  const others = all.filter((s) => !current || s.idName !== current.idName);
  if (others.some((s) => s.idName === idName)) throw new SportError(`A sport with the idName "${idName}" already exists`);
  const clash = others.find((s) => sameName(s.name) === sameName(name));
  if (clash) throw new SportError(`"${name}" is the same name as "${clash.name}"`);
  if (status === 1 && current?.status !== 1) {
    const count = (await marketNameCounts([idName]))[idName];
    if (!count) throw new SportError(`It can't be switched on: utilities has no market names for ${idName} (market_definition_${idName}). Run run_add_sport.py first.`);
  }

  // the first change: write every default sport (otherwise the others would disappear), then this one
  if (!existing.length) {
    await SportModel.insertMany(DEFAULT_SPORTS.map(({ _id, ...s }) => s), { ordered: false }).catch((error: any) => {
      if (error?.code !== 11000) throw error; // another save wrote them at the same time
    });
    if (current) current = await SportModel.findOne({ idName: current.idName }).lean();
  }

  const values = { name, icon, order, status };
  const saved = current
    ? await SportModel.findByIdAndUpdate(current._id, { $set: values }, { new: true }).lean()
    : (await SportModel.create({ ...values, idName })).toObject();
  // the new list and fresh market names for everyone
  clearMarketCache();
  await getSports(true);
  return plain(saved);
}
