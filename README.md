# AURA-TIDES

A music streaming experience built around a bundled open-licensed (CC0) catalog and your own imports,
plus open-licensed music, podcasts and live radio from around the world (see **Worldwide sources**).
Zero TypeScript: JavaScript (ES2024) and Svelte 5 in the browser, Python (standard library only) for
the audio-analysis and recommendation engines and for the optional sync / listening-room API.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on `:5173` (proxies `/api` to `:8787`) |
| `npm run api` | Python API on `:8787` (`--state <file>` persists library sync and rooms, `--state ''` is memory only, `--supabase` uses the hosted store) |
| `npm run build` | Vercel build → `.vercel/output` |
| `npm run build:capacitor` | Static bundle for the Android app → `capacitor/www` |
| `npm run preview` | Serves the last build on `:4173` |
| `npm run check:stack` | Language manifest and stack rules: no TypeScript, Python ↔ JS engine mirrors, golden vectors, service-worker precache marker |
| `npm run test:unit` | Node unit tests (engines, parity against the Python goldens) |
| `npm run test:python` | Python engine and API tests |
| `npm run test:e2e` | Browser end-to-end tests, phases 1–9 (needs `npm run preview` running; phase 8 starts its own API on `:8787`; phases 8 and 9 answer the third-party catalogs from fixtures, and phase 9 stands in for the Android plugins) |
| `npm run test:apk` | Builds `capacitor/www` and runs it the way the Android app does: from its own origin, with `window.Capacitor` present and the API cross-origin (starts its own API and fixtures) |
| `node scripts/smoke.mjs <url>` | Production smoke test against a deployment: shell and headers, engine parity, sync and rooms (`EXPECT_COMMIT=<sha>` waits for a rollout) |

## Layout

- `src/lib/engines/` — Web Audio engine, crossfade, EQ, loudness, feature and recommendation mirrors
- `src/lib/stores/` — catalog, player, library, history, AURA-DJ, sync, rooms, downloads, offline rules, media notification, settings, worldwide track registry
- `src/lib/native.js` — the Android bridge: `TideDownloads`, `TideMedia`, `TideHaptics` (absent on the web)
- `src/lib/sources/` — the worldwide sources, each mapped to the catalog track shape
- `src/lib/components/` — player, sheets, visualizer, lyrics, share, track rows
- `src/routes/` — Now Playing, Browse, Search, World, Library, AURA-DJ, Rooms
- `python_tides/` — reference implementations of the analysis and recommendation engines
- `api/aura_tides.py` — stdlib HTTP service: catalog, recommend, radio, mixes, search, explain, sync, rooms
- `public/catalog/` — generated CC0 catalog (audio, art, lyrics) and golden vectors
- `supabase/migrations/` — database schema for the hosted sync / rooms store
- `vercel.json` — framework preset and the `/api/*` rewrite for the Vercel project
- `scripts/vercel-api.mjs` — last step of `npm run build`: packages the Python function and writes the response-header routes
- `scripts/smoke.mjs` — production smoke test; `scripts/lang-manifest.mjs` — implementation of `npm run check:stack`
- `tests/` — `unit/` (Node), `python/` (unittest), `e2e/` (headless Chromium against the preview build)

## Worldwide sources

Search and the **World** tab ask several open catalogs at once; every answer fills in on its own, and
the related searches are derived from what came back (artists, releases, genres, shows, countries).

| Source | What it gives | Saved for offline? |
| --- | --- | --- |
| Openverse (Jamendo, Freesound, Wikimedia Commons) | full-length tracks under Creative Commons licences | yes |
| Internet Archive | netlabel and CC releases, public-domain recordings | yes |
| Heritage (Internet Archive, `collection:78rpm`) | full-length recordings published before 1926 — public domain in the US; also the **Time Machine** tab | yes |
| ccMixter | CC remixes (relayed: the API adds the Referer ccMixter asks for) | yes |
| iTunes Search | 30-second previews of commercial songs, and podcast discovery | no — stream only |
| Podcast RSS | full episodes from the publisher's own feed (relayed) | yes |
| Radio Browser | live stations with an https stream | no — live |

Full-length songs and previews are kept apart in the results ("Full-length songs" first, "30-second
previews" below; a **Full-length only** switch hides the previews). Every preview offers **Find a
full-length version**, which searches the openly licensed catalogs for the same title and artist and
lists the matches best first; the **Time Machine** tab (World) plays the public-domain recordings by
style (Blues, Jazz, Ragtime, …).

What keeps this legitimate:

- **No ripping.** YouTube, Spotify and SoundCloud are never read or downloaded: their terms forbid
  it, and no free, lawful API hands out full-length commercial songs. A commercial song appears only
  as the 30-second preview Apple's Search API allows, credited and linked to the store; where a
  full-length recording exists under an open licence or in the public domain, the app finds it.
- **Only openly licensed music is downloaded.** Previews and live radio are never saved.
- **`/api/proxy` is a narrow relay.** Public https addresses only (private networks, loopback and
  metadata addresses are refused), one content type per kind, at most 2 MiB per audio response and
  4 MB per feed, and only ccMixter's query API as JSON. A file whose host refuses the cross-origin
  read the mix bus needs is streamed through the relay too (files up to 40 MiB; live radio never
  is), and a host that refused once is not asked again for a day. Podcast episodes go through the
  relay first — publishers almost never allow a cross-origin read of their audio — as do station
  logos, for which the relay answers with the app's own tile when a logo cannot be read.
- **Licences are shown, not hidden.** "Commercial-use licences" (on by default) keeps CC BY, CC BY-SA,
  CC0 and public-domain works; switch to "All licences" to include NonCommercial / NoDerivatives
  works, and honour what the licence asks.

A search is one request per source (the Internet Archive adds one metadata call per item it lists),
so results appear after a short pause in typing. Openverse allows anonymous callers 100 requests a
minute and 1000 a day; iTunes about 20 a minute. Every source can be blocked in the browser; the
search keeps working without it.

## Production

The hosted app is one Vercel project: the SvelteKit build (`adapter-vercel`) plus the Python API as a
serverless function — the same `api/aura_tides.py`, served on `/api/*`. The app is local-first, so it
keeps working when the API is unreachable; the API adds library sync and rooms.

1. **Supabase** — create a project and run `supabase/migrations/*.sql` (SQL editor, or `supabase db push`).
2. **Vercel** — import this repository (framework: SvelteKit, build `npm run build`, install
   `npm ci`) and add the environment variables:

   | Variable | Value |
   | --- | --- |
   | `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
   | `SUPABASE_SERVICE_ROLE_KEY` | the project's `service_role` key (or `SUPABASE_SECRET_KEY`) — server-side only, never a `PUBLIC_*` variable |

3. **Deploy** — push to `main`, the project's production branch.

`npm run build` ends with `scripts/vercel-api.mjs`. adapter-vercel writes the Build Output API bundle
for the app alone, and Vercel does not add the repository's `api/` directory to it, so that step
packages `api/aura_tides.py` (with `python_tides/` and the catalog) as
`.vercel/output/functions/api/aura_tides.func` — the sources, the trampoline the Python runtime
loads and `.vc-config.json` — and writes the response-header routes into
`.vercel/output/config.json`: security headers on every response, and no caching for the service
worker and the manifest. It also fails the build when the three version numbers drift apart, or
when the rewrite below is missing.

`/api/*` is routed by `vercel.json`, which rewrites `/api/(.*)` to `/api/aura_tides.py`. It has to
live there: Vercel bypasses Build Output API routes whose source starts at `/api` — it serves the
function only at its exact paths (`/api/aura_tides`, `/api/aura_tides.py`) and answers every other
`/api` path with its own 404, whatever `config.json` says — while a `vercel.json` rewrite is applied
by Vercel itself and does reach the function. The function sees the original path (`/api/health`).

The function runs in the project's default region (Project Settings → Functions; fluid compute
ignores a per-function `regions`), with the timeout and runtime set by that script and
`.python-version`.

Without those variables the function still serves the catalog and recommendations, but sync and rooms
are memory-only and disappear on a cold start. The tables are locked down: row-level security is on,
there are no policies, and only the server-side key can read or write them.

Two project settings matter for a public site: **Deployment Protection** must be off (Project →
Settings → Deployment Protection), otherwise every URL asks for a Vercel login; and the production
branch must be `main`. After a deploy, run the **Production smoke test** workflow (Actions → Run
workflow) or `node scripts/smoke.mjs <url>` locally.

**Sync keys.** A library lives under a sync key (Settings → Sync): devices that share a key share the
library and play history, everything else is isolated. The key is the only secret protecting it, so
keep it private. Listening rooms use their own one-off codes (`TIDE-XXXXXX`).

## Android

`npm run build:capacitor && npx cap sync android` refreshes the web assets inside the tracked
`android/` project.

The **Android APK** workflow (`.github/workflows/android.yml`) runs on every push to `main`, on
`workflow_dispatch` and on `v*` tags: it builds the web bundle, syncs Capacitor, assembles a
debug-signed APK with Gradle and uploads it as the `aura-tides-debug-apk` artifact. For a tag it also
attaches `aura-tides-<tag>-debug.apk` to the GitHub release. The APK is never committed.

The APK is not served from the API's origin, so the workflow bakes `AURA_WEB_URL` (the production
URL, set at the top of `.github/workflows/android.yml`) into the bundle as the default API base:
sync and rooms work without typing a URL, and Settings → API base still overrides it. After
changing the domain, update that value and rebuild.

Inside the app the bundle runs on `https://localhost`, so every API call and every relayed byte
range is cross-origin: the API answers the preflight and exposes `Content-Range` on the relay, and
`npm run test:apk` (the workflow's *APK web bundle check*) runs the same bundle that way in a real
browser — boot, no service worker, a streamed and downloaded worldwide track through the relay,
offline playback and library sync. `MainActivity` maps Android's back button to the web app:
an open sheet closes, then the page goes back, and on the first page the app closes.

### What the app adds over the web

Three small Capacitor plugins in `android/app/src/main/java/app/auratides/player/` (the page talks
to them through `src/lib/native.js`; on the web each one is simply absent and the web equivalent
runs):

| Plugin | What it does |
| --- | --- |
| `TideDownloads` + `TideDownloadService` | **Background downloads.** A foreground `dataSync` service keeps downloading after the app is closed: ranges, resume from the last byte, Wi-Fi-only jobs, a progress notification and one when a track is finished. Jobs are saved, so a download survives the process being killed; a file finished while the app was closed is imported at the next start. The page reads the file back in 1 MiB chunks and stores it in IndexedDB. |
| `TideMedia` + `TideMediaService` | **The media notification.** A `mediaPlayback` foreground service with a `MediaSession`: title, artist, artwork and play / pause / next / previous in the shade, on the lock screen and on a headset button. The buttons come back as events and drive the player. Inside the app this replaces the browser's Media Session, so only one notification with controls is shown. |
| `TideHaptics` | The web app's haptic patterns through the device's vibrator (`VIBRATE`). |

The **Library** has an **Offline** tab (what is on the device, the download queue with progress,
"Remove all"), the Liked tab can "Download all" and switch to "Offline only", and Settings →
**Offline & downloads** holds offline mode, download quality, automatic download of likes (on
Wi-Fi) and the notification permission. In offline mode a worldwide track plays only when it is on
the device; the bundled catalog is inside the app and always plays. Permissions the app asks for:
`INTERNET`, `WAKE_LOCK`, `VIBRATE`, `ACCESS_NETWORK_STATE`, `FOREGROUND_SERVICE` with the
`dataSync` and `mediaPlayback` types, and `POST_NOTIFICATIONS` (asked at run time on Android 13+
the first time something plays or downloads).

The launcher icons and splash screens are generated from the web app's own icon by
`python3 scripts/android_assets.py` (ImageMagick). `versionName` follows `package.json` and
`versionCode` is derived from it (1.1.1 → 10101), so a newer APK can update an installed one —
provided it is signed with the same key. The workflow's debug key is generated fresh on every
runner, so an APK from an earlier release has to be uninstalled before a newer one is installed
(copy the sync key in Settings first to bring the library across). A fixed key (a repository
secret and a signing config) is what makes in-place updates work from then on.

Building locally needs an Android SDK and JDK 17 (`cd android && ./gradlew assembleDebug`); the web
build and all tests run without them. For a store build, sign `assembleRelease` with your own
keystore and add the signing config to `android/app/build.gradle`.
