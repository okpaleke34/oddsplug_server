import { IBroadcast, IBroadcastOptional } from "../mongodb/models/broadcast.model";

export interface IBroadcastRepository {
  create(arbitrage: IBroadcastOptional): Promise<IBroadcast>;
  findById(id: string): Promise<IBroadcast | null>;
  findAll(): Promise<IBroadcast[]>;
  findByAggregate(aggregate: any): Promise<IBroadcast[]>;
  findSelection(filter:IBroadcastOptional): Promise<IBroadcast[]>;
  update(filter:IBroadcastOptional, arbitrage: IBroadcastOptional): Promise<IBroadcast | null>;
  delete(id: string): Promise<IBroadcast | null>
}