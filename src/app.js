/**
 * The Express application.
 *
 * Two endpoints (§3.1):
 *   GET  /health  -> 200 {"status": "ok"}
 *   POST /decide  -> one event in, one decision out, within 8 s
 */

import express from 'express';

import { SessionManager } from './session/sessionManager.js';
import { errorHandler, jsonBody } from './middleware/errorHandler.js';
import { MAX_BODY_BYTES, REQUEST_TIMEOUT_MS } from './config.js';

export function createApp() {
  const app = express();
  const manager = new SessionManager();

  app.disable('x-powered-by');
  // Render terminates TLS and forwards the request with X-Forwarded-Proto.
  // Trusting the proxy makes req.protocol and req.ip reflect the original
  // client, not the load balancer.
  app.set('trust proxy', true);
  app.use(express.json({ limit: MAX_BODY_BYTES, strict: false }));

  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  // A request that takes too long is answered inside the 8 s budget rather
  // than left hanging (§3.2). The timer is installed before the route so it
  // covers the handler, not just the untouched requests.
  app.use('/decide', (req, res, next) => {
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        res.status(400).json({ error: 'INVALID_FIELD' });
      }
    }, REQUEST_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    res.on('finish', () => clearTimeout(timer));
    res.on('close', () => clearTimeout(timer));
    next();
  });

  app.post('/decide', jsonBody, async (req, res, next) => {
    try {
      const result = await manager.handle(req.body, req.body);
      res.status(result.status).json(result.body);
    } catch (error) {
      next(error);
    }
  });

  // A request to an unknown route answers with the same JSON error shape
  // as every other error, not Express's default HTML page.
  app.use((req, res) => {
    res.status(404).json({ error: 'NOT_FOUND' });
  });

  app.use(errorHandler);

  app.locals.manager = manager;
  app.locals.createApp = createApp;

  return app;
}

export default createApp;
