
// export type IUserToken = {
//   id: string;
//   email: string;
//   role: string;
//   sec: string; //means secret/security but contains user password
//   misc:{needVerification:boolean | string; activeSub: {name: string;  expire: string}} 
// };

export interface IActiveSubscription  {
  name: string;
  expiresAt: string;  // ISO 8601 string (e.g. "2026-03-15T23:59:59.999Z")
}
export interface IUserToken {
  id: string;
  email: string;
  role: string;
  status: {
    needsVerification: boolean | string;
    activeSubscriptions: IActiveSubscription[];
  };
}


export type INotificationSubscription = {
  endpoint: string;
  expirationTime: string;
  keys: {
    p256dh: string;
    auth: string;
  }
}