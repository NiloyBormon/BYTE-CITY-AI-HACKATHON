/**
 * The server entry point.
 *
 * Run: node src/server.js
 */

import { createApp } from './app.js';

const PORT = Number.parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const app = createApp();

const server = app.listen(PORT, HOST, () => {
  console.log(`[night-watch] listening on http://${HOST}:${PORT}`);
  console.log('[night-watch] GET /health, POST /decide');
});

const shutdown = (signal) => {
  console.log(`[night-watch] ${signal} received, shutting down`);
  server.close(() => process.exit(0));
  // Do not wait forever for lingering keep-alive sockets.
  setTimeout(() => process.exit(0), 5000).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

export default server;
