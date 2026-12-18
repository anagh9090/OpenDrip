#!/usr/bin/env node
// Source entry point. The full CLI lives in ./cli.js; the version check runs
// first so older Node versions get a friendly message instead of an import error.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(
    `\n  OpenDrip needs Node.js 22.13 or newer (you have ${process.version}).\n` +
      '  Upgrade Node.js, or download a single-file executable instead.\n',
  );
  process.exit(1);
}

const { runCli } = await import('./cli.js');
runCli(process.argv.slice(2));
