// Every error ends as plain words: ApiError JSON under /api, a short text page elsewhere. Stack
// traces go to the server's log only.
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { apiError, ERROR_STATUS, type ApiError } from '@river/shared';
import type { Logger } from '../log.js';
import { SessionError } from '../sessions/errors.js';

/** For a request body that is not what the API expects. */
export const UNREADABLE = 'The page sent something the server could not read. Please reload the page.';
const TOO_LONG = 'What was sent is too long. Please shorten your answers and try again.';

/** A request under /api that matches no route. */
export const apiNotFound: RequestHandler = (_req, res) => {
  res.status(ERROR_STATUS.not_found).json(apiError('not_found'));
};

/** A page or file that does not exist. */
export const pageNotFound: RequestHandler = (_req, res) => {
  res.status(404).type('text/plain').send('There is no page at this address. Please check the link.');
};

export function errorHandler(log: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, _next) => {
    const { status, body } = describe(error, log, `${req.method} ${req.path}`);
    if (res.headersSent) {
      res.end();
      return;
    }
    if (req.path.startsWith('/api')) res.status(status).json(body);
    else res.status(status).type('text/plain').send(status >= 500 ? body.message : 'This address cannot be shown. Please check the link.');
  };
}

function describe(error: unknown, log: Logger, where: string): { status: number; body: ApiError } {
  if (error instanceof SessionError) return { status: error.status, body: error.body };
  // Errors from express.json() carry a type and an HTTP status.
  const parsed = error as { type?: string; status?: number };
  if (parsed.type === 'entity.too.large') return { status: 413, body: apiError('invalid', { message: TOO_LONG }) };
  if (parsed.type === 'entity.parse.failed' || parsed.type === 'encoding.unsupported' || parsed.type === 'charset.unsupported') {
    return { status: 400, body: apiError('invalid', { message: UNREADABLE }) };
  }
  if (typeof parsed.status === 'number' && parsed.status >= 400 && parsed.status < 500) {
    return { status: parsed.status, body: apiError('invalid', { message: UNREADABLE }) };
  }
  log.error(`${where} failed`, error);
  return { status: 500, body: apiError('server') };
}
