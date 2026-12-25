// Errors a participant's request can end in. Each carries the ApiError the browser gets.
import { apiError, ERROR_STATUS, type ApiError, type ApiErrorCode } from '@river/shared';

export class SessionError extends Error {
  constructor(readonly body: ApiError) {
    super(body.message);
    this.name = 'SessionError';
  }

  get code(): ApiErrorCode {
    return this.body.error;
  }

  get status(): number {
    return ERROR_STATUS[this.body.error];
  }
}

export function fail(code: ApiErrorCode, extra: Parameters<typeof apiError>[1] = {}): SessionError {
  return new SessionError(apiError(code, extra));
}

export const NO_TAB_MESSAGE = 'The page did not say which tab it is open in. Please reload the page.';
