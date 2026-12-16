import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  availableSeats,
  confirmAllocations,
  holdSeats,
  releaseAllocations,
  SeatsUnavailableError,
  type HoldRequest,
} from '../../src/modules/inventory/index.js';
import { createDb } from '../../src/platform/db.js';
import { ConcurrencyConflictError } from '../../src/platform/errors.js';
import { withTransaction } from '../../src/platform/tx.js';
import { passengers, stubBooking, tinyRun } from '../helpers/inventory-fixtures.js';
import { createTestApp } from '../helpers/test-app.js';
import type { TestDb } from '../helpers/test-db.js';

const TTL = 600;

describe('inventory: holds, segments, confirmation (real Postgres)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  // A second handle on the same database with a big pool, for genuinely parallel transactions.
  let wide: TestDb['db'];

  beforeAll(async () => {
    t = await createTestApp();
    wide = createDb(t.dbUrl, { maxConnections: 50, onIdleConnectionError: () => {} });
  });
  afterAll(async () => {
    await wide.destroy();
    await t.close();
  });

  const request = (runId: number, over: Partial<HoldRequest> = {}): HoldRequest => ({
    trainRunId: runId,
    travelClass: '3A',
    fromStopSeq: 1,
    toStopSeq: 3,
    bookingId: randomUUID(),
    passengers: passengers(1),
    holdTtlSeconds: TTL,
    ...over,
  });
  const hold = async (r: HoldRequest, db = t.db) => {
    await stubBooking(t.db, {
      bookingId: r.bookingId,
      trainRunId: r.trainRunId,
      passengerIds: r.passengers.map((p) => p.passengerId),
    });
    return withTransaction(db, (tx) => holdSeats(tx, r));
  };
  /** A booking + one passenger that raw-SQL "rogue" writers can attach allocations to. */
  const stub = async (runId: number) => {
    const ids = { bookingId: randomUUID(), passengerId: randomUUID() };
    await stubBooking(t.db, {
      bookingId: ids.bookingId,
      trainRunId: runId,
      passengerIds: [ids.passengerId],
    });
    return ids;
  };
  const activeRows = async (runId: number) =>
    (
      await sql<{ runSeatId: number; segment: string; status: string }>`
        SELECT run_seat_id AS "runSeatId", segment::text AS segment, status
        FROM seat_allocations WHERE train_run_id = ${runId} AND status IN ('HELD','CONFIRMED')
        ORDER BY id`.execute(t.db)
    ).rows;

  // ── §10: the last-K-seats race ──
  it('with 5 seats left and 40 concurrent single-seat holds, exactly 5 succeed', async () => {
    const runId = await tinyRun(t, 5);
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, () => hold(request(runId), wide)),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(5);
    for (const f of failed) expect(f.reason).toBeInstanceOf(SeatsUnavailableError);

    const rows = await activeRows(runId);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((r) => r.runSeatId)).size).toBe(5); // I1
  });

  it('never commits a partial group hold under concurrency', async () => {
    const runId = await tinyRun(t, 5);
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => hold(request(runId, { passengers: passengers(2) }), wide)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM seat_allocations
      WHERE train_run_id = ${runId} AND status = 'HELD'
      GROUP BY booking_id`.execute(t.db);
    expect(rows.map((r) => r.n)).toEqual([2, 2]); // every booking holds both or nothing
  });

  // ── §10: segment matrix on a single seat ──
  it('lets one seat be sold for consecutive segments but not overlapping ones', async () => {
    const runId = await tinyRun(t, 1);
    await hold(request(runId, { fromStopSeq: 1, toStopSeq: 2 })); // AAA→BBB
    await hold(request(runId, { fromStopSeq: 2, toStopSeq: 3 })); // BBB→CCC
    await expect(hold(request(runId, { fromStopSeq: 1, toStopSeq: 3 }))).rejects.toBeInstanceOf(
      SeatsUnavailableError,
    );
    expect((await activeRows(runId)).map((r) => r.segment)).toEqual(['[1,2)', '[2,3)']);
  });

  it('reports availability per segment', async () => {
    const runId = await tinyRun(t, 3);
    await hold(request(runId, { fromStopSeq: 1, toStopSeq: 2 }));
    const avail = (from: number, to: number) =>
      availableSeats(t.db, [{ trainRunId: runId, fromStopSeq: from, toStopSeq: to }]).then(
        (m) => m.get(runId)?.['3A'] ?? 0,
      );
    expect(await avail(1, 2)).toBe(2);
    expect(await avail(1, 3)).toBe(2);
    expect(await avail(2, 3)).toBe(3);
  });

  // ── §10: constraint backstop ──
  it('rejects an overlapping active allocation at the database level even without the lock', async () => {
    const runId = await tinyRun(t, 1);
    await hold(request(runId));
    const rogue = await stub(runId);
    const err = await sql`
      INSERT INTO seat_allocations
        (train_run_id, run_seat_id, travel_class, segment, booking_id, passenger_id, status, expires_at)
      SELECT train_run_id, run_seat_id, travel_class, int4range(2, 3), ${rogue.bookingId}::uuid,
             ${rogue.passengerId}::uuid, 'CONFIRMED', NULL
      FROM seat_allocations WHERE train_run_id = ${runId}`
      .execute(t.db)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: '23P01', constraint: 'seat_allocations_no_overlap' });
  });

  it('maps a constraint conflict from a lock-bypassing writer to SeatsUnavailable, not a 500', async () => {
    const runId = await tinyRun(t, 1);
    const ids = await stub(runId);
    let commitRogue!: () => void;
    // A writer that ignores the allocation lock grabs the only seat but has not committed yet.
    const rogue = withTransaction(wide, async (tx) => {
      await sql`
        INSERT INTO seat_allocations
          (train_run_id, run_seat_id, travel_class, segment, booking_id, passenger_id, status)
        SELECT ${runId}, id, '3A', int4range(1, 3), ${ids.bookingId}::uuid, ${ids.passengerId}::uuid, 'CONFIRMED'
        FROM run_seats WHERE train_run_id = ${runId}`.execute(tx);
      await new Promise<void>((r) => (commitRogue = r));
    });
    await new Promise((r) => setTimeout(r, 100));
    // Our hold sees the seat as free (uncommitted row is invisible) and blocks on the constraint.
    const ours = hold(request(runId), wide);
    await new Promise((r) => setTimeout(r, 100));
    commitRogue();
    await rogue;
    await expect(ours).rejects.toBeInstanceOf(SeatsUnavailableError);
    expect(await activeRows(runId)).toHaveLength(1);
  });

  // ── expiry ──
  it('releases expired holds lazily when someone else allocates', async () => {
    const runId = await tinyRun(t, 1);
    const first = request(runId);
    await hold(first);
    await expect(hold(request(runId))).rejects.toBeInstanceOf(SeatsUnavailableError);

    await sql`UPDATE seat_allocations SET expires_at = now() - interval '1 second'
              WHERE booking_id = ${first.bookingId}`.execute(t.db);
    expect(
      (await availableSeats(t.db, [{ trainRunId: runId, fromStopSeq: 1, toStopSeq: 3 }])).get(
        runId,
      ),
    ).toEqual({ '3A': 1 }); // expired holds count as free immediately

    await hold(request(runId));
    const { rows } = await sql<{ status: string; reason: string | null }>`
      SELECT status, released_reason AS reason FROM seat_allocations
      WHERE booking_id = ${first.bookingId}`.execute(t.db);
    expect(rows).toEqual([{ status: 'RELEASED', reason: 'HOLD_EXPIRED' }]);
  });

  // ── confirmation ──
  it('confirms all of a booking’s holds, or none', async () => {
    const runId = await tinyRun(t, 4);
    const r = request(runId, { passengers: passengers(2) });
    await hold(r);
    expect(await withTransaction(t.db, (tx) => confirmAllocations(tx, r.bookingId, 3))).toBe(false);
    expect((await activeRows(runId)).map((x) => x.status)).toEqual(['HELD', 'HELD']);

    expect(await withTransaction(t.db, (tx) => confirmAllocations(tx, r.bookingId, 2))).toBe(true);
    expect((await activeRows(runId)).map((x) => x.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
    // Confirmed seats never expire.
    const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM seat_allocations
      WHERE booking_id = ${r.bookingId} AND expires_at IS NOT NULL`.execute(t.db);
    expect(rows[0]!.n).toBe(0);
  });

  it('refuses to confirm holds that were already released (decided by state, not the clock)', async () => {
    const runId = await tinyRun(t, 1);
    const r = request(runId);
    await hold(r);
    await sql`UPDATE seat_allocations SET expires_at = now() - interval '1 second'
              WHERE booking_id = ${r.bookingId}`.execute(t.db);
    await hold(request(runId)); // lazily releases r's hold and takes the seat
    expect(await withTransaction(t.db, (tx) => confirmAllocations(tx, r.bookingId, 1))).toBe(false);
  });

  it('still confirms a hold past its expiry if nobody released it yet', async () => {
    const runId = await tinyRun(t, 1);
    const r = request(runId);
    await hold(r);
    await sql`UPDATE seat_allocations SET expires_at = now() - interval '1 second'
              WHERE booking_id = ${r.bookingId}`.execute(t.db);
    expect(await withTransaction(t.db, (tx) => confirmAllocations(tx, r.bookingId, 1))).toBe(true);
  });

  it('confirm and lazy release racing on the same expired hold end consistently', async () => {
    for (let i = 0; i < 5; i++) {
      const runId = await tinyRun(t, 1);
      const r = request(runId);
      await hold(r);
      await sql`UPDATE seat_allocations SET expires_at = now() - interval '1 second'
                WHERE booking_id = ${r.bookingId}`.execute(t.db);
      const [confirmed, other] = await Promise.allSettled([
        withTransaction(wide, (tx) => confirmAllocations(tx, r.bookingId, 1)),
        hold(request(runId), wide),
      ]);
      const rows = await activeRows(runId);
      expect(rows).toHaveLength(1); // I1 either way
      if (confirmed.status === 'fulfilled' && confirmed.value) {
        expect(other.status).toBe('rejected');
        expect(rows[0]!.status).toBe('CONFIRMED');
      } else {
        expect(other.status).toBe('fulfilled');
        expect(rows[0]!.status).toBe('HELD');
      }
    }
  });

  it('does not deadlock when lazy release races confirms of multi-passenger bookings', async () => {
    for (let i = 0; i < 5; i++) {
      const runId = await tinyRun(t, 6);
      const groups = [
        request(runId, { passengers: passengers(3) }),
        request(runId, { passengers: passengers(3) }),
      ];
      for (const g of groups) await hold(g);
      await sql`UPDATE seat_allocations SET expires_at = now() - interval '1 second'
                WHERE train_run_id = ${runId}`.execute(t.db);
      const results = await Promise.allSettled([
        ...groups.map((g) => withTransaction(wide, (tx) => confirmAllocations(tx, g.bookingId, 3))),
        hold(request(runId), wide),
      ]);
      for (const r of results) {
        if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(SeatsUnavailableError);
      }
      // Whatever won, every booking is all-confirmed or all-released, and I1 holds.
      const { rows } = await sql<{ statuses: string[] }>`
        SELECT array_agg(DISTINCT status) AS statuses FROM seat_allocations
        WHERE train_run_id = ${runId} GROUP BY booking_id`.execute(t.db);
      for (const r of rows) expect(r.statuses).toHaveLength(1);
      const active = await activeRows(runId);
      expect(new Set(active.map((a) => a.runSeatId)).size).toBe(active.length);
    }
  });

  // ── release ──
  it('releases selected passengers and frees their seats immediately', async () => {
    const runId = await tinyRun(t, 2);
    const pax = passengers(2);
    const r = request(runId, { passengers: pax });
    await hold(r);
    await withTransaction(t.db, (tx) => confirmAllocations(tx, r.bookingId, 2));
    const released = await withTransaction(t.db, (tx) =>
      releaseAllocations(tx, {
        bookingId: r.bookingId,
        passengerIds: [pax[0]!.passengerId],
        reason: 'CANCELLED',
      }),
    );
    expect(released).toBe(1);
    await hold(request(runId)); // the freed seat is sellable again
    await expect(hold(request(runId))).rejects.toBeInstanceOf(SeatsUnavailableError);
  });

  it('reports how many seats were free when a hold cannot be satisfied', async () => {
    const runId = await tinyRun(t, 2);
    const err = await hold(request(runId, { passengers: passengers(3) })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SeatsUnavailableError);
    expect(err).toMatchObject({
      code: 'SEATS_UNAVAILABLE',
      httpStatus: 409,
      details: { available: 2 },
    });
  });

  it('rejects impossible segments and classes without seats', async () => {
    const runId = await tinyRun(t, 2);
    await expect(hold(request(runId, { fromStopSeq: 3, toStopSeq: 1 }))).rejects.toThrow(
      RangeError,
    );
    await expect(hold(request(runId, { travelClass: 'SL' }))).rejects.toMatchObject({
      details: { available: 0 },
    });
  });

  // ── lock timeouts fail fast ──
  it('fails fast with a retryable conflict when the allocation lock is held too long', async () => {
    const runId = await tinyRun(t, 3);
    let release!: () => void;
    const blockerReq = request(runId);
    const waiterReq = request(runId);
    for (const r of [blockerReq, waiterReq]) {
      await stubBooking(t.db, {
        bookingId: r.bookingId,
        trainRunId: runId,
        passengerIds: r.passengers.map((p) => p.passengerId),
      });
    }
    const blocker = withTransaction(wide, async (tx) => {
      await holdSeats(tx, blockerReq);
      await new Promise<void>((r) => (release = r));
    });
    await new Promise((r) => setTimeout(r, 100));
    const waiter = withTransaction(wide, async (tx) => {
      await sql`SET LOCAL lock_timeout = '200ms'`.execute(tx);
      return holdSeats(tx, waiterReq);
    });
    await expect(waiter).rejects.toBeInstanceOf(ConcurrencyConflictError);
    release();
    await blocker;
  });
});
