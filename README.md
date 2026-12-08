# AURA-TIDES

A music streaming experience built around a bundled open-licensed (CC0) catalog and your own imports.
Zero TypeScript: JavaScript (ES2024) and Svelte 5 in the browser, Python (standard library only) for
the audio-analysis and recommendation engines and for the optional sync / listening-room API.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server on `:5173` (proxies `/api` to `:8787`) |
| `npm run api` | Python API on `:8787` (`--state <file>` persists library sync and rooms) |
| `npm run build` | Vercel build → `.vercel/output` |
| `npm run build:capacitor` | Static bundle for the Android app → `capacitor/www` |
| `npm run preview` | Serves the last build on `:4173` |
| `npm run check:stack` | Language manifest and stack rules: no TypeScript, Python ↔ JS engine mirrors, golden vectors, service-worker precache marker |
| `npm run test:unit` | Node unit tests (engines, parity against the Python goldens) |
| `npm run test:python` | Python engine and API tests |
| `npm run test:e2e` | Browser end-to-end tests, phases 1–7 (needs `npm run preview` running) |

## Layout

- `src/lib/engines/` — Web Audio engine, crossfade, EQ, loudness, feature and recommendation mirrors
- `src/lib/stores/` — catalog, player, library, history, AURA-DJ, sync, rooms, downloads, settings
- `src/lib/components/` — player, sheets, visualizer, lyrics, share, track rows
- `src/routes/` — Now Playing, Browse, Search, Library, AURA-DJ, Rooms
- `python_tides/` — reference implementations of the analysis and recommendation engines
- `api/aura_tides.py` — stdlib HTTP service: catalog, recommend, radio, mixes, search, explain, sync, rooms
- `public/catalog/` — generated CC0 catalog (audio, art, lyrics) and golden vectors
- `scripts/lang-manifest.mjs` — implementation of `npm run check:stack`
- `tests/` — `unit/` (Node), `python/` (unittest), `e2e/` (headless Chromium against the preview build)

## Android

`npm run build:capacitor && npx cap sync android` refreshes the web assets inside the tracked
`android/` project.

The **Android APK** workflow (`.github/workflows/android.yml`) runs on every push to `main` and on
`workflow_dispatch`: it builds the web bundle, syncs Capacitor, assembles a debug-signed APK with
Gradle and uploads it as the `aura-tides-debug-apk` artifact. Download it from the run's summary
page. The APK is never committed.

Building locally needs an Android SDK and JDK 17 (`cd android && ./gradlew assembleDebug`); the web
build and all tests run without them. For a store build, sign `assembleRelease` with your own
keystore and add the signing config to `android/app/build.gradle`.
