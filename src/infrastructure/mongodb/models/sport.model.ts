import mongoose, { Document, Schema } from 'mongoose';

export interface ISport extends Document {
    name: string;
    idName: string;
    icon: string;
    order: number;
    status: number;
}

const sportSchema: Schema = new Schema({
    name: { type: String, required: true, comment: 'Exactly as the engine sends it, e.g. "Table Tennis"' },
    idName: { type: String, required: true, unique: true, comment: 'The engine key, e.g. table_tennis (oddsplug_s_<idName>, market_definition_<idName>). Fixed once saved' },
    icon: { type: String, default: '', comment: 'Template icon class, e.g. icon-football. Empty: shown under "Others"' },
    order: { type: Number, default: 0, comment: 'Position in the header and lists' },
    status: { type: Number, default: 0, comment: '1: on for everyone, 0: off (hidden from tabs and settings)' },
},
{ timestamps: true }
);

export default mongoose.model<ISport>('sport', sportSchema);
