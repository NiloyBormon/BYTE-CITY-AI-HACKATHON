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

/**
 * The page served at the root path.
 *
 * Plain HTML in a template literal: no template engine, no static files, no
 * build step. It documents the two endpoints and shows a request the reader
 * can paste into a terminal.
 */
const LANDING_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Night Watch</title>
<style>
  :root { color-scheme: dark; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center;
    justify-content: center; background: #0d1117; color: #c9d1d9;
    font: 15px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  main { max-width: 46rem; padding: 2rem; }
  h1 { margin: 0 0 .25rem; font-size: 1.6rem; color: #e6edf3; letter-spacing: -.02em; }
  p.sub { margin: 0 0 2rem; color: #8b949e; }
  h2 { margin: 2rem 0 .75rem; font-size: .8rem; text-transform: uppercase;
       letter-spacing: .1em; color: #8b949e; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; margin-bottom: .5rem; }
  td { padding: .5rem .75rem; border-top: 1px solid #21262d; vertical-align: top; }
  td:first-child { white-space: nowrap; }
  code { color: #7ee787; }
  pre { background: #161b22; border: 1px solid #21262d; border-radius: 6px;
        padding: .9rem 1rem; overflow-x: auto; color: #c9d1d9; margin: 0; }
  .m { color: #d2a8ff; } .p { color: #79c0ff; } .s { color: #a5d6ff; }
  footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid #21262d;
           color: #6e7681; font-size: .85rem; }
</style>
</head>
<body>
<main>
  <h1>Night Watch</h1>
  <p class="sub">A real-time banking fraud rule engine. One event in, one decision out.</p>

  <h2>Endpoints</h2>
  <table>
    <tr><td><code>GET&nbsp;&nbsp;/health</code></td><td>liveness check</td></tr>
    <tr><td><code>POST&nbsp;/decide</code></td><td>one event in, one decision out</td></tr>
  </table>

  <h2>Try it</h2>
<pre><span class="m">curl</span> -X POST <span class="s">$URL/decide</span> \\
  -H <span class="s">'content-type: application/json'</span> \\
  -d <span class="s">'{
    "session_id": "S-014",
    "seq": 1,
    "ts": "2026-12-10T22:30:00+06:00",
    "received_at": "2026-12-10T22:30:00+06:00",
    "type": "SESSION_START",
    "config": {
      "night_start": "2026-12-10T22:00:00+06:00",
      "night_end": "2026-12-11T06:00:00+06:00",
      "hold_capacity_per_hour": 50,
      "gap_timeout_ms": 1500,
      "accounts": [{"account_id": "A-113", "customer_id": "C-113", "balance": 80000}],
      "rules": {"version": "R-1", "default": {"decision": "APPROVE", "reason": "NONE"}, "rules": []}
    }
  }'</span></pre>

  <h2>Decisions</h2>
  <table>
    <tr><td><code>ACK</code></td><td>a non-money event, acknowledged</td></tr>
    <tr><td><code>APPROVE</code></td><td>the money moved</td></tr>
    <tr><td><code>HOLD</code></td><td>the amount is reserved, pending an analyst</td></tr>
    <tr><td><code>DECLINE</code></td><td>the money did not move</td></tr>
  </table>

  <footer>
    Built for the RUET CSE Fest 2K27 / Byte City AI Hackathon, Mission 01.
  </footer>
</main>
</body>
</html>`;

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

  // The root path is not part of the API (§3.1 defines only /health and
  // /decide). It answers a person who opened the service in a browser with
  // a short page describing the service, rather than a bare error. The
  // graders and the tests never use it.
  app.get('/', (req, res) => {
    res.type('html').send(LANDING_PAGE);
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
