import { IBroadcastRecipient, IBroadcastRecipientOptional } from "../mongodb/models/broadcast-recipient.model";

export interface IBroadcastRecipientRepository {
  create(arbitrage: IBroadcastRecipientOptional): Promise<IBroadcastRecipient>;
  findById(id: string): Promise<IBroadcastRecipient | null>;
  findAll(): Promise<IBroadcastRecipient[]>;
  findByAggregate(aggregate: any): Promise<IBroadcastRecipient[]>;
  findSelection(filter:IBroadcastRecipientOptional): Promise<IBroadcastRecipient[]>;
  countSelection(filter:IBroadcastRecipient): Promise<number>;
  update(filter:IBroadcastRecipientOptional, arbitrage: IBroadcastRecipientOptional): Promise<IBroadcastRecipient | null>;
  delete(id: string): Promise<IBroadcastRecipient | null>
}