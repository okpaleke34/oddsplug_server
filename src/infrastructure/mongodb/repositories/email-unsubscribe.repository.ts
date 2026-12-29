import EmailUnsubscribe, { IEmailUnsubscribe, IEmailUnsubscribeOptional } from '../models/email-unsubscribe.model';
import { IEmailUnsubscribeRepository } from '../../repositories/email-unsubscribe.interface';

export class EmailUnsubscribeRepository implements IEmailUnsubscribeRepository {

  public async findByEmails(emails: string[]): Promise<IEmailUnsubscribe[]> {
    if (!emails.length) return [];
    return EmailUnsubscribe.find({ email: { $in: emails } }).exec();
  }

  // Keeps one row per address: a second unsubscribe only refreshes it
  public async upsertByEmail(email: string, values: IEmailUnsubscribeOptional): Promise<void> {
    await EmailUnsubscribe.updateOne({ email }, { $set: { ...values, email } }, { upsert: true }).exec();
  }

  public async deleteByEmail(email: string): Promise<number> {
    const result = await EmailUnsubscribe.deleteMany({ email }).exec();
    return result.deletedCount ?? 0;
  }

  public async findByAggregate(aggregate: any[]): Promise<any[]> {
    return EmailUnsubscribe.aggregate(aggregate).exec();
  }
}
