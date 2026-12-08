// AURA-TIDES · Vite configuration (pure ES2024 JavaScript)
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

/** @type {import('vite').UserConfig} */
const config = {
	plugins: [sveltekit()],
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
