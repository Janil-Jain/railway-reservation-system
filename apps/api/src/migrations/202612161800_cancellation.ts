import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    -- What each cancelled passenger gets back (computed by the cancellation policy at cancel time).
    ALTER TABLE booking_passengers
      ADD COLUMN refund_minor bigint CHECK (refund_minor >= 0 AND refund_minor <= fare_minor),
      ADD CONSTRAINT booking_passengers_refund_iff_cancelled
        CHECK ((status = 'CANCELLED') = (refund_minor IS NOT NULL));
  `.execute(db);
}
