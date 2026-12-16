import { standardBerths, type CreateTrainRequest } from '@railway/shared';
import { describe, expect, it } from 'vitest';
import { validateTrainDefinition } from './train-definition.js';

const valid = (): CreateTrainRequest => ({
  number: '12951',
  name: 'Test Express',
  departureTime: '16:30',
  runsOn: [1, 3, 5],
  stops: [
    { stationCode: 'AAA', arrivalOffsetMin: null, departureOffsetMin: 0, distanceKm: 0 },
    { stationCode: 'BBB', arrivalOffsetMin: 120, departureOffsetMin: 125, distanceKm: 150 },
    { stationCode: 'CCC', arrivalOffsetMin: 300, departureOffsetMin: null, distanceKm: 400 },
  ],
  coaches: [{ coachCode: 'B1', travelClass: '3A', berths: standardBerths('3A') }],
  fares: [{ travelClass: '3A', baseMinor: 5000, perKmMinor: 150 }],
});

const issuesFor = (mutate: (t: CreateTrainRequest) => void) => {
  const t = valid();
  mutate(t);
  return validateTrainDefinition(t);
};

describe('validateTrainDefinition', () => {
  it('accepts a consistent definition', () => {
    expect(validateTrainDefinition(valid())).toEqual([]);
  });

  it.each<[string, (t: CreateTrainRequest) => void, string]>([
    ['origin with an arrival time', (t) => (t.stops[0]!.arrivalOffsetMin = 5), 'stops[0]'],
    ['origin not departing at offset 0', (t) => (t.stops[0]!.departureOffsetMin = 10), 'stops[0]'],
    ['destination with a departure', (t) => (t.stops[2]!.departureOffsetMin = 310), 'stops[2]'],
    [
      'intermediate stop without departure',
      (t) => (t.stops[1]!.departureOffsetMin = null),
      'stops[1]',
    ],
    ['departure before arrival', (t) => (t.stops[1]!.departureOffsetMin = 100), 'stops[1]'],
    ['time going backwards', (t) => (t.stops[2]!.arrivalOffsetMin = 110), 'stops[2]'],
    ['origin distance not zero', (t) => (t.stops[0]!.distanceKm = 3), 'stops[0]'],
    ['distance not increasing', (t) => (t.stops[2]!.distanceKm = 150), 'stops[2]'],
    ['repeated station', (t) => (t.stops[2]!.stationCode = 'AAA'), 'stops[2]'],
    ['duplicate coach code', (t) => t.coaches.push({ ...t.coaches[0]! }), 'coaches[1]'],
    [
      'duplicate berth number',
      (t) => (t.coaches[0]!.berths[1] = { number: 1, type: 'LOWER' }),
      'coaches[0]',
    ],
    [
      'class without a fare',
      (t) => t.coaches.push({ coachCode: 'S1', travelClass: 'SL', berths: standardBerths('SL') }),
      'fares',
    ],
    [
      'fare for a class with no coach',
      (t) => t.fares.push({ travelClass: '1A', baseMinor: 1, perKmMinor: 1 }),
      'fares',
    ],
    ['duplicate fare', (t) => t.fares.push({ ...t.fares[0]! }), 'fares'],
    ['duplicate weekday', (t) => t.runsOn.push(1), 'runsOn'],
  ])('rejects %s', (_name, mutate, path) => {
    const issues = issuesFor(mutate);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.map((i) => i.path)).toContain(path);
  });
});
