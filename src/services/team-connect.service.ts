import mongoose, { Connection, Model } from 'mongoose';
import config from '../utils/config';
import { getSportsNow } from './sport.service';

/**
 * Connect Teams (port of the legacy PHP team-sorting tool).
 *
 * Works on the engine's per-sport databases (`oddsplug_s_<sport>`):
 *  - `teams_unsorted`: one document per scraped event per bookmaker.
 *  - `teams_sorted`:   the canonical Oddsplug teams.
 *
 * An admin selects the bookmaker team names that refer to the same real team
 * and either links them to an existing sorted team or creates a new one.
 * Linking writes the sorted team's `id` into `oddsplug_teams_id.<side>` of the
 * unsorted event, updates `unsorted_team`, and merges the bookmaker names
 * (and any category / tournament / logo data) into the sorted team.
 */

// Every sport has its own engine db (`oddsplug_s_<idName>`). Key = idName, value = display name.
// From the sports list (on and off): a sport that is off can still have its teams connected.
export const connectTeamSportName = (idName: string): string | undefined =>
  getSportsNow().sports.find((sport) => sport.idName === idName)?.name;

export type TeamSide = 'home' | 'away';

// Values of `teams_unsorted.unsorted_team` (which side still needs sorting).
const UNSORTED = { both: 'Both', home: 'Home', away: 'Away', none: 'None' } as const;

export class TeamConnectError extends Error {
  constructor(message: string, public statusCode = 400) {
    super(message);
  }
}

export interface TeamSelection {
  matchId: string;
  side: TeamSide;
  isMain: boolean;
}

export interface LinkedTeamResult {
  id: string;
  name: string;
  // `${matchId}-${side}` of every event side now linked to this team
  teamsid: string[];
}

interface SportModels {
  unsorted: Model<any>;
  sorted: Model<any>;
}

// One cached connection per sport database (connections are expensive to open).
const sportModelCache = new Map<string, Promise<SportModels>>();

const getSportModels = (sport: string): Promise<SportModels> => {
  if (!connectTeamSportName(sport)) {
    throw new TeamConnectError(`Unsupported sport: ${sport}`);
  }
  let models = sportModelCache.get(sport);
  if (!models) {
    models = (async () => {
      const uri = `${config.mongoEngineURL}oddsplug_s_${sport}?authSource=admin`;
      const connection: Connection = await mongoose
        // socket timeout must stay above the longest query (counting all dates, up to DAY_COUNTS_MAX_TIME_MS)
        .createConnection(uri, { serverSelectionTimeoutMS: 15000, socketTimeoutMS: 150000 })
        .asPromise();
      const unsorted = connection.model(
        'TeamUnsorted',
        new mongoose.Schema({}, { collection: 'teams_unsorted', strict: false })
      );
      const sorted = connection.model(
        'TeamSorted',
        new mongoose.Schema({}, { collection: 'teams_sorted', strict: false })
      );
      return { unsorted, sorted };
    })();
    // Don't cache a failed connection attempt
    models.catch(() => sportModelCache.delete(sport));
    sportModelCache.set(sport, models);
  }
  return models;
};

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * The existing list plus the new values, as trimmed text without duplicates.
 * Duplicates are found ignoring upper/lower case ("Man City" = "man city"); the first
 * spelling is kept. A missing or `null` list counts as empty.
 */
export const normalizeList = (existing: unknown, additions: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of [...(Array.isArray(existing) ? existing : []), ...additions]) {
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
};

const nonEmpty = (values: any[]) =>
  [...new Set(values.filter((v) => v !== null && v !== undefined && v !== '' && v !== 0 && v !== '0').map(String))];

export type MatchView = 'needs' | 'all' | 'unsorted' | 'partial';

// DB-side filters for each view, based on `unsorted_team` (which side still needs sorting).
const VIEW_FILTERS: Record<MatchView, Record<string, unknown>> = {
  all: {},
  needs: { unsorted_team: { $in: [UNSORTED.both, UNSORTED.home, UNSORTED.away] } },
  unsorted: { unsorted_team: UNSORTED.both },
  partial: { unsorted_team: { $in: [UNSORTED.home, UNSORTED.away] } },
};
const parseView = (view: unknown): MatchView =>
  typeof view === 'string' && Object.prototype.hasOwnProperty.call(VIEW_FILTERS, view) ? (view as MatchView) : 'needs';

// 'Both' = nothing sorted yet, 'Home'/'Away' = one side sorted, anything else = fully sorted
const classify = (unsortedTeam: unknown): 'untouched' | 'partial' | 'done' =>
  unsortedTeam === UNSORTED.both
    ? 'untouched'
    : unsortedTeam === UNSORTED.home || unsortedTeam === UNSORTED.away
      ? 'partial'
      : 'done';

const MATCH_PAGE_SIZE = 150; // events per page (pages always end on a whole fixture)
export type ViewCounts = Record<MatchView, number>;
const emptyCounts = (): ViewCounts => ({ all: 0, needs: 0, unsorted: 0, partial: 0 });
const addCounts = (counts: ViewCounts, unsortedTeam: unknown, n: number) => {
  const kind = classify(unsortedTeam);
  counts.all += n;
  if (kind !== 'done') counts.needs += n;
  if (kind === 'untouched') counts.unsorted += n;
  if (kind === 'partial') counts.partial += n;
};

// Per-day counts of a whole sport db: one scan, cached, then months and days are derived from it.
const DAY_COUNTS_TTL_MS = 10 * 60 * 1000;
const dayCountsCache = new Map<string, { at: number; days: Map<string, ViewCounts> }>();

const DAY_COUNTS_MAX_TIME_MS = 120000;

const loadDayCounts = async (sport: string): Promise<Map<string, ViewCounts>> => {
  const { unsorted } = await getSportModels(sport);
  let rows: any[];
  try {
    rows = await unsorted
      .aggregate([{ $group: { _id: { date: '$date', u: '$unsorted_team' }, n: { $sum: 1 } } }])
      .allowDiskUse(true)
      .option({ maxTimeMS: DAY_COUNTS_MAX_TIME_MS });
  } catch (err: any) {
    if (err?.codeName === 'MaxTimeMSExpired' || err?.code === 50) {
      throw new TeamConnectError(
        'Counting the events of all dates took too long. Check that the index { date: 1, unsorted_team: 1, time: 1 } exists on teams_unsorted.',
        504
      );
    }
    throw err;
  }
  const days = new Map<string, ViewCounts>();
  for (const row of rows) {
    const date = String(row._id.date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const counts = days.get(date) ?? emptyCounts();
    addCounts(counts, row._id.u, row.n);
    days.set(date, counts);
  }
  dayCountsCache.set(sport, { at: Date.now(), days });
  return days;
};

// Page loads that ask at the same moment share one scan instead of each starting their own
const dayCountsInflight = new Map<string, Promise<Map<string, ViewCounts>>>();
const getDayCounts = (sport: string): Promise<Map<string, ViewCounts>> => {
  const cached = dayCountsCache.get(sport);
  if (cached && Date.now() - cached.at < DAY_COUNTS_TTL_MS) return Promise.resolve(cached.days);
  let pending = dayCountsInflight.get(sport);
  if (!pending) {
    pending = loadDayCounts(sport).finally(() => dayCountsInflight.delete(sport));
    dayCountsInflight.set(sport, pending);
  }
  return pending;
};

export interface MonthSummary {
  month: string; // YYYY-MM
  counts: ViewCounts;
}
export interface DaySummary {
  date: string; // YYYY-MM-DD
  counts: ViewCounts;
}

/** Every month that has events (newest first) with event counts per view. */
export const fetchMonths = async (sport: string): Promise<MonthSummary[]> => {
  const months = new Map<string, ViewCounts>();
  for (const [date, counts] of await getDayCounts(sport)) {
    const month = date.slice(0, 7);
    const total = months.get(month) ?? emptyCounts();
    (Object.keys(total) as MatchView[]).forEach((view) => (total[view] += counts[view]));
    months.set(month, total);
  }
  return [...months.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([month, counts]) => ({ month, counts }));
};

/** The days of a month (oldest first) with event counts per view. */
export const fetchDays = async (sport: string, month: string): Promise<DaySummary[]> => {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new TeamConnectError('A valid month (YYYY-MM) is required.');
  const days: DaySummary[] = [];
  for (const [date, counts] of await getDayCounts(sport)) {
    if (date.startsWith(month)) days.push({ date, counts });
  }
  return days.sort((a, b) => (a.date < b.date ? -1 : 1));
};

export interface DayInfo {
  stats: { untouched: number; partial: number; done: number };
  counts: ViewCounts; // totals of the day, same numbers as in the days list
  hours: { hour: string; counts: ViewCounts }[]; // hour = '00'..'23'
}

/** Stats and hours (with event counts per view) for one date. No events are loaded. */
export const fetchDay = async (sport: string, date: string): Promise<DayInfo> => {
  const { unsorted } = await getSportModels(sport);
  const rows = await unsorted.aggregate([
    { $match: { date } },
    { $group: { _id: { time: '$time', u: '$unsorted_team' }, n: { $sum: 1 } } },
  ]);
  const stats = { untouched: 0, partial: 0, done: 0 };
  const total = emptyCounts();
  const hours = new Map<string, ViewCounts>();
  for (const row of rows) {
    stats[classify(row._id.u)] += row.n;
    addCounts(total, row._id.u, row.n);
    const hour = String(row._id.time ?? '').slice(0, 2);
    if (!/^\d{2}$/.test(hour)) continue;
    const counts = hours.get(hour) ?? emptyCounts();
    addCounts(counts, row._id.u, row.n);
    hours.set(hour, counts);
  }
  // Keep the cached month/day counts right for the days being worked on, so writes
  // don't force a rescan of the whole collection.
  const cached = dayCountsCache.get(sport);
  if (cached) {
    if (total.all > 0) cached.days.set(date, total);
    else cached.days.delete(date);
  }
  return {
    stats,
    counts: total,
    hours: [...hours.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([hour, counts]) => ({ hour, counts })),
  };
};

export interface MatchRow {
  id: string;
  bookmaker: string;
  home: string;
  away: string;
  date: string;
  time: string;
  homeKey: string; // home_team_bchar
  awayKey: string; // away_team_bchar
  homeTeam: { id: string; name: string } | null;
  awayTeam: { id: string; name: string } | null;
}

export interface MatchCursor {
  time: string;
  home: string;
  away: string;
}

/**
 * Group events that are the same fixture across bookmakers
 * (same date, exact time and home/away first word).
 */
export const groupMatches = (rows: (MatchRow & { groupKey: string })[]) => {
  const groups = new Map<string, MatchRow[]>();
  for (const { groupKey, ...row } of rows) {
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey)!.push(row);
  }
  return [...groups.values()];
};

/**
 * One page of fixtures for a date + hour. Events are ordered by exact time, then by fixture
 * (home/away first word), and a page always ends on a whole fixture, so the next
 * page continues strictly after `nextCursor`.
 */
export const fetchMatches = async (
  sport: string,
  date: string,
  hour: string,
  view: unknown,
  cursor?: MatchCursor | null
) => {
  if (!/^([01]\d|2[0-3])$/.test(hour)) throw new TeamConnectError('A valid hour (00-23) is required.');
  const { unsorted, sorted } = await getSportModels(sport);
  // times are stored as "HH:MM:SS", so a string range selects the hour
  const nextHour = String(Number(hour) + 1).padStart(2, '0');
  const base = {
    date,
    time: { $gte: `${hour}:00`, $lt: `${nextHour}:00` },
    ...VIEW_FILTERS[parseView(view)],
  };
  const filter: Record<string, unknown> = cursor
    ? {
        ...base,
        $or: [
          { time: { $gt: cursor.time } },
          { time: cursor.time, home_team_bchar: { $gt: cursor.home } },
          { time: cursor.time, home_team_bchar: cursor.home, away_team_bchar: { $gt: cursor.away } },
        ],
      }
    : base;
  const order = { time: 1, home_team_bchar: 1, away_team_bchar: 1, _id: 1 } as const;
  const sameFixture = (a: any, b: any) =>
    a.time === b.time && a.home_team_bchar === b.home_team_bchar && a.away_team_bchar === b.away_team_bchar;

  let docs = await unsorted.find(filter).sort(order).limit(MATCH_PAGE_SIZE + 1).allowDiskUse(true).lean<any[]>();
  let hasMore = docs.length > MATCH_PAGE_SIZE;
  if (hasMore) {
    const next = docs.pop();
    const last = docs[docs.length - 1];
    if (sameFixture(next, last)) {
      // The last fixture continues on the next page: drop its partial rows...
      const trimmed = docs.filter((d) => !sameFixture(d, last));
      if (trimmed.length) docs = trimmed;
      else {
        // ...unless the page is one single fixture, then load that fixture whole.
        docs = await unsorted
          .find({ ...base, time: last.time, home_team_bchar: last.home_team_bchar, away_team_bchar: last.away_team_bchar })
          .sort(order)
          .lean<any[]>();
      }
    }
  }
  const lastDoc = docs[docs.length - 1];
  const nextCursor: MatchCursor | null =
    hasMore && lastDoc ? { time: lastDoc.time, home: lastDoc.home_team_bchar, away: lastDoc.away_team_bchar } : null;

  const linkedIds = nonEmpty(docs.flatMap((d) => [d.oddsplug_teams_id?.home, d.oddsplug_teams_id?.away]));
  const sortedTeams = await sorted.find({ id: { $in: linkedIds } }, { id: 1, name: 1 }).lean<any[]>();
  const teamById = new Map(sortedTeams.map((t) => [String(t.id), { id: String(t.id), name: String(t.name).trim() }]));

  const rows = docs.map((d) => ({
    id: String(d._id),
    bookmaker: d.bookmaker,
    home: d.home,
    away: d.away,
    date: d.date,
    time: d.time,
    homeKey: d.home_team_bchar ?? '',
    awayKey: d.away_team_bchar ?? '',
    homeTeam: teamById.get(String(d.oddsplug_teams_id?.home)) ?? null,
    awayTeam: teamById.get(String(d.oddsplug_teams_id?.away)) ?? null,
    groupKey: `${d.date}-${d.time}-${d.home_team_bchar}-${d.away_team_bchar}`,
  }));
  return { groups: groupMatches(rows), nextCursor };
};

/** Search sorted teams by name or alias. */
export const searchTeams = async (sport: string, query: string) => {
  const { sorted } = await getSportModels(sport);
  const q = query.trim();
  if (!q) return [];
  const re = new RegExp(escapeRegex(q), 'i');
  const teams = await sorted
    .find({ $or: [{ name: re }, { alias: re }] }, { id: 1, name: 1, categories: 1, alias: 1 })
    .limit(10)
    .lean<any[]>();
  return teams.map((t) => ({
    id: String(t.id),
    name: String(t.name).trim(),
    country: Array.isArray(t.categories) ? t.categories[0] ?? '' : '',
    // `alias` can be null on older teams
    alias: Array.isArray(t.alias) ? t.alias.map((a: unknown) => String(a).trim()).filter(Boolean) : [],
  }));
};

const nextTeamId = async (sorted: Model<any>) => {
  const [max] = await sorted.aggregate([
    { $project: { n: { $convert: { input: '$id', to: 'long', onError: 0, onNull: 0 } } } },
    { $sort: { n: -1 } },
    { $limit: 1 },
  ]);
  return String(Number(max?.n ?? 0) + 1);
};

interface Recorder {
  username: string;
  ip: string;
  device: string;
}

// Team names are unique, ignoring case and surrounding spaces (older names can have trailing spaces)
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const assertNameAvailable = async (sorted: Model<any>, name: string) => {
  const existing = await sorted
    .findOne({ name: new RegExp(`^\\s*${escapeRegex(name.trim())}\\s*$`, 'i') }, { id: 1, name: 1 })
    .lean<any>();
  if (existing) {
    throw new TeamConnectError(
      `A team named "${String(existing.name).trim()}" (#${existing.id}) already exists. Search for it and link to it instead of creating a new one.`,
      409
    );
  }
};

const insertTeam = async (sport: string, sorted: Model<any>, name: string, recorder: Recorder) => {
  const id = await nextTeamId(sorted);
  await sorted.collection.insertOne({
    id,
    odds_plug_id: null,
    name,
    icons: [],
    alias: [],
    categories: [],
    tournaments: [],
    sports: connectTeamSportName(sport),
    recorded_at: String(Math.floor(Date.now() / 1000)),
    recorded_by: recorder.username,
    recorded_ip: recorder.ip,
    recorded_device: recorder.device,
    status: null,
  });
  return { id, name };
};

const SIDES: TeamSide[] = ['home', 'away'];
const selfLabel = (side: TeamSide) => (side === 'home' ? UNSORTED.home : UNSORTED.away);
const otherLabel = (side: TeamSide) => (side === 'home' ? UNSORTED.away : UNSORTED.home);
// `unsorted_team` values for which this side of an event is still unsorted
const unsortedStates = (side: TeamSide) => [UNSORTED.both, selfLabel(side)];
const sideIsUnsorted = (doc: any, side: TeamSide) => unsortedStates(side).includes(doc.unsorted_team);

// Update pipeline that links one side of an event and moves `unsorted_team` along
const linkSidePipeline = (side: TeamSide, teamId: string) => [
  {
    $set: {
      [`oddsplug_teams_id.${side}`]: teamId,
      unsorted_team: {
        $switch: {
          branches: [
            { case: { $eq: ['$unsorted_team', UNSORTED.both] }, then: otherLabel(side) },
            { case: { $eq: ['$unsorted_team', selfLabel(side)] }, then: UNSORTED.none },
          ],
          default: '$unsorted_team',
        },
      },
    },
  },
];

// Merge into a team's lists. Existing teams may have `null` (or no) list in a field,
// which `$addToSet` rejects, so treat anything that is not an array as empty and keep the order.
const mergeIntoTeam = async (
  sorted: Model<any>,
  teamId: string,
  lists: { alias: string[]; categories: string[]; tournaments: string[]; icons: string[] }
) => {
  const team = await sorted.findOne({ id: teamId }, { alias: 1, categories: 1, tournaments: 1, icons: 1 }).lean<any>();
  if (!team) return;
  await sorted.updateOne(
    { id: teamId },
    {
      $set: {
        alias: normalizeList(team.alias, nonEmpty(lists.alias)),
        categories: normalizeList(team.categories, nonEmpty(lists.categories)),
        tournaments: normalizeList(team.tournaments, nonEmpty(lists.tournaments)),
        icons: normalizeList(team.icons, nonEmpty(lists.icons)),
      },
    }
  );
};

/**
 * Link the selected event sides to a sorted team. A team is the same team on either side,
 * so every other event (any date) where one of the selected names is still unsorted,
 * home or away, is linked too. Sides already linked to another team are never taken over
 * (only the sides you selected yourself are relinked).
 */
const linkTeam = async (
  models: SportModels,
  team: { id: string; name: string },
  selections: TeamSelection[]
): Promise<LinkedTeamResult> => {
  const { unsorted, sorted } = models;
  const selectedIds = selections.map((s) => new mongoose.Types.ObjectId(s.matchId));
  const selectedDocs = await unsorted.find({ _id: { $in: selectedIds } }).lean<any[]>();
  if (selectedDocs.length !== selections.length) {
    throw new TeamConnectError('Some selected events no longer exist. Reload the page and try again.');
  }
  const sideOf = new Map(selections.map((s) => [s.matchId, s.side]));
  const names = new Set<string>(selectedDocs.map((doc) => doc[sideOf.get(String(doc._id))!]));

  const similarDocs = await unsorted
    .find({ $or: SIDES.map((side) => ({ [side]: { $in: [...names] }, unsorted_team: { $in: unsortedStates(side) } })) })
    .lean<any[]>();

  const targets = new Map<string, { doc: any; side: TeamSide }>();
  for (const doc of selectedDocs) {
    const side = sideOf.get(String(doc._id))!;
    targets.set(`${doc._id}-${side}`, { doc, side });
  }
  for (const doc of similarDocs) {
    for (const side of SIDES) {
      if (names.has(doc[side]) && sideIsUnsorted(doc, side)) targets.set(`${doc._id}-${side}`, { doc, side });
    }
  }

  const alias: string[] = [];
  const categories: string[] = [];
  const tournaments: string[] = [];
  const icons: string[] = [];
  const ops: any[] = [];
  for (const { doc, side } of targets.values()) {
    alias.push(String(doc[side]).trim());
    categories.push(doc.country);
    tournaments.push(doc.competition ?? doc.tournament);
    icons.push(doc[`${side}_logo`]);
    ops.push({ updateOne: { filter: { _id: doc._id }, update: linkSidePipeline(side, team.id) } });
  }

  await mergeIntoTeam(sorted, team.id, { alias, categories, tournaments, icons });
  if (ops.length) await unsorted.bulkWrite(ops, { ordered: false });

  return { id: team.id, name: team.name, teamsid: [...targets.keys()] };
};

/**
 * Port of `ajax.php?team-batch`.
 * - With `teamId`: link every selection to that existing sorted team (one side only).
 * - Without: per side, create a sorted team named after the selection marked
 *   `isMain`, then link that side's selections to it.
 */
export const connectTeams = async (
  sport: string,
  input: { teamId?: string | null; selections: TeamSelection[] },
  recorder: Recorder
): Promise<LinkedTeamResult[]> => {
  const models = await getSportModels(sport);
  const selections = (input.selections ?? []).filter(
    (s) => s && mongoose.isValidObjectId(s.matchId) && (s.side === 'home' || s.side === 'away')
  );
  if (selections.length === 0) throw new TeamConnectError('Select at least one team.');

  const bySide = {
    home: selections.filter((s) => s.side === 'home'),
    away: selections.filter((s) => s.side === 'away'),
  };

  if (input.teamId) {
    if (bySide.home.length && bySide.away.length) {
      throw new TeamConnectError('When linking to a searched team, select only home teams or only away teams.');
    }
    const team = await models.sorted.findOne({ id: String(input.teamId) }, { id: 1, name: 1 }).lean<any>();
    if (!team) throw new TeamConnectError('The searched team was not found.', 404);
    return [await linkTeam(models, { id: String(team.id), name: String(team.name).trim() }, selections)];
  }

  // First work out and check every new team name, so nothing is created if one of them is taken
  const planned: { side: TeamSide; picked: TeamSelection[]; name: string }[] = [];
  for (const side of ['home', 'away'] as TeamSide[]) {
    const picked = bySide[side];
    if (!picked.length) continue;
    const mains = picked.filter((s) => s.isMain);
    if (mains.length !== 1) {
      throw new TeamConnectError(`Mark exactly one ${side} team as the main name, or search for an existing team.`);
    }
    const mainDoc = await models.unsorted
      .findById(mains[0].matchId, { home: 1, away: 1 })
      .lean<any>();
    if (!mainDoc) throw new TeamConnectError('The main team event no longer exists. Reload the page.');
    const name = String(mainDoc[side]).trim();
    if (!name) throw new TeamConnectError(`The main ${side} team has no name.`);
    planned.push({ side, picked, name });
  }
  if (planned.length === 2 && sameName(planned[0].name, planned[1].name)) {
    throw new TeamConnectError(`The home and away main names are both "${planned[0].name}". Pick different teams.`);
  }
  for (const { name } of planned) await assertNameAvailable(models.sorted, name);

  const results: LinkedTeamResult[] = [];
  for (const { picked, name } of planned) {
    const team = await insertTeam(sport, models.sorted, name, recorder);
    results.push(await linkTeam(models, team, picked));
  }
  return results;
};

// ---------------------------------------------------------------------------
// Find similar names (all dates, unsorted sides only) and link them by name
// ---------------------------------------------------------------------------
export type SimilarMode = 'exact' | 'similar' | 'contains' | 'key';
const SIMILAR_MODES: SimilarMode[] = ['exact', 'similar', 'contains', 'key'];
const SIMILAR_MAX_TIME_MS = 20000;
const SIMILAR_MAX_NAMES = 100;
const MAX_NAMES_PER_LINK = 100;

export interface SimilarName {
  name: string;
  home: number; // unsorted events where this is the home team
  away: number;
  events: number;
  bookmakers: number;
  firstDate: string;
  lastDate: string;
}

// Condition on one side of an event for each search mode
const nameCondition = (side: TeamSide, query: string, mode: SimilarMode): Record<string, unknown> => {
  const q = query.trim();
  // the name exactly as written (names in the data can carry a trailing space), uses the index
  if (mode === 'exact') return { [side]: { $in: [...new Set([query, q, `${q} `])] } };
  // the team key (`home_team_bchar` / `away_team_bchar`)
  if (mode === 'key') return { [`${side}_team_bchar`]: { $in: [...new Set([query, q])] } };
  if (mode === 'contains') return { [side]: new RegExp(escapeRegex(q), 'i') };
  // similar: every word starts a word of the name, using its first 3 letters,
  // so "Man City" and "Manchester City" find each other
  const words = q.split(/\s+/);
  const long = words.filter((w) => w.length > 2);
  const parts = (long.length ? long : words).map((w) => `(?=.*\\b${escapeRegex(w.slice(0, 3))})`);
  return { [side]: new RegExp(`^${parts.join('')}`, 'i') };
};

/** Distinct team names (grouped) in the unsorted events of every date that match the search. */
export const findSimilarNames = async (sport: string, query: string, mode: string) => {
  const q = String(query ?? '');
  if (q.trim().length < 2 || q.length > 80) throw new TeamConnectError('Type at least 2 characters (80 at most).');
  const searchMode = SIMILAR_MODES.includes(mode as SimilarMode) ? (mode as SimilarMode) : 'exact';
  const { unsorted } = await getSportModels(sport);

  let perSide: any[][];
  try {
    perSide = await Promise.all(
      SIDES.map((side) =>
        unsorted
          .aggregate([
            { $match: { ...nameCondition(side, q, searchMode), unsorted_team: { $in: unsortedStates(side) } } },
            {
              $group: {
                _id: `$${side}`,
                events: { $sum: 1 },
                bookmakers: { $addToSet: '$bookmaker' },
                firstDate: { $min: '$date' },
                lastDate: { $max: '$date' },
              },
            },
            { $sort: { events: -1 } },
            { $limit: SIMILAR_MAX_NAMES },
          ])
          .allowDiskUse(true)
          .option({ maxTimeMS: SIMILAR_MAX_TIME_MS })
      )
    );
  } catch (err: any) {
    if (err?.codeName === 'MaxTimeMSExpired' || err?.code === 50) {
      throw new TeamConnectError('The search took too long. Use "Exact" or a more specific name.', 408);
    }
    throw err;
  }

  const merged = new Map<string, SimilarName & { books: Set<string> }>();
  SIDES.forEach((side, i) => {
    for (const row of perSide[i]) {
      if (typeof row._id !== 'string') continue;
      const entry = merged.get(row._id) ?? {
        name: row._id, home: 0, away: 0, events: 0, bookmakers: 0,
        firstDate: row.firstDate, lastDate: row.lastDate, books: new Set<string>(),
      };
      entry[side] += row.events;
      entry.events += row.events;
      (row.bookmakers as string[]).forEach((b) => entry.books.add(b));
      if (row.firstDate < entry.firstDate) entry.firstDate = row.firstDate;
      if (row.lastDate > entry.lastDate) entry.lastDate = row.lastDate;
      merged.set(row._id, entry);
    }
  });
  const names: SimilarName[] = [...merged.values()]
    .map(({ books, ...entry }) => ({ ...entry, bookmakers: books.size }))
    .sort((a, b) => b.events - a.events)
    .slice(0, SIMILAR_MAX_NAMES);
  return { names, truncated: perSide.some((rows) => rows.length >= SIMILAR_MAX_NAMES) };
};

/** A few recent unsorted events of one exact name, as evidence (loaded when a row is opened). */
export const similarNameEvents = async (sport: string, name: string) => {
  const raw = String(name ?? '');
  if (!raw.trim() || raw.length > 120) throw new TeamConnectError('A team name is required.');
  const { unsorted } = await getSportModels(sport);
  const docs = await unsorted
    .find({ $or: SIDES.map((side) => ({ [side]: raw, unsorted_team: { $in: unsortedStates(side) } })) })
    .sort({ date: -1, time: -1 })
    .limit(10)
    .lean<any[]>();
  return docs.map((d) => ({
    id: String(d._id),
    date: d.date,
    time: d.time,
    bookmaker: d.bookmaker,
    home: d.home,
    away: d.away,
    side: d.home === raw ? 'home' : 'away',
  }));
};

// Link every unsorted occurrence of these exact names (home or away, any date) to a team
const linkNames = async (models: SportModels, team: { id: string; name: string }, names: string[]) => {
  let modified = 0;
  for (const side of SIDES) {
    const result = await models.unsorted.updateMany(
      { [side]: { $in: names }, unsorted_team: { $in: unsortedStates(side) } },
      linkSidePipeline(side, team.id)
    );
    modified += result.modifiedCount;
  }
  await mergeIntoTeam(models.sorted, team.id, {
    alias: names.map((n) => n.trim()),
    categories: [],
    tournaments: [],
    icons: [],
  });
  return modified;
};

/**
 * Link names found by "find similar" to a team.
 * - With `teamId`: link to that existing sorted team.
 * - Without: create a new team named after `mainName` (one of the names) first.
 */
export const connectNames = async (
  sport: string,
  input: { teamId?: string | null; names: string[]; mainName?: string | null },
  recorder: Recorder
) => {
  const models = await getSportModels(sport);
  const names = [...new Set((input.names ?? []).filter((n) => typeof n === 'string' && n.trim()))];
  if (!names.length) throw new TeamConnectError('Tick at least one name.');
  if (names.length > MAX_NAMES_PER_LINK) {
    throw new TeamConnectError(`You can link at most ${MAX_NAMES_PER_LINK} names at a time.`);
  }

  let team: { id: string; name: string };
  if (input.teamId) {
    const found = await models.sorted.findOne({ id: String(input.teamId) }, { id: 1, name: 1 }).lean<any>();
    if (!found) throw new TeamConnectError('The searched team was not found.', 404);
    team = { id: String(found.id), name: String(found.name).trim() };
  } else {
    const main = names.find((n) => n === input.mainName);
    if (!main) throw new TeamConnectError('Star one of the ticked names as the main name, or pick an existing team.');
    await assertNameAvailable(models.sorted, main.trim());
    team = await insertTeam(sport, models.sorted, main.trim(), recorder);
  }
  const modified = await linkNames(models, team, names);
  return { id: team.id, name: team.name, modified };
};

/**
 * Remove a sorted team. The team is first copied to `teams_sorted_deleted` (so it can be
 * restored by hand), then every event linked to it goes back to "unsorted" on that side.
 */
export const removeTeam = async (sport: string, teamId: string, recorder: Recorder) => {
  const { sorted, unsorted } = await getSportModels(sport);
  const id = String(teamId ?? '').trim();
  if (!id || id.length > 50) throw new TeamConnectError('A valid team id is required.');
  const team = await sorted.collection.findOne({ id });
  if (!team) throw new TeamConnectError('Team not found.', 404);

  await sorted.db.collection('teams_sorted_deleted').insertOne({
    team,
    deleted_at: String(Math.floor(Date.now() / 1000)),
    deleted_by: recorder.username,
    deleted_ip: recorder.ip,
    deleted_device: recorder.device,
  });

  let unlinkedEvents = 0;
  for (const side of ['home', 'away'] as TeamSide[]) {
    const self = side === 'home' ? UNSORTED.home : UNSORTED.away;
    const other = side === 'home' ? UNSORTED.away : UNSORTED.home;
    const result = await unsorted.updateMany({ [`oddsplug_teams_id.${side}`]: id }, [
      {
        $set: {
          // back to the placeholder the engine writes for unsorted sides (the bchar)
          [`oddsplug_teams_id.${side}`]: `$${side}_team_bchar`,
          unsorted_team: {
            $switch: {
              branches: [
                // the other side is unsorted too -> both unsorted
                { case: { $eq: ['$unsorted_team', other] }, then: UNSORTED.both },
                // both sides were sorted -> only this side is unsorted now
                {
                  case: { $not: [{ $in: ['$unsorted_team', [UNSORTED.both, UNSORTED.home, UNSORTED.away]] }] },
                  then: self,
                },
              ],
              default: '$unsorted_team',
            },
          },
        },
      },
    ]);
    unlinkedEvents += result.modifiedCount;
  }
  await sorted.collection.deleteOne({ id });
  return { id, name: String(team.name).trim(), unlinkedEvents };
};

const MAX_EVENTS_PER_REMOVAL = 1000;

/**
 * Remove events from `teams_unsorted` (an event holds both its home and away team).
 * Copies are kept in `teams_unsorted_deleted` so they can be restored by hand.
 */
export const removeEvents = async (sport: string, matchIds: string[], recorder: Recorder) => {
  const { unsorted } = await getSportModels(sport);
  const ids = [...new Set((matchIds ?? []).filter((id) => mongoose.isValidObjectId(id)).map(String))];
  if (ids.length === 0) throw new TeamConnectError('Select at least one team.');
  if (ids.length > MAX_EVENTS_PER_REMOVAL) {
    throw new TeamConnectError(`You can remove at most ${MAX_EVENTS_PER_REMOVAL} events at a time.`);
  }
  const objectIds = ids.map((id) => new mongoose.Types.ObjectId(id));
  const docs = await unsorted.collection.find({ _id: { $in: objectIds } }).toArray();
  if (docs.length === 0) return { removed: 0 };

  const deletedAt = String(Math.floor(Date.now() / 1000));
  await unsorted.db.collection('teams_unsorted_deleted').insertMany(
    docs.map((event) => ({
      event,
      deleted_at: deletedAt,
      deleted_by: recorder.username,
      deleted_ip: recorder.ip,
      deleted_device: recorder.device,
    }))
  );
  const result = await unsorted.collection.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
  return { removed: result.deletedCount };
};
