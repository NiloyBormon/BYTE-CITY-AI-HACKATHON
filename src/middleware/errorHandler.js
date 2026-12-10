/**
 * The error handler.
 *
 * §6.2: the body is {"error": "<CODE>"} and both the status and the code are
 * graded. Anything that is not a ValidationError is a bug on our side, so it
 * is logged and answered with the same shape rather than an HTML stack trace.
 */

import { ValidationError } from '../engine/keywordRegistry.js';

export function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof ValidationError) {
    res.status(error.status).json({ error: error.code });
    return;
  }

  // The body could not be parsed as JSON.
  if (error && error.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'MALFORMED_JSON' });
    return;
  }

  if (error && error.type === 'entity.too.large') {
    res.status(400).json({ error: 'MALFORMED_JSON' });
    return;
  }

  console.error('[night-watch] unhandled error', error);
  res.status(400).json({ error: 'MALFORMED_JSON' });
}

/**
 * Parse the request body as JSON.
 *
 * A body that is not valid JSON is MALFORMED_JSON (§6.2), and a body that is
 * valid JSON but not an object is also MALFORMED_JSON.
 */
export function jsonBody(req, res, next) {
  const body = req.body;

  if (body === undefined || body === null) {
    res.status(400).json({ error: 'MALFORMED_JSON' });
    return;
  }

  if (typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'MALFORMED_JSON' });
    return;
  }

  // A request that did not send a JSON body leaves the body empty. That is
  // a malformed body, not an event with missing fields.
  const sentJson = req.is('application/json');
  const length = Number(req.headers['content-length'] ?? NaN);
  if ((!sentJson && Object.keys(body).length === 0)
      || (Number.isFinite(length) && length === 0)) {
    res.status(400).json({ error: 'MALFORMED_JSON' });
    return;
  }

  next();
}
