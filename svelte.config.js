// AURA-TIDES · SvelteKit configuration (Zero-TypeScript edition)
// BUILD_TARGET=capacitor  → static SPA bundle for the Android APK (adapter-static)
// default                 → Vercel (adapter-vercel) with the Python API under /api
import adapterVercel from '@sveltejs/adapter-vercel';
import adapterStatic from '@sveltejs/adapter-static';

const isCapacitor = process.env.BUILD_TARGET === 'capacitor';

const adapter = isCapacitor
	? adapterStatic({
			pages: 'capacitor/www',
			assets: 'capacitor/www',
			fallback: 'index.html',
			precompress: false,
			strict: false
		})
	: adapterVercel({ runtime: 'nodejs24.x' });

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		adapter,
		// The polyglot tree keeps static assets (catalog, downloads, sw.js) in /public.
		files: {
			assets: 'public'
		},
		alias: {
			$components: 'src/lib/components'
		},
		// public/sw.js is registered by the app itself (so it never fights the dev server).
		serviceWorker: {
			register: false
		},
		version: {
			name: '1.1.1'
		},
		prerender: {
			handleHttpError: 'warn',
			// The production origin, used only to resolve relative URLs while prerendering.
			origin: 'https://aura-tides-kmokaya864-5310.vercel.app'
		}
	}
};

export default config;
