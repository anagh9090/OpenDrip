# OpenDrip

**Free & open-source paced writing for Google Docs and local documents.** Paste a draft, pick a duration, and OpenDrip gradually types it in — with natural rhythm, typos that get fixed, an end-of-session revision sweep, a work window, and a live preview with a scrubbable version-history timeline.

OpenDrip is a self-hosted, MIT-licensed alternative to [Dripwriter](https://www.dripwriter.com). It has **zero npm dependencies**, runs as a single Node.js process with a single SQLite file, and needs no accounts, no telemetry and no paid APIs.

- **Runs on your server, not in a browser tab.** Close the laptop, switch apps, go to class — the drip keeps going.
- **Google Docs or local docs.** Connect a Google account with OAuth to create or continue Google Docs, or use the built-in local documents with zero setup.
- **Human-paced rhythm.** Bursts of words, small beats inside sentences, longer breaths between paragraphs, and occasional thinking pauses — all fitted to the duration you pick.
- **Word-by-word mode.** One word at a time for a slower, more deliberate feel.
- **Typos & fixes.** Plausible slips get backspaced and corrected a beat later. Your final text is always exactly your draft.
- **End-of-session revision sweep.** After the last word lands, OpenDrip re-reads a few spots — deleting and retyping words (sometimes with a quick typo).
- **Pause, resume, stop.** Pause mid-drip and pick up exactly where you left off.
- **Work window.** Only write during certain hours in your timezone (e.g. 09:00–23:00). A 6-hour drip started at 9 PM continues the next morning; only time inside the window counts.
- **Live preview & timelapse.** Watch the document grow, scrub through the version history, replay it as a timelapse, or jump back to live.
- **Durations from 1 minute to 30 days**, custom values included, with unlimited simultaneous drips.

---

## Quick start

Requirements: **Node.js 22.13 or newer** (Node 24 LTS recommended). Nothing else — there is nothing to `npm install`.

```bash
git clone <your-fork-or-this-repo> OpenDrip
cd OpenDrip
npm start
```

Then open **http://localhost:8787/app**. The landing page is at http://localhost:8787/.

That's it. Without any configuration, drips write into local documents stored in `./data/opendrip.db`. To use Google Docs, see [Connect Google Docs](#connect-google-docs).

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
| `OPENDRIP_DATA_DIR` | `./data` | Directory holding `opendrip.db` (SQLite, mode `0600`). |
| `GOOGLE_CLIENT_ID` | — | Google OAuth client ID. Enables the Google Docs options when set with the secret. |
| `GOOGLE_CLIENT_SECRET` | — | Google OAuth client secret. |
| `GOOGLE_REDIRECT_URI` | `${BASE_URL}/api/auth/google/callback` | Override only if your callback URL differs from the default. |

Docker Compose overrides `HOST` to `0.0.0.0` and `OPENDRIP_DATA_DIR` to `/data` inside the container.

---

## Using OpenDrip

### Composer

1. **Paste your draft** (plain text, up to 200,000 characters). Title is optional — it defaults to the first line.
2. **Pick a duration** from the presets (30 minutes to 7 days) or choose **Custom…** for anything from 1 minute to 30 days.
3. **Choose where it lands:**
   - *New local doc* — a fresh document inside OpenDrip.
   - *Existing local doc* — continue one of your local documents (the drip appends after a paragraph break).
   - *New Google Doc* — creates a Doc in your Google Drive and writes into it.
   - *Existing Google Doc* — paste a Docs link (or document ID); the drip continues after the existing text.
4. **Rhythm:** toggle word-by-word typing, typos & fixes, and the end-of-session revision sweep.
5. Optionally enable a **work window** (start time, end time and timezone).
6. Press **Start dripping**. The preview panel on the right updates live with word count, pace and estimated finish time.

### Drips

The **Drips** tab lists every drip with its status, progress, timing and quick actions (pause, resume, stop, delete). Filters split them into All / Active / Completed / Stopped. The tab badge shows how many drips are active.

### Drip detail

Click any drip to open its detail view:

- **Paper preview** — the target document as it grows (or as it looked at any point in history). New text flashes briefly; a caret shows where writing is.
- **Timelapse** — play the whole drip back, drag the slider, or click any version-history entry to jump to that moment. **Jump to live** returns to the present.
- **Version history** — writing bursts grouped by time, typo → fix pairs (`"teh" → "the"`), revision sweeps, pauses, resumes and completion, each with a timestamp.
- **Stats and details** — words, progress, pace, estimated finish, work window, rhythm and options.

While a drip is running the page polls incrementally (`?after=<lastEventId>`) and stops polling once the drip completes or is stopped. A banner tells you if the drip is waiting outside its work window, paused, errored (with a **Resume** button) or completed.

### Documents

The **Documents** tab lists local documents with word counts and snippets. Open one in a paper dialog, export it as a `.txt` file, create a blank document, or delete it. A document that an active drip is writing into cannot be deleted until the drip stops or finishes.

### Settings

Shows the Google connection state (with copy-paste setup steps and your redirect URI when not configured), server stats, and the ethical-use note.

---

## How it works

```
public/                     No-build frontend (vanilla ES modules)
  index.html, landing.js    Landing page
  app.html, app.js          Dashboard SPA (hash routes: #composer, #drips, #drip/<id>, #documents, #settings)
  js/shared.js              Formatting, replay, timeline grouping helpers
  css/                      base.css (tokens), landing.css, app.css

server/
  index.js                  Entry point: loads .env, starts HTTP server and engine timer
  config.js                 Environment → config
  app.js                    HTTP API, OAuth callbacks, static files, security headers / CSP
  engine.js                 Drip lifecycle, 250 ms tick loop, local & Google step application
  planner.js                Deterministic drip planner (pure function)
  workclock.js              Work-window math using Intl timezones (DST-safe)
  google.js                 OAuth2 + Google Docs API client (create, read, batchUpdate)
  db.js                     SQLite storage (node:sqlite) — documents, drips, events, google_account
  util.js                   Small helpers (errors, IDs, word count, newline normalization)

test/                       node:test suites (planner, work clock, engine, API)
```

### The planner

`planDrip()` turns a draft and a duration into an ordered list of steps over **active writing time**: `{ a, op: 'insert' | 'delete', at, text | len, kind, wordsAfter }`. Given the same seed and inputs it is deterministic. Each step is one of:

- `text` — type the next word or chunk (chunk sizes follow a natural rhythm; word-by-word mode uses single words),
- `typo` → `backspace` → `fix` — insert a plausible slip, delete it, and type the correct word,
- `revise-delete` → (`revise-typo` → `revise-backspace`) → `revise-insert` — the end-of-session revision sweep removes and retypes a few words near the end,
- a leading prefix when continuing an existing document: `\n` if the document already ends with a newline, otherwise `\n\n`.

Replaying every operation against the base document yields **exactly** the original draft (or base + prefix + draft for existing documents). Typos and revisions are net-zero by construction.

### The engine

A single 250 ms interval ticks running drips. For each drip the engine computes the elapsed wall-clock delta since the previous tick, and:

- advances `active_ms` only when the drip is `running` **and** the current time is inside its work window,
- discards deltas larger than 10 seconds (server was down or asleep — downtime is never counted as writing),
- refreshes `last_tick_at` even outside the work window so that writing starts immediately when the window opens,
- applies at most 3 planned steps per tick whose `a` timestamp has been reached, writing to the local document or issuing a Google Docs `batchUpdate`,
- records an event for every operation, plus lifecycle events (`paused`, `resumed`, `stopped`, `error`, `completed`, `warning`).

The active clock is persisted, so drips survive restarts and pause/resume is exact. When a Google drip finishes, OpenDrip re-reads the document and adds a `warning` event if the final text doesn't match the draft.

### Data

SQLite at `${OPENDRIP_DATA_DIR:-./data}/opendrip.db` (WAL mode, file permissions `0600`):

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
| `GET /api/status` | Server info, Google connection state, limits, presets, defaults, stats. |
| `GET /api/auth/google` | Start Google OAuth (redirects to Google). |
| `GET /api/auth/google/callback` | OAuth callback; redirects back to `/app?google=…`. |
| `POST /api/auth/google/disconnect` | Delete stored Google tokens. |
| `POST /api/google/resolve` | Validate a Google Docs link/ID and return its title. |
| `GET /api/docs` · `POST /api/docs` | List / create local documents. |
| `GET /api/docs/:id` · `DELETE /api/docs/:id` | Read / delete a local document. |
| `GET /api/docs/:id/export` | Download the document as `.txt`. |
| `GET /api/drips` · `POST /api/drips` | List drip summaries / start a drip. |
| `GET /api/drips/:id?after=<eventId>` | Drip detail with incremental events (`baseContent` only on the initial fetch). |
| `DELETE /api/drips/:id` | Delete a completed, stopped or errored drip. |
| `POST /api/drips/:id/pause` · `resume` · `stop` | Lifecycle actions. |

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
npm start          # run the server
npm run dev        # run with node --watch
npm test           # planner, work clock, engine and API tests (node:test)
```

There is no build step and no dependency tree: edit files in `public/` or `server/`, restart, done. Tests use a fake clock and stub Google client, so the whole suite runs offline in well under a minute.

---

## License

MIT © OpenDrip contributors. See [LICENSE](LICENSE).

OpenDrip is not affiliated with Google or Dripwriter. Google Docs is a trademark of Google LLC.
