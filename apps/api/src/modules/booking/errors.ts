import { AppError, ConflictError, NotFoundError } from '../../platform/errors.js';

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

export class BookingNotCancellableError extends ConflictError {
  constructor(bookingStatus: string) {
    super('BOOKING_NOT_CANCELLABLE', `A ${bookingStatus} booking cannot be cancelled`, {
      bookingStatus,
    });
  }
}

export class AlreadyDepartedError extends ConflictError {
  constructor() {
    super('ALREADY_DEPARTED', 'The train has already left the boarding station');
  }
}

export class UnknownPassengerError extends AppError {
  constructor(passengerIds: string[]) {
    super('UNKNOWN_PASSENGER', 'Passenger is not on this booking', 400, { passengerIds });
  }
}

export class PassengerNotActiveError extends ConflictError {
  constructor(passengerIds: string[]) {
    super('PASSENGER_NOT_ACTIVE', 'Passenger is already cancelled', { passengerIds });
  }
}
