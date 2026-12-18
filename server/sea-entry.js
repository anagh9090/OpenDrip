/* Entry point bundled into the single executable by scripts/build-sea.mjs.
 * The web assets (public/**) are embedded via the virtual:embedded-assets
 * module and registered before the CLI starts. */

import './quiet-warnings.js';
import { setEmbeddedAssets } from './assets.js';
import { EMBEDDED_ASSETS } from 'virtual:embedded-assets';
import { runCli } from './cli.js';

globalThis.__OPENDRIP_SEA__ = true;
setEmbeddedAssets(EMBEDDED_ASSETS);
runCli(process.argv.slice(2));
