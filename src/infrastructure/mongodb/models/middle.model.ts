import mongoose, { Schema, Document } from 'mongoose';
import moment from 'moment-timezone';

/**
 * Middle bets found by the engine: an OVER bet on one line and an UNDER bet on a higher line of the same number
 * (a total, or the home team's winning margin). Only positive and negative middles are kept.
 * Separate from `arbitrages`: same status values, history and stale rules.
 */
export type MiddleType = 'positive' | 'negative';
export const MIDDLE_TYPES: MiddleType[] = ['positive', 'negative'];
export type MiddleVariable = 'total' | 'home_margin';

export interface IMiddleBookmaker {
  bookmaker: string;
  home: string;
  away: string;
  marketCode: string; // the two bets have different codes (different lines)
  market: string;
  line: number; // as the user sees it at the bookmaker (home -3.5, away +2.5)
  odd: number;
  odds: Record<string, number | null>;
  link?: string;
  player?: { name: string; line: number };
}

export interface IMiddle extends Document {
  middleId: string;
  hash: string;
  middleType: MiddleType;
  matchId: string;
  sport: string;
  gameType: string;
  scanId: string;
  lastScanId: string;
  tournament: string;
  startAt: number;
  firstScannedAt: number;
  lastScannedAt: number;
  variable: MiddleVariable;
  overLine: number; // already lines on the number: use these in the calculator, never bookmakers[].line
  underLine: number;
  values: number[]; // the whole numbers that land in the middle
  bookmakers: IMiddleBookmaker[]; // [0] the over (or home) bet, [1] the under (or away) bet
  stakesPercent: number[];
  profitMissPercent: number;
  profitMiddlePercent: number; // the best result in the middle
  middleProbabilityPercent: number | null; // estimates: null = unknown
  expectedValuePercent: number | null;
  scenarios: { value: number; profitPercent: number }[];
  bookingCodes: object;
  history: any[];
  verified: number;
  status: number;
  createdAt?: Date;
  updatedAt?: Date;
}

const middleSchema: Schema = new Schema(
  {
    middleId: { type: String, required: true, comment: 'stable: same match, markets, lines and bookmakers = same id' },
    hash: { type: String, required: true, comment: 'changes when the odds change' },
    middleType: { type: String, required: true, enum: MIDDLE_TYPES },
    matchId: { type: String, required: true },
    sport: { type: String, required: true },
    gameType: { type: String, required: true },
    scanId: { type: String, required: true },
    lastScanId: { type: String, required: true },
    tournament: { type: String, default: '' },
    startAt: { type: Number, required: true },
    firstScannedAt: { type: Number, required: true },
    lastScannedAt: { type: Number, required: true },
    variable: { type: String, required: true, enum: ['total', 'home_margin'] },
    overLine: { type: Number, required: true },
    underLine: { type: Number, required: true },
    values: { type: [Number], default: [] },
    bookmakers: { type: [Object], required: true },
    stakesPercent: { type: [Number], default: [] },
    profitMissPercent: { type: Number, required: true },
    profitMiddlePercent: { type: Number, required: true },
    middleProbabilityPercent: { type: Number, default: null },
    expectedValuePercent: { type: Number, default: null },
    scenarios: { type: [Object], default: [] },
    bookingCodes: { type: mongoose.Schema.Types.Mixed, default: {} },
    history: { type: [Object], default: [] },
    verified: { type: Number, required: true, default: 0, comment: '0:not verified;1:valid;2:error' },
    status: { type: Number, required: true, default: 1, comment: '-1:expired;0:hidden;1:visible;2:hidden by admin (never updated again)' },
  },
  { timestamps: { currentTime: () => moment().tz('Africa/Lagos').toDate() } }
);

// Looked up by middleId on every scan batch
middleSchema.index({ middleId: 1 });
// The stale job: active middles by game type and last update
middleSchema.index({ status: 1, gameType: 1, updatedAt: 1 });
// Expiry of one match after a scan, and the lists
middleSchema.index({ matchId: 1, status: 1 });

export default mongoose.model<IMiddle>('middle', middleSchema);
