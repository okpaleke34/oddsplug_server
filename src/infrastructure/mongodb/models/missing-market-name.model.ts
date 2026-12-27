import mongoose, { Document, Schema } from 'mongoose';

// Market codes the scanner posted that have no name in utilities (market_definition_<idName>).
// Counted when the scanner posts; shown on Admin -> Sports.
export interface IMissingMarketName extends Omit<Document, '_id'> {
    _id: string;
    idName: string;
    sport: string;
    marketCode: string;
    count: number;
    firstSeenAt: Date;
    lastSeenAt: Date;
}

const missingMarketNameSchema: Schema = new Schema({
    // "<idName>|<marketCode>": the API runs in several containers, and a fixed _id means two of them saving the
    // same new code at the same time can never make two records (the _id is always unique)
    _id: { type: String, required: true },
    idName: { type: String, required: true, comment: 'The sport key, e.g. ice_hockey' },
    sport: { type: String, required: true, comment: 'The sport as the scanner sent it, e.g. Ice Hockey' },
    marketCode: { type: String, required: true, comment: 'e.g. ft_ah_hm05' },
    count: { type: Number, default: 0, comment: 'How many posted arbitrages had this code' },
    firstSeenAt: { type: Date },
    lastSeenAt: { type: Date },
},
// No other index: the collection is only created by the first count
{ timestamps: false, autoIndex: false, autoCreate: false }
);

export default mongoose.model<IMissingMarketName>('missing_market_name', missingMarketNameSchema);
