import { ConflictError, NotFoundError } from '../../platform/errors.js';

export class BookingClosedError extends ConflictError {
  constructor() {
    super('BOOKING_CLOSED', 'Booking is not open for this train run (not yet open, or departed)');
  }
}

export class BookingNotFoundError extends NotFoundError {
  constructor() {
    super('Booking');
  }
}
