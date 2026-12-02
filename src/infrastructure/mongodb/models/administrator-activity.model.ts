import mongoose, { Document, Schema} from 'mongoose';

export type IAdministratorActivityOptional = Partial<IAdministratorActivity>;

type ActivityType =
  | 'booking_code'
  | 'connect_team'
  | 'match_market'
  | 'exclude_arbitrage'
  | 'role_change';
export interface IAdministratorActivity extends Document {
  type: ActivityType;
  authId: mongoose.Types.ObjectId;
  data: any;
  status: number;
}

const AdministratorActivitySchema: Schema = new Schema({
  type: { type: String, enum: ['booking_code', 'connect_team', 'match_market', 'exclude_arbitrage', 'role_change'], required: true },
  authId: { type: mongoose.Types.ObjectId, ref: 'Authentication', required: true, comment:"The admin that made the activity"},
  data: { type: Object, required: false, default: null, comment:"Details of the activity, e.g. who was changed and from which role to which" },
  status: { type: Number, required: true, default:1, comment:"-1: deleted; 0: not active, 1:active;"},
},
{ timestamps: true }
);

export default mongoose.model<IAdministratorActivity>('administrator_activity', AdministratorActivitySchema);