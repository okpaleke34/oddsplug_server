/**
 * Middles: checks of one middle, exclusion rules, sorting, visitors, alternatives, and (with a local test
 * database) the whole post-middles batch.
 *
 * The database part runs only when MIDDLE_TEST_MONGO_URI points to localhost / 127.0.0.1, for example
 *   docker run -d --name odp-test-mongo -p 127.0.0.1:27027:27017 mongo:7.0
 *   MIDDLE_TEST_MONGO_URI=mongodb://127.0.0.1:27027/odp_middles_test npx jest ...
 * It never uses MONGO_URI (that is the live database).
 */
import mongoose from 'mongoose';
import MiddleModel from '../../infrastructure/mongodb/models/middle.model';
import {
  anonymizeMiddles, applyMiddleAlternatives, expireStaleMiddles, filterMiddleList, formatMiddlesForWebView,
  middleError, middleMatchesRule, saveMiddleBatch, sortMiddles, applyExclusionRulesToMiddles,
} from '../../services/middle.service';

const BATCH = { matchId: 'Lakers_Celtics_1800000000', sport: 'Basketball', gameType: 'prematch' };

const middle = (over: Partial<any> = {}): any => ({
  middleId: 'mid-1',
  hash: 'h1',
  middleType: 'positive',
  matchId: BATCH.matchId,
  sport: BATCH.sport,
  gameType: BATCH.gameType,
  scanId: 'SCAN1',
  tournament: 'USA > NBA',
  startAt: 1800000000,
  firstScannedAt: 1799990000,
  lastScannedAt: 1799990000,
  variable: 'total',
  overLine: 210.5,
  underLine: 212.5,
  values: [211, 212],
  bookmakers: [
    { bookmaker: 'MSport', home: 'Lakers', away: 'Celtics', marketCode: 'total_210.5', market: 'over', line: 210.5, odd: 2.1, odds: { over: 2.1, under: 1.7 }, link: 'https://a' },
    { bookmaker: 'Bet9ja', home: 'Lakers', away: 'Celtics', marketCode: 'total_212.5', market: 'under', line: 212.5, odd: 2.05, odds: { over: 1.75, under: 2.05 }, link: 'https://b' },
  ],
  stakesPercent: [49.4, 50.6],
  profitMissPercent: 3.7,
  profitMiddlePercent: 107.5,
  middleProbabilityPercent: 6.1,
  expectedValuePercent: 9.8,
  scenarios: [{ value: 210, profitPercent: 3.7 }, { value: 211, profitPercent: 107.5 }],
  ...over,
});

describe('middleError', () => {
  it('accepts a positive and a negative middle', () => {
    expect(middleError(middle(), BATCH)).toBeNull();
    expect(middleError(middle({ middleType: 'negative', profitMissPercent: -2.4 }), BATCH)).toBeNull();
  });
  it('accepts unknown chance and expected value (null)', () => {
    expect(middleError(middle({ middleProbabilityPercent: null, expectedValuePercent: null }), BATCH)).toBeNull();
  });
  it('rejects polish and any other middleType with a clear reason', () => {
    expect(middleError(middle({ middleType: 'polish' }), BATCH)).toBe('middleType must be "positive" or "negative", got "polish"');
    expect(middleError(middle({ middleType: undefined }), BATCH)).toContain('got null');
  });
  it('rejects a middle of another match, lines the wrong way round, and a third bet', () => {
    expect(middleError(middle({ matchId: 'other' }), BATCH)).toContain("batch's matchId");
    expect(middleError(middle({ overLine: 213, underLine: 212.5 }), BATCH)).toContain('must be lower');
    const m = middle();
    expect(middleError({ ...m, bookmakers: [...m.bookmakers, m.bookmakers[0]] }, BATCH)).toContain('exactly two');
  });
});

describe('exclusion rules on middles', () => {
  const any = { scanId: 'any', marketCode: 'any', bookmaker: 'any', sport: 'any', matchId: 'any', gameType: 'any', arbId: 'any' };
  it('reads arbId as the middleId and marketCode as either bet', () => {
    expect(middleMatchesRule(middle(), { ...any, arbId: 'mid-1' })).toBe(true);
    expect(middleMatchesRule(middle(), { ...any, arbId: 'mid-2' })).toBe(false);
    expect(middleMatchesRule(middle(), { ...any, marketCode: 'total_212.5' })).toBe(true);
    expect(middleMatchesRule(middle(), { ...any, bookmaker: 'Bet9ja', sport: 'Basketball' })).toBe(true);
    expect(middleMatchesRule(middle(), { ...any, sport: 'Football' })).toBe(false);
  });
  it('splits a list', () => {
    const { valid, rejected } = filterMiddleList([middle(), middle({ middleId: 'mid-2' })], [{ ...any, arbId: 'mid-2' }]);
    expect(valid.map((m) => m.middleId)).toEqual(['mid-1']);
    expect(rejected.map((m) => m.middleId)).toEqual(['mid-2']);
  });
});

describe('for the website', () => {
  it('sorts by expected value, best first, unknown last', () => {
    const list = [
      middle({ middleId: 'a', expectedValuePercent: null }),
      middle({ middleId: 'b', expectedValuePercent: -1 }),
      middle({ middleId: 'c', expectedValuePercent: 4 }),
    ];
    expect(sortMiddles(list).map((m) => m.middleId)).toEqual(['c', 'b', 'a']);
  });
  it('gives each bet its own market name and keeps null estimates', () => {
    const [m] = formatMiddlesForWebView([middle({ expectedValuePercent: null })], {
      'total_210.5': { name: 'Total 210.5' }, 'total_212.5': { name: 'Total 212.5' },
    });
    expect(m.bookmakers.map((b: any) => b.marketName)).toEqual(['Total 210.5', 'Total 212.5']);
    expect(m.expectedValuePercent).toBeNull();
    expect(m.marketCode).toBeUndefined();
    expect(m.startAtTimestamp).toBe(1800000000);
  });
  it('hides odds, teams and links from visitors', () => {
    const [m] = anonymizeMiddles(formatMiddlesForWebView([middle()], {}));
    expect(m.bookmakers[0].odd).toBe('xx');
    expect(m.bookmakers[0].link).toBe('#');
    expect(m.tournament).toBe('xxxxx > xxxxx');
  });
  it('keeps two middles with other lines apart when a bookmaker is swapped for its group site', () => {
    const a = middle({ middleId: 'a' });
    const b = middle({ middleId: 'b', underLine: 213.5 });
    const out = applyMiddleAlternatives([a, b], { MSport: 'MSport' });
    expect(out.map((m) => m.middleId)).toEqual(['a', 'b']);
    expect(out[0].marketCode).toBeUndefined();
  });
});

// ---- The whole batch, on a local test database only
const uri = process.env.MIDDLE_TEST_MONGO_URI ?? '';
const local = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri);
const dbDescribe = local ? describe : describe.skip;

dbDescribe('saveMiddleBatch (local test database)', () => {
  const events: { event: string; payload: any }[] = [];
  const io = { emit: (event: string, payload: unknown) => { events.push({ event, payload }); return true; } };
  const batch = (middles: any[], compared = ['MSport', 'Bet9ja'], scanId = 'SCAN1') =>
    ({ ...BATCH, scanId, comparedBookmakers: compared, middles });

  beforeAll(async () => {
    await mongoose.connect(uri);
    await MiddleModel.deleteMany({});
  });
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(() => { events.length = 0; });

  it('creates, rejects a polish middle in the same request, and sends middle events only', async () => {
    const r = await saveMiddleBatch(batch([middle(), middle({ middleId: 'p', middleType: 'polish' })]), io, [], true);
    expect(r).toMatchObject({ created: 1, rejected: 1, expired: 0 });
    expect(r.errors[0]).toEqual({ middleId: 'p', error: 'middleType must be "positive" or "negative", got "polish"' });
    expect(events.map((e) => e.event).sort()).toEqual(['middles:all-prematch', 'middles:basketball-prematch']);
    expect(events[0].payload).toEqual({ status: 'new', data: { middleId: 'mid-1', sport: 'Basketball', gameType: 'prematch' } });
    expect(events.some((e) => e.event.startsWith('live:'))).toBe(false);
  });

  it('same hash: only seen again; new hash: history and an update', async () => {
    let r = await saveMiddleBatch(batch([middle()]), io, [], true);
    expect(r).toMatchObject({ unchanged: 1, created: 0, updated: 0 });
    expect(events).toHaveLength(0);
    r = await saveMiddleBatch(batch([middle({ hash: 'h2', profitMissPercent: 2.9 })]), io, [], true);
    expect(r.updated).toBe(1);
    const saved: any = await MiddleModel.findOne({ middleId: 'mid-1' }).lean();
    expect(saved.history).toHaveLength(1);
    expect(saved.history[0].profitMissPercent).toBe(3.7);
    expect(saved.profitMissPercent).toBe(2.9);
    expect(saved.firstScannedAt).toBe(1799990000);
  });

  it('does not expire a middle whose bookmaker was not compared, and expires it when it was', async () => {
    let r = await saveMiddleBatch(batch([], ['MSport']), io, [], true);
    expect(r.expired).toBe(0);
    r = await saveMiddleBatch(batch([], ['MSport', 'bet9ja']), io, [], true);
    expect(r.expired).toBe(1);
    expect(events.find((e) => e.event === 'middles:basketball-prematch')?.payload).toEqual({ status: 'remove', data: ['mid-1'] });
    const saved: any = await MiddleModel.findOne({ middleId: 'mid-1' }).lean();
    expect(saved.status).toBe(-1);
  });

  it('brings an expired middle back, and never touches one an admin hid', async () => {
    let r = await saveMiddleBatch(batch([middle({ hash: 'h3' })]), io, [], true);
    expect(r.updated).toBe(1);
    await MiddleModel.updateOne({ middleId: 'mid-1' }, { $set: { status: 2 } });
    r = await saveMiddleBatch(batch([middle({ hash: 'h4' })]), io, [], true);
    expect(r.ignored).toBe(1);
    r = await saveMiddleBatch(batch([]), io, [], true);
    expect(r.expired).toBe(0);
    const saved: any = await MiddleModel.findOne({ middleId: 'mid-1' }).lean();
    expect(saved.status).toBe(2);
    expect(saved.hash).toBe('h3');
  });

  it('applies exclusion rules (and expires the excluded one) and sends nothing for a sport that is off', async () => {
    const rule = { scanId: 'any', marketCode: 'total_212.5', bookmaker: 'any', sport: 'any', matchId: 'any', gameType: 'any', arbId: 'any' };
    let r = await saveMiddleBatch(batch([middle({ middleId: 'mid-x' })]), io, [], false);
    expect(r.created).toBe(1);
    expect(events).toHaveLength(0); // sport off: saved, but no live updates
    r = await saveMiddleBatch(batch([middle({ middleId: 'mid-x' })]), io, [rule], true);
    expect(r).toMatchObject({ excluded: 1, expired: 1 });
  });

  it('admin exclusion hides active middles, and the stale job expires old ones', async () => {
    await saveMiddleBatch(batch([middle({ middleId: 'mid-y', hash: 'y' }), middle({ middleId: 'mid-z', hash: 'z', underLine: 213.5 })]), io, [], true);
    const hidden = await applyExclusionRulesToMiddles([{ arbId: 'mid-y', sport: 'any' }]);
    expect(hidden).toBe(1);
    const done = await expireStaleMiddles(io, new Date(Date.now() + 31 * 60_000));
    expect(done.prematch).toBe(1); // mid-z (mid-y is admin-hidden and stays 2)
    const y: any = await MiddleModel.findOne({ middleId: 'mid-y' }).lean();
    expect(y.status).toBe(2);
  });
});
