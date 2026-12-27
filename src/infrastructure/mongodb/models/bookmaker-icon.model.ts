import mongoose, { Document, Schema } from 'mongoose';

// Bookmaker icons uploaded in Admin -> Bookmakers & Regions: 32x32 PNG, at most 50 KB, kept in the database
// (files in a container are lost on the next deploy, and the API runs in several containers).
export interface IBookmakerIcon extends Omit<Document, '_id'> {
    _id: string; // SHA-256 of the file (hex): the same picture is saved once, and a new picture gets a new address
    data: Buffer;
    size: number;
    uploadedBy?: string;
    createdAt: Date;
}

const bookmakerIconSchema: Schema = new Schema({
    _id: { type: String, required: true },
    data: { type: Buffer, required: true },
    size: { type: Number, required: true },
    uploadedBy: { type: String, required: false },
    createdAt: { type: Date, default: Date.now },
},
// nothing is created when the server starts: the collection appears with the first upload
{ autoIndex: false, autoCreate: false, versionKey: false }
);

export default mongoose.model<IBookmakerIcon>('bookmaker_icon', bookmakerIconSchema);
