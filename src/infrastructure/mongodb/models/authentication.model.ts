import mongoose, { Document, Schema } from 'mongoose';

export type IAuthenticationOptional = Partial<IAuthentication>;

export interface IAuthentication extends Document {
  email?: string;
  mobile?: string;
  username?: string;
  dialingCode?: string;
  password?: string;
  OAuth?: {name:string,email:string,image:string,service:string};
  isOAuth?: boolean;
  JWT?: string;
  sessionsEndedAt?: Date; // tokens issued before this second no longer work
  verifyEmailBy?: Date; // after this the app is locked until the email is verified (missing: the general deadline for older accounts)
  welcomeEmailPending?: boolean; // the welcome email goes out once the email is verified
  devices?: IDevice[];
  telegramChatId?: string;
  verificationsArchive?: IVerification[];
  verifications?: IVerification[];
  referral:{myReferralCode:string, referralCode:string | null, affiliateUsed:string | null, referralSource:string | null} | null,
  role: 'user' | 'affiliate' | 'bot' | 'support' | 'admin' | 'super_admin' | 'root';
}

type IVerification = {
 type: string;//email, mobile, telegram, whatsapp
 value:string;
 verifiedOn:boolean | number | Date; //false if not verified | the verification number if it is in the process of verification | the date verified
 // Email verification only: how the last verification emails went
 sentAt?: Date; // when the last email was queued
 sends?: Date[]; // emails queued in the last 24 hours that were not reported as failed (limits how many can be sent)
 delivery?: 'queued' | 'delivered' | 'failed'; // what the email worker reported about the last email
}

type IDevice = {
  model: string;
  firstLogin: Date;
  lastLogin: Date;
  location: string;
  browser: string;
  // os: string;
  ip: string;
  type: string;//mobile, desktop, tablet
  useragent:string;
  notificationSubscription: INotificationSubscription | any;
  status: 0 | 1;
}

type INotificationSubscription = {
  endpoint: string;
  expirationTime: string;
  keys: {
    p256dh: string;
    auth: string;
  }
}

const authenticationSchema: Schema = new Schema({
  email: { type: String, required: false, unique: true },
  dialingCode: { type: String, required: false },
  username: { type: String, required: false, unique: true },
  mobile: { type: String, required: false },
  password: { type: String, required: false },
  devices: { type: Object, required: false },
  telegramChatId: { type: String, required: false, default:"" },
  verificationsArchive: { type: Object, required: false, default:[], comment:"telegram id, mobile number, email Ids that have changed" },
  verifications: { type: Object, required: false, default:[], comment:"verification status of current ids" },
  Oauth: { type: Object, required: false, comment: "Extra data about the student from third party OAuth {name,email,image,service:'google,facebook,github'}"},
  isOAuth: { type: Boolean, required: false, default:false, comment: "if user is authenticated via third party OAuth"},
  JWT: { type: String, required: false, comment: "JWT token stored in the browser, this makes it one device login at a time."},
  sessionsEndedAt: { type: Date, required: false, comment: "Access and refresh tokens issued before this (whole second) are refused, e.g. after Google took over an unverified account"},
  verifyEmailBy: { type: Date, required: false, comment: "Password sign ups: the app is locked from this time until the email is verified (set to the sign up time). Missing on older accounts, which get the general deadline (EMAIL_VERIFICATION_START + 7 days)"},
  welcomeEmailPending: { type: Boolean, required: false, comment: "true: the welcome email is sent when the email gets verified (password sign ups)"},
  referral: { type: Object, required: false, default:null, 
      comment:  "Referral info: {myReferralCode, affiliateUsed, referralSource}. " +
        "myReferralCode = unique code generated for user or affiliate to refer others. " +
        "affiliateUsed = affiliate’s ID when a user joins via an affiliate link. " +
        "referralCode = the user referral ID when a user refers another user. " +
        "referralSource = source of the referral (affiliate, user, ads, social, email, etc).",
  },
  role: { type: String, required: true, enum: ['user', 'affiliate', 'bot', 'support', 'admin', 'super_admin', 'root'] },
},
{ timestamps: true });

export default mongoose.model<IAuthentication>('authentication', authenticationSchema);