#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, ROOT_DIR } from './config.js';
import { createApp } from './app.js';

// Load .env if present (Node >= 20.12 has process.loadEnvFile built in).
const envPath = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
  } catch (err) {
    console.warn(`[opendrip] Could not read .env: ${err.message}`);
  }
}

const config = loadConfig(process.env);
const app = createApp({ config });

app.server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[opendrip] Port ${config.port} is already in use. Set PORT to a free port and try again.`);
  } else {
    console.error('[opendrip] Server error:', err);
  }
  process.exit(1);
});

app.server.listen(config.port, config.host, () => {
  const shownHost = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
  console.log('');
  console.log('  OpenDrip is dripping.');
  console.log(`  → App:      http://${shownHost}:${config.port}/app`);
  console.log(`  → Homepage: http://${shownHost}:${config.port}/`);
  console.log(`  → Data:     ${config.dataDir}`);
  console.log(`  → Google:   ${app.google.isConfigured() ? (app.google.isConnected() ? `connected (${app.google.status().email || 'account'})` : 'configured — connect in Settings') : 'not configured (local docs work out of the box)'}`);
  console.log('');
  app.engine.start();
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[opendrip] ${signal} received, shutting down…`);
  app.engine.stopTimer();
  app.server.close(() => {
    app.store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
