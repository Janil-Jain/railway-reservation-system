import { useEffect, useState } from 'react';
import { serverNow } from '../../lib/api.js';
import { formatCountdown, formatTime } from '../../lib/format.js';

/** Time left on a seat hold, by the server's clock (which is what decides expiry). */
export function Countdown({ until, onExpired }: { until: string; onExpired: () => void }) {
  const deadline = Date.parse(until);
  const [left, setLeft] = useState(() => deadline - serverNow());

  useEffect(() => {
    const tick = () => {
      const ms = deadline - serverNow();
      setLeft(ms);
      if (ms <= 0) {
        window.clearInterval(id);
        onExpired();
      }
    };
    const id = window.setInterval(tick, 1_000);
    tick(); // an already-lapsed hold is reported at once, not after the first second
    return () => window.clearInterval(id);
  }, [deadline, onExpired]);

  if (left <= 0)
    return <p className="note error">Your seat hold ran out. The seats are being released.</p>;
  return (
    <p className="note">
      Seats held for{' '}
      <span className={`countdown${left < 120_000 ? ' urgent' : ''}`} role="timer" aria-live="off">
        {formatCountdown(left)}
      </span>
      . Pay before {formatTime(until)} or they are released for others.
    </p>
  );
}
