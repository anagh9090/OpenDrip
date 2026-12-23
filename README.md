# OpenDrip

**Free & open-source paced writing for Google Docs and local documents.** Paste a draft, pick a duration, and OpenDrip gradually types it in — with natural rhythm, typos that get fixed, an end-of-session revision sweep, a work window, and a live preview with a scrubbable version-history timeline.

OpenDrip is a self-hosted, MIT-licensed alternative to [Dripwriter](https://www.dripwriter.com). It has **zero npm dependencies**, runs as a single Node.js process — or a **single-file executable** for Linux, macOS and Windows — with a single SQLite file, and needs no accounts, no telemetry and no paid APIs.

- **Runs on your server, not in a browser tab.** Close the laptop, switch apps, go to class — the drip keeps going.
- **Google Docs or local docs.** Connect a Google account with OAuth to create or continue Google Docs, or use the built-in local documents with zero setup.
- **Human-paced rhythm.** Bursts of words, small beats inside sentences, longer breaths between paragraphs, and occasional thinking pauses — all fitted to the duration you pick.
- **Word-by-word mode.** One word at a time for a slower, more deliberate feel.
- **Typos & fixes.** Plausible slips get backspaced and corrected a beat later. Your final text is always exactly your draft.
- **End-of-session revision sweep.** After the last word lands, OpenDrip re-reads a few spots — deleting and retyping words (sometimes with a quick typo).
- **Pause, resume, stop, finish now.** Pause mid-drip and pick up exactly where you left off — or finish instantly if you change your mind.
- **Schedule a start time.** Pick a date and time in the composer; the drip starts itself (or press **Start now** early).
- **Work window.** Only write during certain hours in your timezone (e.g. 09:00–23:00). A 6-hour drip started at 9 PM continues the next morning; only time inside the window counts.
- **Live preview & timelapse.** Watch the document grow, scrub through the version history, replay it as a timelapse, or jump back to live.
- **Durations from 1 minute to 30 days**, custom values included, with unlimited simultaneous drips.
- **Every language and emoji.** Drafts can use any script — Hindi, Arabic, Chinese, Japanese, Cyrillic, Greek and more — alongside emoji, flags, symbols and combining accents. Characters are counted the way people read them: a family emoji, a flag or an accented letter is one character. Typos and revision sweeps follow each script's letters and never split a character cluster.
- **No character limit.** There is no OpenDrip cap on draft length: paste or import book-length drafts (single requests up to 32 MB, imported files up to 12 MB). Huge drafts are batched into proportionally larger typing chunks so plans stay quick.
- **Quality-of-life extras Dripwriter lacks:** draft autosave, sample draft, file import/drag-drop, re-drip, search, keyboard shortcuts, browser notifications, copy/export draft, and an in-app guide.

---

## Run the single-file executable (no install)

Every tagged release (`v*`) is built by GitHub Actions into one self-contained executable per platform — Node.js and the web dashboard are embedded, so **nothing needs to be installed**:

| Platform | File |
| --- | --- |
| Linux x64 | `opendrip-linux-x64` |
| macOS (Apple Silicon) | `opendrip-macos-arm64` |
| macOS (Intel) | `opendrip-macos-x64` |
| Windows x64 | `opendrip-windows-x64.exe` |

Download the file for your system from the repository's **Releases** page (workflow runs also expose them as build artifacts), then:

```bash
# macOS / Linux
chmod +x opendrip-macos-arm64
./opendrip-macos-arm64

# Windows (PowerShell or cmd)
.\opendrip-windows-x64.exe
```

That's the whole setup. On first run OpenDrip prints a short **what / when / why / how** guide, starts the server, and opens the dashboard in your browser (http://localhost:8787/app). If port 8787 is busy it finds the next free port automatically. If an OpenDrip instance with the same data folder is already running there, it just opens that one (with a different data folder it asks you to choose another port). If you download the binary with a browser on macOS, Gatekeeper may ask you to confirm once — or run `xattr -d com.apple.quarantine ./opendrip-macos-arm64`.

> Running from source? The executable is optional — see [Quick start](#quick-start-from-source).

### Command line

```text
opendrip                 Start OpenDrip (default command)
opendrip guide           What OpenDrip is, when to use it, how it works
opendrip demo            Start OpenDrip and create a sample drip to watch
opendrip doctor          Check your setup (port, data folder, Node, Google config)
opendrip open            Open the dashboard of a running instance
opendrip version         Print the version and platform
opendrip help            Show all commands and flags
```

| Flag | Description |
| --- | --- |
| `--port`, `-p <n>` | Port to listen on (default `8787`). When set explicitly (flag or `PORT`), fails instead of auto-incrementing if another app holds the port. |
| `--host <addr>` | Interface to bind (default `127.0.0.1`). |
| `--data-dir <path>` | Folder for `opendrip.db` (default: OS user-data folder in binary mode, `./data` from source). |
| `--no-open` | Do not open a browser. Also respected via `OPENDRIP_NO_OPEN=1`. |
| `--quiet`, `-q` | Print less on startup. |
| `--help`, `-h` / `--version`, `-v` | Show help / version. |

Colored output is disabled automatically when piped, or with `NO_COLOR=1`. Press `Ctrl+C` to stop the server cleanly.

**Where does the executable keep my data?** Without `--data-dir` or `OPENDRIP_DATA_DIR`, it uses your OS user-data folder: `~/.local/share/opendrip` on Linux (`$XDG_DATA_HOME/opendrip`), `~/Library/Application Support/OpenDrip` on macOS, `%APPDATA%\OpenDrip` on Windows. Settings → Server shows the exact path. A `.env` file is loaded automatically from the current folder, the executable's folder, or the data folder. Only one OpenDrip process can use a data folder at a time (it holds an `opendrip.lock` file); a second process on another port is told to use the running instance or a different folder.

---

## Quick start from source

Requirements: **Node.js 22.13 or newer** (Node 24 LTS recommended). Nothing else — there is nothing to `npm install` to run the app.

```bash
git clone <your-fork-or-this-repo> OpenDrip
cd OpenDrip
npm start
```

Then open **http://localhost:8787/app**. The landing page is at http://localhost:8787/.

The source entrypoint shares the same CLI: `npm start -- --port 9000 --no-open`, `node server/index.js guide`, `node server/index.js doctor`, and so on. Without any configuration, drips write into local documents stored in `./data/opendrip.db`. To use Google Docs, see [Connect Google Docs](#connect-google-docs).

### Run with Docker

```bash
docker compose up -d --build
```

Open http://localhost:8787/app. Data persists in the `opendrip-data` volume; Google credentials can be placed in a `.env` file next to `docker-compose.yml` (Compose reads it automatically). The container binds to `127.0.0.1:8787` on the host by default — see [Exposing OpenDrip to a network](#exposing-opendrip-to-a-network).

Or without Compose:

```bash
docker build -t opendrip .
docker run -d --name opendrip -p 127.0.0.1:8787:8787 -v opendrip-data:/data opendrip
```

---

## Connect Google Docs

Google integration is optional and free — it uses Google's OAuth 2.0 and Docs API with your own Google Cloud project. You only need to do this once.

1. Go to [console.cloud.google.com](https://console.cloud.google.com/) and create (or pick) a project.
2. Under **APIs & Services → Library**, search for **Google Docs API** and click **Enable**.
3. Under **APIs & Services → OAuth consent screen**, configure the consent screen. **External** is fine: add your own Google account as a **test user**. (While the app is in *Testing* mode, Google expires refresh tokens after 7 days — reconnect in Settings, or publish the app to *In production* for long-lived tokens.)
4. Under **APIs & Services → Credentials**, click **Create credentials → OAuth client ID**, choose **Web application**, and add this **Authorized redirect URI**:

   ```
   http://localhost:8787/api/auth/google/callback
   ```

   If you run OpenDrip on another host or port, use that origin instead — the exact URI OpenDrip expects is shown in **Settings → Google Docs** and in `.env.example`.
5. Copy `.env.example` to `.env` and fill in your client ID and secret:

   ```dotenv
   GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=your-client-secret
   BASE_URL=http://localhost:8787
   ```

6. Restart OpenDrip (`npm start`), open **Settings → Google Docs**, and click **Connect Google account**. Approve the consent screen (if Google warns that the app isn't verified, choose *Advanced → Go to …* — it's your own OAuth client).

OpenDrip requests only two scopes:

- `https://www.googleapis.com/auth/documents` — to create and edit Google Docs on your behalf
- `https://www.googleapis.com/auth/userinfo.email` — to show which account is connected

Tokens are stored in your local SQLite database and refreshed automatically. **Disconnect** in Settings deletes them immediately.

---

## Configuration

Everything is optional. Copy `.env.example` to `.env` (loaded automatically on startup) or set environment variables directly.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port. |
| `HOST` | `127.0.0.1` | Interface to bind. Keep it on loopback unless you put an authenticating proxy in front. |
| `BASE_URL` | `http://localhost:8787` | Public origin of your instance. Used to build the Google OAuth redirect URI. |
| `OPENDRIP_DATA_DIR` | `./data` (source) · OS user-data folder (binary) | Directory holding `opendrip.db` (SQLite, mode `0600`) and its lock file. |
| `GOOGLE_CLIENT_ID` | — | Google OAuth client ID. Enables the Google Docs options when set with the secret. |
| `GOOGLE_CLIENT_SECRET` | — | Google OAuth client secret. |
| `GOOGLE_REDIRECT_URI` | `${BASE_URL}/api/auth/google/callback` | Override only if your callback URL differs from the default. |

Docker Compose overrides `HOST` to `0.0.0.0` and `OPENDRIP_DATA_DIR` to `/data` inside the container.

Command-line flags (`--port`, `--host`, `--data-dir`) override the environment for that run. A `.env` file is loaded from the current directory, the executable's directory (binary mode) or the project root (source mode), and the data directory. Values already set in your shell win; among `.env` files, the current directory wins, then the executable/project folder, then the data folder. An invalid `PORT` (anything other than a whole number from 1 to 65535) stops startup with a clear error.

---

## Using OpenDrip

### Composer

1. **Paste your draft** (any language, emoji included — there is no character cap), drag in a `.txt` / `.md` file, or click **Import file**. **Try a sample** loads a demo draft. Drafts are autosaved in this browser and restored if you close the tab — with a notice letting you keep or discard them (drafts too large for browser storage simply skip autosave and say so). Replacing or clearing the draft shows an **Undo** toast that brings the previous text back. Title is optional — it defaults to the first line (or the imported filename).
2. **Pick a duration** from the presets (30 minutes to 7 days) or choose **Custom…** for anything from 1 minute to 30 days.
3. **Choose where it lands:**
   - *New local doc* — a fresh document inside OpenDrip.
   - *Existing local doc* — continue one of your local documents (the drip appends after a paragraph break).
   - *New Google Doc* — creates a Doc in your Google Drive and writes into it.
   - *Existing Google Doc* — paste a Docs link (or document ID); the drip continues after the existing text.
4. **Rhythm:** toggle word-by-word typing, typos & fixes, and the end-of-session revision sweep.
5. Optionally enable a **work window** (start time, end time and timezone).
6. Optionally enable **Schedule for later** and pick a start date and time, or use a quick pick (**In 1 hour**, **Tomorrow, 9:00**, **Next Monday, 9:00**) — the drip stays *Scheduled* until then and starts automatically, or you can press **Start now** on its page.
7. Press **Start dripping** (or **Schedule drip**). The preview panel on the right updates live with word count, pace and estimated finish time (including the scheduled start when enabled). Your duration, rhythm and work-window choices are remembered in this browser; **Reset setup** restores the defaults.

### Drips

The **Drips** tab lists every drip with its status, progress, timing and quick actions (pause, resume, finish now, start now/cancel, stop, delete). Filters split them into All / Active / Completed / Stopped; **Active** includes running, paused and scheduled drips. Use the search box (or press `/`) to filter by title or document name. The tab badge and browser tab title show how many drips are active.

### Drip detail

Click any drip to open its detail view:

- **Paper preview** — the target document as it grows (or as it looked at any point in history). New text flashes briefly; a caret shows where writing is.
- **Timelapse** — play the whole drip back, drag the slider, or click any version-history entry to jump to that moment. **Jump to live** returns to the present. `←` / `→` step through bursts, `Space` plays or pauses and `L` jumps to live; the address bar updates to `#drip/<id>/step/<n>` as you scrub, so a bookmark reopens that exact step.
- **Version history** — writing bursts grouped by time, typo → fix pairs (`"teh" → "the"`), revision sweeps, pauses, resumes and completion, each with a timestamp.
- **Stats and details** — words, progress, pace, estimated finish, work window, rhythm and options.
- **Actions** — pause/resume, **Finish now** (writes every remaining step immediately; the final document is identical to letting it run), stop, **Start now** / **Cancel** for scheduled drips, **Re-drip** (loads the draft and settings back into the composer), **Copy draft**, and **Export .txt**.

While a drip is running the page polls incrementally (`?after=<lastEventId>`) and stops polling once the drip completes or is stopped. A banner tells you if the drip is scheduled, waiting outside its work window, paused, errored (with a **Resume** button) or completed.

### Documents

The **Documents** tab lists local documents with word counts and snippets, with a search box that filters by title or text. Open one in a paper dialog to read it, copy its text, rename it (the new name shows on drips writing into it too), export it as a `.txt` file or delete it. Create a blank document from the same tab. A document that an active or scheduled drip is writing into cannot be deleted until the drip stops or finishes.

### Settings

Shows the Google connection state (with copy-paste setup steps and your redirect URI when not configured), server stats with the actual runtime and database path, a **Browser notifications** toggle (get notified when a drip finishes or errors), and the ethical-use note. The `?` button in the top bar (or pressing `?`) opens the full in-app guide covering what OpenDrip is, when and why to use it, and how it works.

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `g` then `c` / `d` / `o` / `s` | Go to Composer / Drips / Documents / Settings |
| `n` | New drip (focus the draft box) |
| `/` | Search drips or documents |
| `←` / `→` | Step through a drip's timelapse |
| `Space` | Play or pause the timelapse |
| `L` | Jump the timelapse to live |
| `Ctrl`/`⌘` + `Enter` | Start the drip from the composer |
| `?` | Open the guide & shortcuts dialog |
| `Esc` | Close dialogs |

Shortcuts are ignored while typing in a field.

---

## How it works

```
public/                     No-build frontend
  index.html                Marketing site (served at /)
  app.html, app.js          Dashboard SPA (hash routes: #composer, #drips, #drip/<id>, #documents, #settings)
  js/shared.js              Formatting, replay, timeline grouping helpers
  js/site.js                Marketing site interactions (command palette, copy buttons, measured type, scroll scenes, reveals, app-link probe)
  css/                      base.css (tokens), site.css (marketing site), app.css
  fonts/                    Self-hosted Red Hat Display + Red Hat Text (SIL Open Font License)

server/
  index.js                  Source entry point: Node version check, then runs the CLI
  cli.js                    Friendly CLI: start, guide, demo, doctor, open, version, help; browser opener, port fallback
  sea-entry.js              Entry bundled into the single-file executable (embedded assets + CLI)
  assets.js                 Embedded asset store used by the executable (falls back to disk in source mode)
  sample.js                 Sample draft used by "Try a sample" and `opendrip demo`
  config.js                 Environment → config, SEA-safe paths, default data folder, version
  app.js                    HTTP API, OAuth callbacks, static/embedded files, security headers / CSP
  engine.js                 Drip lifecycle, 250 ms tick loop, scheduled starts, finish-now, local & Google step application
  planner.js                Deterministic drip planner (pure function)
  workclock.js              Work-window math using Intl timezones (DST-safe)
  google.js                 OAuth2 + Google Docs API client (create, read, batchUpdate)
  db.js                     SQLite storage (node:sqlite) — documents, drips, events, google_account
  util.js                   Small helpers (errors, IDs, word count, newline normalization)

scripts/
  build-sea.mjs             Bundles server + public assets and injects a Node SEA into a single executable
  smoke-binary.mjs          End-to-end smoke test for a built executable

.github/workflows/build.yml CI: tests on Node 22/24, builds Linux/macOS/Windows executables, releases on tags

test/                       node:test suites (planner, work clock, engine, API)
```

### The planner

`planDrip()` turns a draft and a duration into an ordered list of steps over **active writing time**: `{ a, op: 'insert' | 'delete', at, text | len, kind, wordsAfter }`. Given the same seed and inputs it is deterministic. Each step is one of:

- `text` — type the next word or chunk (chunk sizes follow a natural rhythm; word-by-word mode uses single words).
- `typo` → `backspace` → `fix` — insert a plausible slip, delete it, and type the correct word.
- `revise-delete` → (`revise-typo` → `revise-backspace`) → `revise-insert` — the end-of-session revision sweep removes and retypes a few words near the end.
- A leading prefix when continuing an existing document: `\n` if the document already ends with a newline, otherwise `\n\n`.

Replaying every operation against the base document yields **exactly** the original draft (or base + prefix + draft for existing documents). Typos and revisions are net-zero by construction.

### The engine

A single 250 ms interval ticks running drips (and starts scheduled drips whose time has come). For each drip the engine computes the elapsed wall-clock delta since the previous tick, and:

- advances `active_ms` only when the drip is `running` **and** the current time is inside its work window,
- discards deltas larger than 10 seconds (server was down or asleep — downtime is never counted as writing),
- refreshes `last_tick_at` even outside the work window so that writing starts immediately when the window opens,
- applies at most 3 planned steps per tick whose `a` timestamp has been reached, writing to the local document or issuing a Google Docs `batchUpdate`,
- records an event for every operation, plus lifecycle events (`paused`, `resumed`, `stopped`, `error`, `completed`, `warning`).

The active clock is persisted, so drips survive restarts and pause/resume is exact. When a Google drip finishes, OpenDrip re-reads the document and adds a `warning` event if the final text doesn't match the draft.

### Data

SQLite at `opendrip.db` inside the data folder — `./data` from source, the OS user-data folder for the single-file executable, or wherever `OPENDRIP_DATA_DIR` / `--data-dir` points (WAL mode, file permissions `0600`):

| Table | Contents |
| --- | --- |
| `documents` | Local documents (title, content, timestamps). |
| `drips` | Drip configuration, plan, target, progress and active clock. |
| `events` | Every operation and lifecycle event — the source for preview replay, version history and timelapse. |
| `google_account` | OAuth tokens (access, refresh, expiry, email). |
| `settings` | Reserved key/value settings. |

### HTTP API

All endpoints are JSON under `/api/` and are used by the dashboard itself.

| Method & path | Purpose |
| --- | --- |
| `GET /api/status` | Server info, runtime (`binary`/`node`), data folder, sample draft, Google connection state, limits, presets, defaults, stats. |
| `GET /api/auth/google` | Start Google OAuth (redirects to Google). |
| `GET /api/auth/google/callback` | OAuth callback; redirects back to `/app?google=…`. |
| `POST /api/auth/google/disconnect` | Delete stored Google tokens. |
| `POST /api/google/resolve` | Validate a Google Docs link/ID and return its title. |
| `GET /api/docs` · `POST /api/docs` | List / create local documents. |
| `GET /api/docs/:id` · `DELETE /api/docs/:id` | Read / delete a local document. |
| `GET /api/docs/:id/export` | Download the document as `.txt`. |
| `GET /api/drips` · `POST /api/drips` | List drip summaries / start a drip. Pass `startAt` (epoch ms, up to a year ahead) to schedule it instead. |
| `GET /api/drips/:id?after=<eventId>` | Drip detail with incremental events (`baseContent` and `text` on the initial fetch). |
| `DELETE /api/drips/:id` | Delete a completed, stopped or errored drip. |
| `POST /api/drips/:id/pause` · `resume` · `stop` · `finish` | Lifecycle actions. `finish` applies every remaining step immediately and completes the drip. |
| `POST /api/drips/:id/start-now` | Start a scheduled drip immediately. |

Errors are returned as `{ "error": "…", "code": "…" }` with an appropriate HTTP status (e.g. `409` when a document already has an active drip, `401` with `code: "not_connected"` for Google operations without a connected account).

---

## Ethical use

OpenDrip is a **pacing tool, not a ghostwriter**.

- It only schedules text **you wrote**. It has no AI features and never generates, rewrites, paraphrases or "humanizes" anything — the final document is always exactly the draft you pasted.
- It has no detection-evasion features. It simply applies the text gradually over the duration you choose and keeps an honest local history of what it did.
- Follow the rules that apply to you. Schools and employers may have policies about how work is produced. Use OpenDrip for your own writing, and don't use it to misrepresent someone else's work as yours.

---

## Exposing OpenDrip to a network

By default OpenDrip listens on `127.0.0.1` and has **no user accounts or authentication** — anyone who can reach the port can create, read, pause or delete drips and local documents, and use your connected Google account through OpenDrip. Keep it on localhost, or put it behind a reverse proxy that adds TLS and authentication (and set `BASE_URL` to the public origin, updating your Google redirect URI to match). Only one Google account can be connected per instance.

---

## Development

```bash
npm start              # run from source
npm run dev            # run with node --watch
npm test               # planner, work clock, engine and API tests (node:test)
npm install            # only needed to build executables (esbuild + postject devDependencies)
npm run build:sea      # build dist/opendrip-<platform>-<arch> with embedded frontend
node scripts/smoke-binary.mjs   # smoke-test the built executable
```

There is no build step to run from source and no runtime dependency tree: edit files in `public/` or `server/`, restart, done. Tests use a fake clock and stub Google client, so the whole suite runs offline in well under a minute.

### Single-file executables & CI

`.github/workflows/build.yml` runs the test suite on Node 22 and 24, then builds executables on Linux x64, macOS arm64, macOS x64 and Windows x64, smoke-tests each one, and uploads them as artifacts. Pushing a tag like `v1.1.0` creates a GitHub release with all four files attached.

`npm run build:sea` does the same build locally: it bundles `server/sea-entry.js` with esbuild (embedding everything under `public/` as a virtual asset module), turns the bundle into a Node single-executable application blob, and injects it into a copy of the Node binary with postject (re-signing the binary on macOS). The resulting `dist/opendrip-<platform>-<arch>` is fully self-contained — no Node.js install, no `node_modules`, no `public/` folder needed.

The macOS Intel build uses Node 22.24.0: Node 24's `darwin-x64` binary has too little Mach-O header padding for postject's new segment, which corrupts the injected executable at launch. Node 22 has ample room and is the same runtime version source users need.

### Marketing site

`public/index.html` is the marketing site, served by OpenDrip at `/` and embedded in the single-file executables. `.github/workflows/pages.yml` deploys a static copy to GitHub Pages at <https://anagh9090.github.io/OpenDrip/>: only `index.html`, `favicon.svg`, `css/site.css`, `js/site.js` and `fonts/` are staged, so the Pages site never exposes a dashboard without its server. `js/site.js` reveals the "Open app" links only when `api/status` answers from a running OpenDrip server.

The site is set as a **type-only statement**: Red Hat Display 900 uppercase against Red Hat Text, on charcoal, concrete and one sage accent — squares, hairlines of colour rather than borders, and no images at all. Every section reads without JavaScript. The features list is a working command palette (filter, click or arrow keys, hover) that opens on the first real app shortcut. The showcase prints the typo and its fix at billboard scale (`TEH` → `THE`), the three-step walkthrough shows real composer, draft and completed-document fragments with a working copy button, and the hero title, specimen words, CTA word and footer wordmark are sized by measurement so they run edge to edge at every width.

The page uses two native scroll scenes, both built with sticky stages and transforms/opacity only — no GSAP, no inline scripts and no external requests, so the strict CSP still holds. **Sideways reel** (`#reel`, "One draft, followed.") slides five paper moments from a single drip past a fixed title, progress bar and changing timestamp as the page scrolls; **Layered stage** (`#still`, "It keeps typing.") moves three typographic layers at different paces while the browser is closed — a ghosted "STILL TYPING", three lines at the right, and the foreground statement. On phones, with JavaScript disabled, or with `prefers-reduced-motion` set, the scenes render their finished compositions as ordinary static sections (a paper grid and a single statement). Type is self-hosted from `public/fonts/`.

---

## License

MIT © OpenDrip contributors. See [LICENSE](LICENSE).

OpenDrip is not affiliated with Google or Dripwriter. Google Docs is a trademark of Google LLC.
