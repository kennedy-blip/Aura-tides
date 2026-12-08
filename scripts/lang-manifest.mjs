#!/usr/bin/env node
// AURA-TIDES · stack check — `npm run check:stack`
//
// Walks the repository, prints a manifest of the languages it is written in and fails when the
// stack rules are broken: no TypeScript anywhere, the Python engines have their JS mirrors,
// the golden vectors and the catalog are present, and the service worker still has its
// build-time precache marker.  `--json` prints the manifest as JSON instead of a table.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, extname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP = new Set(['node_modules', '.git', '.svelte-kit', '.vercel', '.venv', 'build', 'dist', 'android', '.cache', '__pycache__', 'coverage']);
const TYPESCRIPT = new Set(['.ts', '.tsx', '.mts', '.cts', '.d.ts']);
const GROUPS = [
	{ id: 'javascript', label: 'JavaScript (ES2024 modules)', ext: ['.js', '.mjs', '.cjs'] },
	{ id: 'svelte', label: 'Svelte 5 components', ext: ['.svelte'] },
	{ id: 'python', label: 'Python (stdlib engines + API)', ext: ['.py'] },
	{ id: 'css', label: 'CSS', ext: ['.css'] },
	{ id: 'html', label: 'HTML', ext: ['.html'] },
	{ id: 'json', label: 'JSON (config, catalog, goldens)', ext: ['.json', '.webmanifest'] },
	{ id: 'shell', label: 'Shell / YAML', ext: ['.sh', '.yml', '.yaml'] },
	{ id: 'markdown', label: 'Markdown', ext: ['.md'] }
];

function* walk(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (SKIP.has(entry.name)) continue;
		const path = join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(path);
		else if (entry.isFile()) yield path;
	}
}

const files = [...walk(ROOT)];
const lines = (path) => {
	try {
		const text = readFileSync(path, 'utf8');
		return text.length === 0 ? 0 : text.split('\n').length;
	} catch {
		return 0;
	}
};

const groups = Object.fromEntries(GROUPS.map((g) => [g.id, { ...g, files: 0, lines: 0 }]));
const other = {};
const typescript = [];
for (const path of files) {
	const ext = extname(path).toLowerCase();
	if (TYPESCRIPT.has(ext)) typescript.push(relative(ROOT, path));
	const group = GROUPS.find((g) => g.ext.includes(ext));
	if (group) {
		groups[group.id].files += 1;
		groups[group.id].lines += lines(path);
	} else if (['.jpg', '.jpeg', '.png', '.svg', '.webp', '.ico'].includes(ext)) {
		other.media = (other.media || 0) + 1;
	} else if (['.mp3', '.flac', '.wav', '.ogg', '.m4a'].includes(ext)) {
		other.audio = (other.audio || 0) + 1;
	} else if (['.lrc', '.txt', '.lock', '.apk', '.aab'].includes(ext) || ext === '') {
		other.data = (other.data || 0) + 1;
	} else {
		other[ext] = (other[ext] || 0) + 1;
	}
}

const problems = [];
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const read = (p) => (existsSync(join(ROOT, p)) ? readFileSync(join(ROOT, p), 'utf8') : '');

// 1. zero TypeScript
if (typescript.length) problems.push(`TypeScript files found: ${typescript.join(', ')}`);
for (const path of files.filter((f) => f.endsWith('.svelte') || f.endsWith('.js') || f.endsWith('.mjs'))) {
	const text = readFileSync(path, 'utf8');
	if (/<script[^>]*\blang=["']ts["']/.test(text)) problems.push(`lang="ts" in ${relative(ROOT, path)}`);
}
const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
if (Object.keys(deps).some((d) => d === 'typescript' || d.startsWith('typescript-'))) problems.push('typescript is listed in package.json');

// 2. the Python engines and their browser mirrors exist side by side
const mirrors = [
	['python_tides/audio_feature_analysis.py', 'src/lib/engines/beatDetect.js'],
	['python_tides/audio_feature_analysis.py', 'src/lib/engines/featureMirror.js'],
	['python_tides/recommendation_engine.py', 'src/lib/engines/recommendMirror.js'],
	['api/aura_tides.py', 'src/lib/api.js']
];
for (const [py, js] of mirrors) {
	if (!existsSync(join(ROOT, py))) problems.push(`missing ${py}`);
	if (!existsSync(join(ROOT, js))) problems.push(`missing ${js}`);
}

// 3. golden vectors + catalog
let catalog = null;
try {
	catalog = JSON.parse(read(join('public', 'catalog', 'metadata.json')));
	if (!catalog.tracks || catalog.tracks.length < 1) problems.push('catalog has no tracks');
	if (!catalog.playlists || !catalog.albums || !catalog.artists) problems.push('catalog is missing albums / artists / playlists');
} catch {
	problems.push('public/catalog/metadata.json is missing or invalid');
}
for (const golden of ['public/catalog/golden_vectors.json', 'public/catalog/recommendation_golden.json']) {
	if (!existsSync(join(ROOT, golden))) problems.push(`missing ${golden}`);
}

// 4. offline shell: the service worker must keep the marker the Vite plugin replaces
if (!read('public/sw.js').includes('/*__PRECACHE__*/')) problems.push('public/sw.js lost the precache marker');
if (!read('vite.config.js').includes('aura-offline-precache')) problems.push('vite.config.js does not register the precache plugin');

const manifest = {
	name: pkg.name,
	version: pkg.version,
	generatedAt: new Date().toISOString(),
	languages: Object.values(groups).map(({ id, label, files: f, lines: l }) => ({ id, label, files: f, lines: l })),
	assets: other,
	typescript: { files: typescript.length, allowed: false },
	engines: mirrors.map(([py, js]) => ({ python: py, javascript: js })),
	catalog: catalog ? { tracks: catalog.tracks.length, albums: catalog.albums.length, artists: catalog.artists.length, playlists: catalog.playlists.length, license: catalog.license } : null,
	ok: problems.length === 0,
	problems
};

if (process.argv.includes('--json')) {
	console.log(JSON.stringify(manifest, null, 2));
} else {
	console.log(`${pkg.name} ${pkg.version} — language manifest`);
	for (const g of manifest.languages) console.log(`  ${g.label.padEnd(38)} ${String(g.files).padStart(4)} files ${String(g.lines).padStart(7)} lines`);
	console.log(`  ${'Assets (art / audio / lyrics / other)'.padEnd(38)} ${JSON.stringify(other)}`);
	console.log(`  TypeScript: ${typescript.length} files (not allowed)`);
	if (manifest.catalog) console.log(`  Catalog: ${manifest.catalog.tracks} tracks, ${manifest.catalog.albums} albums, ${manifest.catalog.artists} artists, ${manifest.catalog.playlists} playlists (${manifest.catalog.license})`);
	console.log(`  Mirrors: ${mirrors.map(([py, js]) => `${py.split('/').pop()} ↔ ${js.split('/').pop()}`).join(', ')}`);
	console.log(problems.length ? `FAILED:\n  - ${problems.join('\n  - ')}` : 'Stack check: OK');
}
process.exit(problems.length ? 1 : 0);
