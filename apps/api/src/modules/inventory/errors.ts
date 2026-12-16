import { ConflictError } from '../../platform/errors.js';

export class SeatsUnavailableError extends ConflictError {
  constructor(available: number) {
    super('SEATS_UNAVAILABLE', 'Not enough seats are available for this journey', { available });
  }
}
