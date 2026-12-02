import mongoose, { Document, Schema } from 'mongoose';

export type IBroadcastRecipientOptional = Partial<IBroadcastRecipient>;

export interface IBroadcastRecipient extends Document {
    authId: mongoose.Types.ObjectId;
    broadcastId: mongoose.Types.ObjectId;
    contact: string;
    extra: object;
    status: number;
}

const broadcastRecipientSchema: Schema = new Schema({
    authId: { type: mongoose.Types.ObjectId, ref: 'Authentication', comment:"Receiver auth id if exist"},
    broadcastId: { type: mongoose.Types.ObjectId, ref: 'Broadcast'},
    contact: { type: String, required: true, comment:"email address, mobile number, telegram id"},
    extra: { type: Object, comment:"Additional stuff"},
    status: { type: Number, required: true, enum:[0,1,2], comment:"0:Failed, 1:Delivered, 2:Delivered on Retry"},
},
{ timestamps: true }
);

export default mongoose.model<IBroadcastRecipient>('broadcast_recipients', broadcastRecipientSchema);