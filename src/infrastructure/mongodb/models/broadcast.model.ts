import mongoose, { Document, Schema } from 'mongoose';

export type IBroadcastOptional = Partial<IBroadcast>;

export interface IBroadcast extends Document {
    from: string;
    subject: string;
    body: string;
    medium: number;
    provider: number;
    type: number;
    dispatcher: mongoose.Types.ObjectId;
    audience?: { mode: 'list' | 'filter'; filter?: object; count: number };
}

const broadcastSchema: Schema = new Schema({
    from: { type: String, required: true, comment:"From Email or ID" },
    subject: { type: String, required: true },
    body: { type: String, required: true },
    medium: { type: Number, required: true, enum:[1,2,3,4], comment:"1: Email, 2:SMS, 3:TELEGRAM, 4:WHATSAPP"},
    provider: { type: Number, required: true, enum:[1,2,3], comment:"1:WEB MAIL, 2:AWS SES, 3:BREVO"},
    type: { type: Number, required: true, enum:[1,2], comment:"1:Transactional, 2:Broadcast"},
    dispatcher: { type: mongoose.Types.ObjectId, ref: 'Authentication', required: true, comment:"The admin that sent it"},
    audience: { type: Object, comment:"Who it went to: { mode: 'list' (typed/pasted addresses) or 'filter' (targeting filters), filter, count }"},
},
{ timestamps: true }
);

export default mongoose.model<IBroadcast>('broadcasts', broadcastSchema);