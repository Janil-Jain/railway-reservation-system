import { useCallback, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatMoney } from '../../lib/format.js';
import { useActionKey } from '../../lib/use-action-key.js';
import { ErrorNote } from '../../ui/ErrorNote.js';
import { Countdown } from './Countdown.js';
import { useBooking, useCancelPassengers, useReleaseHold, useStartPayment } from './queries.js';
import { Ticket } from './Ticket.js';

export function BookingPage() {
  const { pnr = '' } = useParams();
  const [params] = useSearchParams();
  const returnedFromPayment = params.get('payment');
  const [holdLapsed, setHoldLapsed] = useState(false);
  const booking = useBooking(pnr, {
    pollWhileHeldMs: returnedFromPayment === 'paid' ? 1_500 : holdLapsed ? 5_000 : false,
  });
  const navigate = useNavigate();
  const pay = useStartPayment();
  const release = useReleaseHold(pnr);
  const cancel = useCancelPassengers(pnr);
  const payKey = useActionKey();
  const releaseKey = useActionKey();
  const cancelKey = useActionKey();
  const [selected, setSelected] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);

  // The sweeper releases the seats shortly after expiry; keep looking until it has.
  const onExpired = useCallback(() => {
    setHoldLapsed(true);
  }, []);

  if (booking.isPending) return <p>Loading booking…</p>;
  if (booking.isError) {
    return (
      <>
        <ErrorNote error={booking.error} />
        <Link to="/bookings">Go to my bookings</Link>
      </>
    );
  }
  const b = booking.data;
  const active = b.passengers.filter((p) => p.status === 'ACTIVE');

  const startPayment = () => {
    pay.mutate(
      { bookingId: b.id, key: payKey.current() },
      {
        onSuccess: (res) => {
          payKey.settle();
          const back = encodeURIComponent(`/bookings/${b.pnr}`);
          void navigate(
            `${res.payment.checkoutUrl ?? ''}?amount=${String(res.payment.amountMinor)}&return=${back}`,
          );
        },
        onError: (err) => {
          payKey.settle(err);
        },
      },
    );
  };

  const confirmCancel = () => {
    cancel.mutate(
      { bookingId: b.id, passengerIds: selected, key: cancelKey.current() },
      {
        onSuccess: () => {
          cancelKey.settle();
          setSelected([]);
          setConfirming(false);
        },
        onError: (err) => {
          cancelKey.settle(err);
        },
      },
    );
  };

  return (
    <>
      <h1>{b.status === 'HELD' ? 'Pay to confirm your seats' : `${b.from} to ${b.to}`}</h1>

      {b.status === 'HELD' && returnedFromPayment === 'paid' && (
        <p className="note" role="status">
          Payment received. Confirming your booking…
        </p>
      )}
      {b.status === 'HELD' && returnedFromPayment === 'declined' && (
        <p className="note error">
          The payment was declined. Nothing was charged; you can try again.
        </p>
      )}
      {b.status === 'CONFIRMED' && returnedFromPayment === 'paid' && (
        <p className="note ok" role="status">
          Booking confirmed. Show PNR {b.pnr} with ID when you travel.
        </p>
      )}
      {(b.status === 'EXPIRED' || b.status === 'ABANDONED') && (
        <p className="note">
          These seats were released and nothing was charged.{' '}
          <Link to="/">Search for another train</Link>.
        </p>
      )}

      <ErrorNote error={pay.error ?? release.error ?? cancel.error} />

      <Ticket booking={b}>
        {b.status === 'HELD' && b.holdExpiresAt && (
          <div style={{ marginTop: 'var(--space-4)' }}>
            <Countdown until={b.holdExpiresAt} onExpired={onExpired} />
            <div className="row">
              <button
                className="button"
                type="button"
                onClick={startPayment}
                disabled={pay.isPending}
              >
                Pay {formatMoney(b.totalMinor)}
              </button>
              <button
                className="button quiet"
                type="button"
                disabled={release.isPending}
                onClick={() =>
                  release.mutate(
                    { bookingId: b.id, key: releaseKey.current() },
                    { onSettled: (_d, err) => releaseKey.settle(err ?? undefined) },
                  )
                }
              >
                Release seats
              </button>
            </div>
          </div>
        )}

        {(b.status === 'CONFIRMED' || b.status === 'PARTIALLY_CANCELLED') && active.length > 0 && (
          <fieldset style={{ marginTop: 'var(--space-4)', border: 0, padding: 0 }}>
            <legend>
              <h3>Cancel passengers</h3>
            </legend>
            <p>
              Refunds depend on how long before departure you cancel: a flat charge 48 hours or more
              ahead, 25% within 48 hours, 50% within 12 hours, and nothing within 4 hours.
            </p>
            {active.map((p) => (
              <label key={p.id} style={{ display: 'block', marginBottom: 'var(--space-2)' }}>
                <input
                  type="checkbox"
                  checked={selected.includes(p.id)}
                  onChange={(e) => {
                    setConfirming(false);
                    setSelected(
                      e.target.checked ? [...selected, p.id] : selected.filter((x) => x !== p.id),
                    );
                  }}
                />{' '}
                {p.fullName}
              </label>
            ))}
            {!confirming ? (
              <button
                className="button quiet"
                type="button"
                disabled={selected.length === 0}
                onClick={() => setConfirming(true)}
              >
                Cancel selected passengers
              </button>
            ) : (
              <div className="row">
                <button
                  className="button danger"
                  type="button"
                  onClick={confirmCancel}
                  disabled={cancel.isPending}
                >
                  Confirm cancelling {selected.length}{' '}
                  {selected.length === 1 ? 'passenger' : 'passengers'}
                </button>
                <button className="button quiet" type="button" onClick={() => setConfirming(false)}>
                  Keep booking
                </button>
              </div>
            )}
          </fieldset>
        )}
      </Ticket>
    </>
  );
}
