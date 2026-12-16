import type { BookingView } from '@railway/shared';
import type { ReactNode } from 'react';
import {
  BERTH_NAMES,
  CLASS_NAMES,
  formatDate,
  formatMoney,
  formatTime,
  STATUS_TEXT,
} from '../../lib/format.js';

const REFUND_REASON: Record<string, string> = {
  PASSENGER_CANCELLED: 'Cancellation',
  LATE_PAYMENT_NO_INVENTORY: 'Payment arrived after the hold ran out',
  DUPLICATE_PAYMENT: 'Duplicate payment',
  RUN_CANCELLED: 'Train cancelled',
  MANUAL: 'Adjustment',
};
const REFUND_STATUS: Record<string, string> = {
  PENDING: 'Processing',
  SUCCEEDED: 'Refunded',
  FAILED: 'Needs attention',
};

export function Ticket({ booking, children }: { booking: BookingView; children?: ReactNode }) {
  return (
    <article className="ticket" aria-label={`Booking ${booking.pnr}`}>
      <div className="ticket-main">
        <div className="boards">
          <div className="board small">
            <span className="board-role">From</span>
            <span className="board-code">{booking.from}</span>
          </div>
          <span aria-hidden="true" />
          <div className="board small">
            <span className="board-role">To</span>
            <span className="board-code">{booking.to}</span>
          </div>
        </div>
        <dl className="facts">
          <div>
            <dt>Train</dt>
            <dd>{booking.trainNumber}</dd>
          </div>
          <div>
            <dt>Departs</dt>
            <dd className="num">
              {formatTime(booking.boardingAt)}, {formatDate(booking.boardingAt)}
            </dd>
          </div>
          <div>
            <dt>Class</dt>
            <dd>
              {booking.travelClass} {CLASS_NAMES[booking.travelClass]}
            </dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd className="status">{STATUS_TEXT[booking.status]}</dd>
          </div>
        </dl>
        <table>
          <caption className="visually-hidden">Passengers</caption>
          <thead>
            <tr>
              <th scope="col">Passenger</th>
              <th scope="col">Seat</th>
              <th scope="col">Fare</th>
            </tr>
          </thead>
          <tbody>
            {booking.passengers.map((p) => (
              <tr key={p.id} className={p.status === 'CANCELLED' ? 'cancelled' : undefined}>
                <td>
                  {p.fullName}, {p.age}
                </td>
                <td>
                  {p.seat
                    ? `Coach ${p.seat.coachCode}, berth ${String(p.seat.seatNumber)}, ${(BERTH_NAMES[p.seat.berthType] ?? '').toLowerCase()}`
                    : p.status === 'CANCELLED'
                      ? 'Cancelled'
                      : 'No seat'}
                </td>
                <td className="num">
                  {formatMoney(p.fareMinor)}
                  {p.refundMinor !== null && <div>Refund {formatMoney(p.refundMinor)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {booking.refunds.length > 0 && (
          <>
            <h3 style={{ marginTop: 'var(--space-4)' }}>Refunds</h3>
            <ul>
              {booking.refunds.map((r) => (
                <li key={r.id}>
                  <span className="num">{formatMoney(r.amountMinor)}</span>:{' '}
                  {REFUND_REASON[r.reason]}, {REFUND_STATUS[r.status]?.toLowerCase()}
                </li>
              ))}
            </ul>
          </>
        )}
        {children}
      </div>
      <div className="ticket-stub">
        <span>
          PNR <span className="pnr num">{booking.pnr}</span>
        </span>
        <span className="num">Total {formatMoney(booking.totalMinor)}</span>
      </div>
    </article>
  );
}
