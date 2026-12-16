import type { BerthType, PassengerInput, TravelClass } from '@railway/shared';
import { useState, type SubmitEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { BERTH_NAMES, CLASS_NAMES, formatDate, formatMoney, formatTime } from '../../lib/format.js';
import { useActionKey } from '../../lib/use-action-key.js';
import { ErrorNote } from '../../ui/ErrorNote.js';
import { useSearch } from '../search/queries.js';
import { useCreateBooking } from './queries.js';

const BERTHS_BY_CLASS: Record<TravelClass, BerthType[]> = {
  '1A': ['LOWER', 'UPPER'],
  '2A': ['LOWER', 'UPPER', 'SIDE_LOWER', 'SIDE_UPPER'],
  '3A': ['LOWER', 'MIDDLE', 'UPPER', 'SIDE_LOWER', 'SIDE_UPPER'],
  SL: ['LOWER', 'MIDDLE', 'UPPER', 'SIDE_LOWER', 'SIDE_UPPER'],
  CC: ['WINDOW', 'AISLE'],
  '2S': ['WINDOW', 'AISLE'],
};

type Row = {
  fullName: string;
  age: string;
  gender: PassengerInput['gender'] | '';
  berth: BerthType | '';
};
const emptyRow = (): Row => ({ fullName: '', age: '', gender: '', berth: '' });

export function BookPage() {
  const { runId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const date = params.get('date') ?? '';
  const travelClass = (params.get('class') ?? '') as TravelClass;

  const search = useSearch({ from, to, date });
  const run = search.data?.find((r) => String(r.trainRunId) === runId);
  const fare = run?.classes.find((c) => c.travelClass === travelClass);

  const [rows, setRows] = useState<Row[]>([emptyRow()]);
  const create = useCreateBooking();
  const actionKey = useActionKey();

  const update = (i: number, patch: Partial<Row>) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const passengers: PassengerInput[] = rows.map((r) => ({
      fullName: r.fullName,
      age: Number(r.age),
      gender: r.gender as PassengerInput['gender'],
      ...(r.berth ? { berthPreference: r.berth } : {}),
    }));
    create.mutate(
      {
        key: actionKey.current(),
        body: { trainRunId: Number(runId), from, to, travelClass, passengers },
      },
      {
        onSuccess: (res) => {
          actionKey.settle();
          void navigate(`/bookings/${res.booking.pnr}`);
        },
        onError: (err) => {
          actionKey.settle(err);
        },
      },
    );
  };

  if (search.isPending) return <p>Loading journey…</p>;
  if (!run || !fare) {
    return (
      <p className="note error">
        This train is no longer available for that journey. <Link to="/">Search again</Link>.
      </p>
    );
  }

  return (
    <form onSubmit={submit}>
      <h1>Who is travelling?</h1>
      <p>
        {run.trainNumber} {run.trainName}, {run.from.name} at {formatTime(run.from.departsAt)} on{' '}
        {formatDate(run.from.departsAt)} to {run.to.name}. {travelClass} {CLASS_NAMES[travelClass]},{' '}
        {formatMoney(fare.fareMinor)} per passenger.
      </p>
      <ErrorNote error={create.error} />
      {rows.map((r, i) => (
        <fieldset key={i} className="passenger" style={{ border: 0, margin: 0 }}>
          <legend className="visually-hidden">Passenger {i + 1}</legend>
          <label className="field">
            <span>Passenger {i + 1} full name</span>
            <input
              required
              maxLength={100}
              value={r.fullName}
              onChange={(e) => update(i, { fullName: e.target.value })}
            />
          </label>
          <label className="field">
            <span>Age</span>
            <input
              required
              type="number"
              min={0}
              max={125}
              value={r.age}
              onChange={(e) => update(i, { age: e.target.value })}
            />
          </label>
          <label className="field">
            <span>Gender</span>
            <select
              required
              value={r.gender}
              onChange={(e) => update(i, { gender: e.target.value as Row['gender'] })}
            >
              <option value="">Choose</option>
              <option value="F">Female</option>
              <option value="M">Male</option>
              <option value="X">Other</option>
            </select>
          </label>
          <label className="field">
            <span>Berth preference</span>
            <select
              value={r.berth}
              onChange={(e) => update(i, { berth: e.target.value as Row['berth'] })}
            >
              <option value="">No preference</option>
              {BERTHS_BY_CLASS[travelClass].map((b) => (
                <option key={b} value={b}>
                  {BERTH_NAMES[b]}
                </option>
              ))}
            </select>
          </label>
          {rows.length > 1 && (
            <button
              type="button"
              className="button quiet"
              onClick={() => setRows(rows.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          )}
        </fieldset>
      ))}
      <div className="row" style={{ margin: 'var(--space-4) 0' }}>
        {rows.length < 6 && (
          <button
            type="button"
            className="button quiet"
            onClick={() => setRows([...rows, emptyRow()])}
          >
            Add passenger
          </button>
        )}
      </div>
      <p>
        Total <strong className="num">{formatMoney(fare.fareMinor * rows.length)}</strong> for{' '}
        {rows.length} {rows.length === 1 ? 'passenger' : 'passengers'}. Seats are held for 10
        minutes while you pay.
      </p>
      <button className="button" type="submit" disabled={create.isPending}>
        Hold seats
      </button>
    </form>
  );
}
