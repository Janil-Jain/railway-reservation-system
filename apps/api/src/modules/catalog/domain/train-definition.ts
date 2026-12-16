import type { CreateTrainRequest } from '@railway/shared';

export interface DefinitionIssue {
  path: string;
  message: string;
}

/**
 * Cross-field rules zod can't express. Pure, so every rule has a table-driven unit test.
 * Returns all issues (not just the first) so admins can fix a definition in one pass.
 */
export function validateTrainDefinition(t: CreateTrainRequest): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });

  if (new Set(t.runsOn).size !== t.runsOn.length) add('runsOn', 'weekdays must be unique');

  const last = t.stops.length - 1;
  const seen = new Set<string>();
  let prevTime = -1;
  let prevDistance = -1;
  t.stops.forEach((s, i) => {
    const path = `stops[${i}]`;
    if (seen.has(s.stationCode)) add(path, `station ${s.stationCode} appears twice`);
    seen.add(s.stationCode);

    if (i === 0) {
      if (s.arrivalOffsetMin !== null) add(path, 'origin has no arrival time');
      if (s.departureOffsetMin !== 0) add(path, 'origin departs at offset 0');
      if (s.distanceKm !== 0) add(path, 'origin distance is 0');
    } else if (i === last) {
      if (s.departureOffsetMin !== null) add(path, 'destination has no departure time');
      if (s.arrivalOffsetMin === null) add(path, 'destination needs an arrival time');
    } else if (s.arrivalOffsetMin === null || s.departureOffsetMin === null) {
      add(path, 'intermediate stops need arrival and departure times');
    }

    if (s.arrivalOffsetMin !== null && s.arrivalOffsetMin <= prevTime) {
      add(path, 'arrival must be after the previous departure');
    }
    if (s.arrivalOffsetMin !== null && s.departureOffsetMin !== null) {
      if (s.departureOffsetMin < s.arrivalOffsetMin) add(path, 'departure before arrival');
    }
    prevTime = s.departureOffsetMin ?? s.arrivalOffsetMin ?? prevTime;

    if (i > 0 && s.distanceKm <= prevDistance) add(path, 'distance must increase along the route');
    prevDistance = s.distanceKm;
  });

  const coachCodes = new Set<string>();
  t.coaches.forEach((c, i) => {
    const path = `coaches[${i}]`;
    if (coachCodes.has(c.coachCode)) add(path, `coach ${c.coachCode} appears twice`);
    coachCodes.add(c.coachCode);
    if (new Set(c.berths.map((b) => b.number)).size !== c.berths.length) {
      add(path, 'berth numbers must be unique within a coach');
    }
  });

  const coachClasses = new Set(t.coaches.map((c) => c.travelClass));
  const fareClasses = t.fares.map((f) => f.travelClass);
  if (new Set(fareClasses).size !== fareClasses.length) add('fares', 'one fare rule per class');
  for (const cls of coachClasses) {
    if (!fareClasses.includes(cls)) add('fares', `no fare for class ${cls}`);
  }
  for (const cls of fareClasses) {
    if (!coachClasses.has(cls)) add('fares', `fare for class ${cls} but no coach of that class`);
  }
  return issues;
}
