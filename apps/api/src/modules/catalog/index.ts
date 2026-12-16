/**
 * catalog — public API. Stations, trains, schedules, fares, train runs, search.
 * Seat provisioning is injected (RunSeatProvisioner) so catalog does not depend on inventory.
 */
export { catalogRoutes, type CatalogDeps } from './routes.js';
export {
  createStation,
  createTrain,
  resolveJourney,
  scheduleRuns,
  type AvailabilityProvider,
  type Journey,
  type RunSeatProvisioner,
} from './service.js';
