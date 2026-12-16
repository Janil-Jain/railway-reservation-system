import type { ColumnType, Generated } from 'kysely';

/** Columns the database fills in on insert and that the app never updates. */
type CreatedAt = ColumnType<Date, never, never>;

export interface IdempotencyKeysTable {
  scope: string;
  key: string;
  requestHash: Buffer;
  claimToken: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  responseCode: number | null;
  responseBody: unknown;
  lockedUntil: Date;
  createdAt: CreatedAt;
}

export interface OutboxEventsTable {
  id: Generated<number>;
  eventId: Generated<string>;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  createdAt: CreatedAt;
  publishedAt: Date | null;
}

export interface ConsumedEventsTable {
  consumer: string;
  eventId: string;
  consumedAt: CreatedAt;
}

export interface PlatformTables {
  idempotencyKeys: IdempotencyKeysTable;
  outboxEvents: OutboxEventsTable;
  consumedEvents: ConsumedEventsTable;
}
