// AURA-TIDES · Vite configuration (pure ES2024 JavaScript)
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { sveltekit } from '@sveltejs/kit/vite';

// In dev/preview the Python API runs as a standalone stdlib server on :8787 and is
// proxied under the same origin so browser code only ever uses relative /api URLs.
const apiProxy = {
	'/api': {
		target: 'http://127.0.0.1:8787',
		changeOrigin: true,
		ws: true
	}
};

/**
 * Offline shell: injects the hashed build assets, the prerendered routes and the small catalog
 * files into public/sw.js so the service worker can precache the whole app shell on install.
 * (Audio is never precached; downloaded tracks live in IndexedDB.)
 */
function offlinePrecache() {
	return {
		name: 'aura-offline-precache',
		apply: 'build',
		writeBundle(options, bundle) {
			if (!options.dir || !Object.keys(bundle).some((f) => f.startsWith('_app/immutable/entry/'))) return;
			const assets = Object.keys(bundle)
				.filter((f) => f.startsWith('_app/immutable/'))
				.map((f) => `/${f}`);
			const routes = [];
			const walk = (dir, base) => {
				for (const entry of readdirSync(dir, { withFileTypes: true })) {
					if (entry.isDirectory()) walk(join(dir, entry.name), `${base}/${entry.name}`);
					else if (entry.name === '+page.svelte') routes.push(base || '/');
				}
			};
			walk('src/routes', '');
			const catalog = ['/catalog/metadata.json'];
			for (const sub of ['art', 'lyrics']) {
				const dir = `public/catalog/${sub}`;
				if (existsSync(dir)) for (const f of readdirSync(dir)) catalog.push(`/catalog/${sub}/${f}`);
			}
			const list = [...routes, ...catalog, ...assets];
			const marker = '/*__PRECACHE__*/ []';
			const template = readFileSync('public/sw.js', 'utf8');
			if (!template.includes(marker)) throw new Error('public/sw.js is missing the precache marker');
			const source = template.replace(marker, JSON.stringify(list, null, '\t'));
			writeFileSync(join(options.dir, 'sw.js'), source);
			this.info(`offline precache: ${routes.length} routes, ${catalog.length} catalog files, ${assets.length} build assets`);
		}
	};
}

/** @type {import('vite').UserConfig} */
const config = {
	plugins: [sveltekit(), offlinePrecache()],
	server: {
		host: '0.0.0.0',
		port: 5173,
		// The app is served through a sandbox preview host as well as localhost.
		allowedHosts: true,
		proxy: apiProxy
	},
	preview: {
		host: '0.0.0.0',
		port: 4173,
		allowedHosts: true,
		proxy: apiProxy
	},
	build: {
		target: 'es2024',
		cssTarget: 'es2022',
		chunkSizeWarningLimit: 900
	}
};

export default config;
