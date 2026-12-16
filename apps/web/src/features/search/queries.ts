import { SearchResponse, Station } from '@railway/shared';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '../../lib/api.js';

const StationList = z.object({ stations: z.array(Station) });

export function useStations() {
  return useQuery({
    queryKey: ['stations'],
    queryFn: () => api('/v1/stations', { schema: StationList }),
    staleTime: 10 * 60_000,
    select: (d) => d.stations,
  });
}

export interface SearchParams {
  from: string;
  to: string;
  date: string;
}

export function useSearch(q: SearchParams | null) {
  return useQuery({
    queryKey: ['search', q],
    enabled: q !== null,
    queryFn: () =>
      api(
        `/v1/search?${new URLSearchParams({ from: q?.from ?? '', to: q?.to ?? '', date: q?.date ?? '' }).toString()}`,
        {
          schema: SearchResponse,
        },
      ),
    select: (d) => d.results,
    staleTime: 15_000,
  });
}
