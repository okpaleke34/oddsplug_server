import mongoose, { Document, Schema } from 'mongoose';

/** A region is a country (bookmakers are licensed per country). Plan prices per region live in plans.cost. */
export interface IRegion extends Document {
  code: string;     // ISO 3166 country code, e.g. "NG"
  name: string;     // "Nigeria"
  currency: string; // "NGN"
  status: number;   // 1 open, 0 closed
}

const regionSchema: Schema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true },
    name: { type: String, required: true },
    currency: { type: String, required: true, uppercase: true },
    status: { type: Number, required: true, default: 1 },
  },
  { timestamps: true }
);

export default mongoose.model<IRegion>('region', regionSchema);
