import { Link } from 'react-router';
import { formatDate, formatTime, STATUS_TEXT } from '../../lib/format.js';
import { ErrorNote } from '../../ui/ErrorNote.js';
import { useMyBookings } from './queries.js';

export function MyBookingsPage() {
  const bookings = useMyBookings();
  return (
    <>
      <h1>My bookings</h1>
      <ErrorNote error={bookings.error} />
      {bookings.data?.length === 0 && (
        <p>
          You have no bookings yet. <Link to="/">Find a train</Link> to make one.
        </p>
      )}
      {bookings.data && bookings.data.length > 0 && (
        <ul className="list">
          {bookings.data.map((b) => (
            <li key={b.id}>
              <Link to={`/bookings/${b.pnr}`}>
                <span className="pnr-sm num">{b.pnr}</span>
                <span>
                  {b.from} to {b.to}, train {b.trainNumber}, {formatTime(b.boardingAt)}{' '}
                  {formatDate(b.boardingAt)}
                </span>
                <span className="status">{STATUS_TEXT[b.status]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
