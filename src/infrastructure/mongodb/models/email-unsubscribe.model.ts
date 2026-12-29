import mongoose, { Document, Schema } from 'mongoose';

export type IEmailUnsubscribeOptional = Partial<IEmailUnsubscribe>;

// One row per email address that must not get broadcast (news / marketing) emails: it unsubscribed,
// bounced permanently, or marked one of our emails as spam.
// Account emails (verification, password reset, welcome) are still sent to them.
export interface IEmailUnsubscribe extends Document {
    email: string;
    source: string;
    broadcastId?: mongoose.Types.ObjectId;
}

const emailUnsubscribeSchema: Schema = new Schema({
    email: { type: String, required: true, lowercase: true, trim: true, comment: "The address, lowercase" },
    source: { type: String, required: true, enum: ['link', 'one-click', 'bounce', 'complaint'], comment: "link: the unsubscribe page, one-click: the mail app's Unsubscribe button, bounce: the address does not exist (SES), complaint: marked as spam (SES)" },
    broadcastId: { type: mongoose.Types.ObjectId, ref: 'Broadcast', comment: "The broadcast whose link was used, if known" },
},
{ timestamps: true }
);

export default mongoose.model<IEmailUnsubscribe>('email_unsubscribes', emailUnsubscribeSchema);
