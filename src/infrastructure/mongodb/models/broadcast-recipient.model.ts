import mongoose, { Document, Schema } from 'mongoose';

export type IBroadcastRecipientOptional = Partial<IBroadcastRecipient>;

export interface IBroadcastRecipient extends Document {
    authId: mongoose.Types.ObjectId;
    broadcastId: mongoose.Types.ObjectId;
    contact: string;
    extra: object;
    status: number;
    messageId?: string;
    provider?: string;
}

const broadcastRecipientSchema: Schema = new Schema({
    authId: { type: mongoose.Types.ObjectId, ref: 'Authentication', comment:"Receiver auth id if exist"},
    broadcastId: { type: mongoose.Types.ObjectId, ref: 'Broadcast'},
    contact: { type: String, required: true, comment:"email address, mobile number, telegram id"},
    extra: { type: Object, comment:"Additional stuff"},
    status: { type: Number, required: true, enum:[0,1,2,3,4], comment:"0:Failed, 1:Delivered, 2:Delivered on Retry, 3:Bounced, 4:Complained (marked as spam)"},
    messageId: { type: String, comment:"The provider's message id (SES), to match bounce and complaint reports"},
    provider: { type: String, enum:['ses','webmail'], comment:"The service that sent it: ses (Amazon SES) or webmail (Namecheap). Missing on rows saved before the switch to SES"},
},
{ timestamps: true }
);

export default mongoose.model<IBroadcastRecipient>('broadcast_recipients', broadcastRecipientSchema);