import { useState, type SubmitEvent } from 'react';
import { useSearchParams } from 'react-router';
import { railDate } from '../../lib/format.js';
import { ErrorNote } from '../../ui/ErrorNote.js';
import { useSearch, useStations } from './queries.js';
import { Timetable } from './Timetable.js';

const tomorrow = () => railDate(Date.now() + 86_400_000);

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const stations = useStations();
  const [today] = useState(() => railDate(Date.now()));
  const [form, setForm] = useState(() => ({
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
    date: params.get('date') ?? tomorrow(),
  }));
  const query =
    params.get('from') && params.get('to') && params.get('date')
      ? {
          from: params.get('from') ?? '',
          to: params.get('to') ?? '',
          date: params.get('date') ?? '',
        }
      : null;
  const results = useSearch(query);
  const nameOf = (code: string) =>
    stations.data?.find((s) => s.code === code.trim().toUpperCase())?.name ?? '';

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setParams({
      from: form.from.trim().toUpperCase(),
      to: form.to.trim().toUpperCase(),
      date: form.date,
    });
  };

  return (
    <>
      <h1 className="visually-hidden">Find a train</h1>
      <form onSubmit={submit} aria-label="Find a train">
        <div className="boards">
          <div className="board">
            <label htmlFor="from">From</label>
            <input
              id="from"
              required
              list="station-codes"
              placeholder="NDLS"
              autoComplete="off"
              maxLength={5}
              value={form.from}
              onChange={(e) => setForm({ ...form, from: e.target.value })}
            />
            <span className="board-name">{nameOf(form.from)}</span>
          </div>
          <button
            type="button"
            className="button quiet swap"
            onClick={() => setForm({ ...form, from: form.to, to: form.from })}
            aria-label="Swap from and to"
          >
            ⇄
          </button>
          <div className="board">
            <label htmlFor="to">To</label>
            <input
              id="to"
              required
              list="station-codes"
              placeholder="BSB"
              autoComplete="off"
              maxLength={5}
              value={form.to}
              onChange={(e) => setForm({ ...form, to: e.target.value })}
            />
            <span className="board-name">{nameOf(form.to)}</span>
          </div>
        </div>
        <datalist id="station-codes">
          {stations.data?.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name}
            </option>
          ))}
        </datalist>
        <div className="row" style={{ marginBottom: 'var(--space-5)' }}>
          <label className="field">
            <span>Travel date (departure from your station)</span>
            <input
              type="date"
              required
              min={today}
              value={form.date}
              onChange={(e) => setForm({ ...form, date: e.target.value })}
            />
          </label>
          <button className="button" type="submit">
            Find trains
          </button>
        </div>
      </form>

      {query && (
        <section aria-live="polite" aria-busy={results.isFetching}>
          <h2>
            Trains from {nameOf(query.from) || query.from} to {nameOf(query.to) || query.to}
          </h2>
          <ErrorNote error={results.error} />
          {results.data?.length === 0 && (
            <p>
              No trains run between these stations on that date. Try another date, or check the
              station codes.
            </p>
          )}
          {results.data && results.data.length > 0 && (
            <Timetable results={results.data} date={query.date} />
          )}
        </section>
      )}
    </>
  );
}
