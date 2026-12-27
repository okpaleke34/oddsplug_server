import mongoose, { Document, Schema, ObjectId } from 'mongoose';

export type IUserSettingOptional = Partial<IUserSetting>;

type IClonedBookmaker = {
    parent: string; // this wil be the idName of the parent eg _1xbet
    bookmaker: string; // this wil be the idName of the preferred clone eg 1XBet
    customURL: string; //like 1xbet.ng
}
export interface IUserSetting extends Document {
    authId: mongoose.Types.ObjectId;
    arbitrageAlert: number;
    oddType: string;
    clonedBookmakers: IClonedBookmaker[];
    bookmakers: string[];
    sports: string[];
    timezone: string;
    country: string;
    alertRules: any[]; // push alert rules, see utils/alert-rules.ts
    sortBy?: string; // the home page sort they chose (see SORT_OPTIONS in bet.controller)
    currency?: string; // the currency they bet in (utils/currency.ts); saved on each bet
    region?: string; // home region (country code); missing = NG
    disabledSports?: string[]; // sports they turned off; every other sport that is on is shown
    disabledBookmakers?: string[]; // bookmakers they turned off; every other bookmaker of their regions is on
    borrowedBookmakers?: { name: string; since: Date }[]; // up to 3 from other regions, monthly plan only
    borrowLocks?: Date[]; // a borrowed bookmaker removed frees its slot only after this date (7 days)
    regionPrompt?: string; // 'chosen' at sign up, 'kept' or 'changed' after the region question; missing = not asked
    telegramLink?: { token: string; expiresAt: Date } | null; // one-time code to connect their Telegram
    alternatives?: Record<string, string>; // "group:REGION" -> the site of the group they use, e.g. {"sportybet:NG": "Football.com"}
}

const userSettingSchema: Schema = new Schema({
    authId: { type: mongoose.Types.ObjectId, ref: 'Authentication', required: true },
    // arbitrageAlert: { type: Schema.Types.Decimal128, required: false },
    arbitrageAlert: { type: Number, required: false },
    oddType: { type: String, required: false },
    clonedBookmakers: { type: Object, required: false, default:[] },
    bookmakers: { type: Array, required: false },
    sports: { type: Array, required: false },
    timezone: { type: Object, required: false },
    country: { type: Object, required: false },
    alertRules: { type: Array, required: false, default: [] },
    sortBy: { type: String, required: false },
    currency: { type: String, required: false },
    region: { type: String, required: false },
    disabledSports: { type: [String], required: false, default: undefined },
    disabledBookmakers: { type: [String], required: false, default: undefined },
    borrowedBookmakers: { type: Array, required: false, default: undefined },
    borrowLocks: { type: [Date], required: false, default: undefined },
    regionPrompt: { type: String, required: false },
    telegramLink: { type: Object, required: false },
    alternatives: { type: Object, required: false }
},
{ timestamps: true }
);

export default mongoose.model<IUserSetting>('user_setting', userSettingSchema);