#!/usr/bin/env node
// AURA-TIDES · Vercel build step — the Python API as a serverless function.
//
// `vite build` with adapter-vercel writes the Build Output API bundle in `.vercel/output`, and that
// bundle only holds the SvelteKit app (its static files and one Node function).  Vercel does not
// add the repository's `api/` directory to it, so this step finishes the deployment:
//
//   1. `.vercel/output/functions/api/aura_tides.func` — the same `api/aura_tides.py` the local
//      server runs, with `python_tides/` and the catalog it reads, packaged the way Vercel's own
//      Python builder packages a function: the sources, the `vc__handler__python` trampoline that
//      tells `vercel_runtime` where the handler is, and `.vc-config.json`.
//   2. routes in `.vercel/output/config.json` — the response headers: security headers on every
//      path, no caching for the service worker and the manifest.
//
// `/api/*` itself is routed by the rewrite in `vercel.json`, not from here.  Vercel bypasses Build
// Output API routes whose source starts at `/api`: it serves the function only at its exact paths
// (`/api/aura_tides`, `/api/aura_tides.py`) and answers every other `/api` path with its own 404,
// whatever this file says.  A `vercel.json` rewrite is applied by Vercel itself and does reach the
// function, so that is where the route lives; this step fails the build when it is missing.
//
// It runs for every `npm run build`; the Android bundle (`npm run build:capacitor`) never reaches
// it.  Anything inconsistent fails the build instead of shipping a broken API.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, '.vercel', 'output');
const ENTRYPOINT = 'api/aura_tides.py';
const FUNCTION_PATH = '/api/aura_tides'; // the `.func` suffix is not part of the URL
const API_REWRITE = { source: '/api/(.*)', destination: `${FUNCTION_PATH}.py` };
const PACKAGE_DIR = 'python_tides';
const CATALOG = 'public/catalog/metadata.json';
const SUPPORTED_PYTHON = ['3.12', '3.13', '3.14'];
const FUNCTION_OPTIONS = {
	// Fluid compute runs the function in the project's default region (Project Settings → Functions).
	maxDuration: 15
};

function fail(message) {
	console.error(`[vercel-api] ${message}`);
	process.exit(1);
}

function read(path) {
	if (!existsSync(join(root, path))) fail(`missing ${path}`);
	return readFileSync(join(root, path), 'utf8');
}

// ---- the bundle must be the Build Output API v3 that adapter-vercel writes ---------------------
const configPath = join(output, 'config.json');
if (!existsSync(configPath)) fail('no .vercel/output/config.json — this runs after `vite build` with adapter-vercel');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
if (config.version !== 3) fail(`unexpected Build Output API version ${config.version}`);

// ---- one version everywhere, and a Python version Vercel actually runs -------------------------
const { version } = JSON.parse(read('package.json'));
const apiVersion = /^VERSION\s*=\s*"([^"]+)"/m.exec(read(ENTRYPOINT))?.[1];
if (apiVersion !== version) fail(`${ENTRYPOINT} is ${apiVersion} but package.json is ${version}`);
const appVersion = /version:\s*\{\s*name:\s*['"]([^'"]+)['"]/.exec(read('svelte.config.js'))?.[1];
if (appVersion !== version) fail(`svelte.config.js version.name is ${appVersion} but package.json is ${version}`);
const python = read('.python-version').trim() || '3.12';
if (!SUPPORTED_PYTHON.includes(python)) fail(`.python-version ${python} is not a Vercel Python runtime (${SUPPORTED_PYTHON.join(', ')})`);
if (!/^handler\s*=\s*Handler\b/m.test(read(ENTRYPOINT))) fail(`${ENTRYPOINT} does not export \`handler = Handler\``);

// ---- the rewrite that reaches the function ----------------------------------------------------
const vercelConfig = JSON.parse(read('vercel.json'));
const rewrites = Array.isArray(vercelConfig.rewrites) ? vercelConfig.rewrites : [];
if (!rewrites.some((rewrite) => rewrite.source === API_REWRITE.source && rewrite.destination === API_REWRITE.destination)) {
	fail(`vercel.json must rewrite ${API_REWRITE.source} to ${API_REWRITE.destination} — without it the deployed API answers 404`);
}

// ---- the function -----------------------------------------------------------------------------
const funcDir = join(output, 'functions', 'api', 'aura_tides.func');
rmSync(funcDir, { recursive: true, force: true });
const files = [ENTRYPOINT, CATALOG];
for (const entry of readdirSync(join(root, PACKAGE_DIR), { withFileTypes: true })) {
	if (entry.isFile() && entry.name.endsWith('.py')) files.push(`${PACKAGE_DIR}/${entry.name}`);
}
let bytes = 0;
for (const file of files) {
	const from = join(root, file);
	if (!existsSync(from)) fail(`missing ${file}`);
	mkdirSync(dirname(join(funcDir, file)), { recursive: true });
	cpSync(from, join(funcDir, file));
	bytes += statSync(from).size;
}

// What @vercel/python generates for every function: `vercel_runtime` reads these variables to
// import the entrypoint by path and pick the `handler` class out of it.
const moduleName = ENTRYPOINT.replace(/\.py$/, '').replaceAll('/', '.');
writeFileSync(
	join(funcDir, 'vc__handler__python.py'),
	`# Generated by scripts/vercel-api.mjs — the module Vercel's Python runtime loads.
# It tells vercel_runtime which file and which variable hold the request handler.
import os
import os.path
import time

_vc_boot_start_ms = int(time.monotonic() * 1000)
_here = os.path.dirname(__file__)

os.environ.update({
    "__VC_PY_BOOT_START_MS": str(_vc_boot_start_ms),
    "__VC_HANDLER_MODULE_NAME": "${moduleName}",
    "__VC_HANDLER_ENTRYPOINT": "${ENTRYPOINT}",
    "__VC_HANDLER_ENTRYPOINT_ABS": os.path.join(_here, "${ENTRYPOINT}"),
    "__VC_HANDLER_VARIABLE_NAME": "handler",
})

from vercel_runtime.vc_init import vc_handler  # noqa: E402
`
);
const vcConfig = {
	handler: 'vc__handler__python.vc_handler',
	runtime: `python${python}`,
	...FUNCTION_OPTIONS,
	environment: { PYTHONDONTWRITEBYTECODE: '1' },
	supportsResponseStreaming: true
};
writeFileSync(join(funcDir, '.vc-config.json'), JSON.stringify(vcConfig, null, '\t') + '\n');

// ---- routes -----------------------------------------------------------------------------------
const revalidate = { 'cache-control': 'public, max-age=0, must-revalidate' };
const security = {
	'x-content-type-options': 'nosniff',
	'x-frame-options': 'SAMEORIGIN',
	'referrer-policy': 'strict-origin-when-cross-origin'
};
const headerRoutes = [
	{ src: '/sw\\.js', headers: revalidate, continue: true },
	{ src: '/manifest\\.webmanifest', headers: revalidate, continue: true },
	{ src: '/(.*)', headers: security, continue: true }
];

const routes = Array.isArray(config.routes) ? config.routes : [];
const same = (route, other) => JSON.stringify(route) === JSON.stringify(other);
const kept = routes.filter((route) => !headerRoutes.some((candidate) => same(route, candidate)));

// Headers go in front of the filesystem phase so they reach static files and functions alike.
const filesystem = kept.findIndex((route) => route.handle === 'filesystem');
const headerAt = filesystem === -1 ? kept.length : filesystem;
config.routes = [...kept.slice(0, headerAt), ...headerRoutes, ...kept.slice(headerAt)];
writeFileSync(configPath, JSON.stringify(config, null, '\t') + '\n');

console.log(
	`[vercel-api] ${FUNCTION_PATH}.func: ${files.length + 2} files, ${(bytes / 1024).toFixed(0)} KB of sources, ${vcConfig.runtime}, ` +
		`max ${vcConfig.maxDuration}s`
);
console.log(`[vercel-api] vercel.json rewrites ${API_REWRITE.source} → ${API_REWRITE.destination}; security headers on every path; sw.js and the manifest always revalidate`);
