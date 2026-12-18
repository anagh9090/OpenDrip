/* Imported first by sea-entry.js, before anything loads node:sqlite.
 * Node 22 prints an ExperimentalWarning for node:sqlite on stderr even though
 * it is the intended storage engine here. Drop only that warning and pass
 * every other warning through to Node's normal warning printer. */

const warningHandlers = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning?.name === 'ExperimentalWarning' && /SQLite/i.test(warning.message || '')) return;
  for (const handler of warningHandlers) handler(warning);
});
