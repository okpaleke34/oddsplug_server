import mongoose, { Document, Schema } from 'mongoose';

/**
 * A bookmaker site users can bet on. One entry per country site (Sportybet Nigeria and Sportybet Ghana are
 * different sites with different odds), so `regions` lists the countries this site serves.
 * `name` is exactly what the scanner writes in arbitrages (bookmakers[].bookmaker).
 */
export interface IBookmaker extends Document {
  name: string;
  key: string;       // the scanner's lowercase key, e.g. "bet9ja", "1xbet"
  folder: string;    // image folder name used by older code
  icon: string;
  link: string;
  regions: string[]; // country codes, e.g. ["NG"]
  status: number;    // 1 shown, 0 hidden
  group?: string;    // sites with the same group in the same region show the same odds (e.g. "sportybet"): users pick one
  linkFind?: string; // to turn a match link of another site of the group into this site's: replace this text...
  linkReplace?: string; // ...with this text (empty find: this site's home page is used)
}

const bookmakerSchema: Schema = new Schema(
  {
    name: { type: String, required: true, unique: true },
    key: { type: String, required: true },
    folder: { type: String, required: false, default: '' },
    icon: { type: String, required: false, default: '' },
    link: { type: String, required: false, default: '' },
    regions: { type: [String], required: true, default: [] },
    status: { type: Number, required: true, default: 1 },
    group: { type: String, required: false, default: '' },
    linkFind: { type: String, required: false, default: '' },
    linkReplace: { type: String, required: false, default: '' },
  },
  { timestamps: true }
);

export default mongoose.model<IBookmaker>('bookmaker', bookmakerSchema);
