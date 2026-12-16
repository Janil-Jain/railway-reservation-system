import { AppError, ConflictError, NotFoundError } from '../../platform/errors.js';
import type { DefinitionIssue } from './domain/train-definition.js';

export class StationExistsError extends ConflictError {
  constructor(code: string) {
    super('STATION_EXISTS', `Station ${code} already exists`, { stationCode: code });
  }
}

export class TrainExistsError extends ConflictError {
  constructor(number: string) {
    super('TRAIN_EXISTS', `Train ${number} already exists`, { trainNumber: number });
  }
}

export class InvalidTrainDefinitionError extends AppError {
  constructor(issues: DefinitionIssue[]) {
    super('INVALID_TRAIN_DEFINITION', 'The train definition is inconsistent', 400, { issues });
  }
}

export class UnknownStationError extends AppError {
  constructor(stationCodes: string[]) {
    super('UNKNOWN_STATION', `Unknown station(s): ${stationCodes.join(', ')}`, 400, {
      stationCodes,
    });
  }
}

export class InvalidScheduleError extends AppError {
  constructor(message: string) {
    super('INVALID_SCHEDULE', message, 400);
  }
}

export class TrainNotFoundError extends NotFoundError {
  constructor(number: string) {
    super('Train', { trainNumber: number });
  }
}

export class JourneyNotFoundError extends AppError {
  constructor() {
    super('JOURNEY_NOT_FOUND', 'This train run does not travel between these stations', 404);
  }
}

export class ClassNotOfferedError extends AppError {
  constructor(travelClass: string) {
    super('CLASS_NOT_OFFERED', `Class ${travelClass} is not offered on this train`, 400, {
      travelClass,
    });
  }
}

export class RunNotFoundError extends NotFoundError {
  constructor(trainRunId: number) {
    super('Train run', { trainRunId });
  }
}

export class RunAlreadyCancelledError extends ConflictError {
  constructor(trainRunId: number) {
    super('RUN_ALREADY_CANCELLED', 'This train run is already cancelled', { trainRunId });
  }
}
