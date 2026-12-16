import type { SearchResult } from '@railway/shared';
import { Link } from 'react-router';
import {
  CLASS_NAMES,
  dayOffset,
  formatDuration,
  formatMoney,
  formatTime,
} from '../../lib/format.js';

export function Timetable({ results, date }: { results: SearchResult[]; date: string }) {
  return (
    <ol className="timetable">
      {results.map((r) => {
        const plus = dayOffset(r.from.departsAt, r.to.arrivesAt);
        return (
          <li key={r.trainRunId} className="run">
            <div className="run-head">
              <span className="train-no">{r.trainNumber}</span>
              <span>{r.trainName}</span>
              {!r.bookable && <span className="status">Booking not open</span>}
            </div>
            <div className="leg">
              <div>
                <div className="leg-time num">{formatTime(r.from.departsAt)}</div>
                <div>{r.from.name}</div>
              </div>
              <div className="leg-line" aria-hidden="true">
                <span className="num">
                  {formatDuration(r.durationMinutes)}
                  <span className="km">, {r.distanceKm} km</span>
                </span>
              </div>
              <div className="leg-end">
                <div className="leg-time num">
                  {formatTime(r.to.arrivesAt)}
                  {plus > 0 && <span className="plus-day">+{plus}</span>}
                </div>
                <div>{r.to.name}</div>
              </div>
            </div>
            <p className="visually-hidden">
              Takes {formatDuration(r.durationMinutes)} over {r.distanceKm} kilometres
              {plus > 0 ? `, arriving ${String(plus)} day later` : ''}.
            </p>
            <div className="fares">
              {r.classes.map((c) => {
                const soldOut = c.available === 0;
                const disabled = soldOut || !r.bookable;
                const params = new URLSearchParams({
                  from: r.from.code,
                  to: r.to.code,
                  date,
                  class: c.travelClass,
                });
                return (
                  <Link
                    key={c.travelClass}
                    className="fare"
                    to={`/book/${String(r.trainRunId)}?${params.toString()}`}
                    aria-disabled={disabled}
                    tabIndex={disabled ? -1 : undefined}
                    aria-label={`Book ${CLASS_NAMES[c.travelClass] ?? c.travelClass} for ${formatMoney(c.fareMinor)}, ${soldOut ? 'sold out' : `${String(c.available)} seats left`}`}
                  >
                    <span>
                      {c.travelClass} {CLASS_NAMES[c.travelClass]}
                    </span>
                    <strong className="num">{formatMoney(c.fareMinor)}</strong>
                    <span className="left num">
                      {soldOut ? 'Sold out' : `${String(c.available)} seats left`}
                    </span>
                  </Link>
                );
              })}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
