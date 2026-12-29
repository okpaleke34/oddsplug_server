import { IEmailUnsubscribe, IEmailUnsubscribeOptional } from "../mongodb/models/email-unsubscribe.model";

export interface IEmailUnsubscribeRepository {
  findByEmails(emails: string[]): Promise<IEmailUnsubscribe[]>;
  upsertByEmail(email: string, values: IEmailUnsubscribeOptional): Promise<void>;
  deleteByEmail(email: string): Promise<number>;
  findByAggregate(aggregate: any[]): Promise<any[]>;
}
