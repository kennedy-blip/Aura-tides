// Shared launcher for the end-to-end checks (headless Chromium through puppeteer-core).
//   E2E_MODULES=/path/to/node_modules  CHROMIUM_PATH=/path/to/chromium  URL=http://127.0.0.1:4173/
//   WORLD_MODE=block|live  (default block: the third-party catalogs are never contacted, so the
//   run is deterministic; phase8 serves its own fixtures through `serve()`).
import { createRequire } from 'node:module';

const WORLD_HOST = /(^|\.)(openverse\.org|archive\.org|itunes\.apple\.com|radio-browser\.info|ccmixter\.org|jamendo\.com|freesound\.org|wikimedia\.org|lrclib\.net)$/;
const isWorldUrl = (raw) => {
	try {
		return WORLD_HOST.test(new URL(raw).hostname);
	} catch {
		return false;
	}
};

export async function launch({ width = 390, height = 844, serviceWorker = true } = {}) {
	const require = createRequire(process.env.E2E_MODULES || '/tmp/pw2/node_modules/');
	const puppeteer = require('puppeteer-core');
	const browser = await puppeteer.launch({
		executablePath: process.env.CHROMIUM_PATH || '/tmp/chromium',
		headless: true,
		env: { ...process.env },
		args: ['--no-sandbox', '--disable-dev-shm-usage', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader']
	});
	const page = await browser.newPage();
	await page.setViewport({ width, height, deviceScaleFactor: 2 });
	const problems = [];
	if (!serviceWorker) {
		// A service worker answers same-origin requests itself (the relay included), behind the
		// request fixtures: switch it off where the fixtures must be seen.
		await page.evaluateOnNewDocument(() => {
			if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new Error('service worker disabled for this run'));
		});
	}
	const worldMode = process.env.WORLD_MODE || 'block';
	const handlers = [];
	await page.setRequestInterception(true);
	page.on('request', (req) => {
		const raw = req.url();
		for (const handler of handlers) {
			const reply = handler(req);
			if (reply === 'pass') return req.continue();
			if (reply) return req.respond(reply);
		}
		if (isWorldUrl(raw) || raw.includes('/api/proxy')) return worldMode === 'live' ? req.continue() : req.abort('failed');
		return req.continue();
	});
	page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
	page.on('console', (m) => {
		if (m.type() !== 'error') return;
		// The Python API is optional (static hosting, airplane mode), and so are the worldwide
		// catalogs when they are blocked or unreachable: their failed requests are expected.
		const url = (m.location() && m.location().url) || '';
		if (/Failed to load resource/.test(m.text()) && (/\/api\//.test(url) || isWorldUrl(url))) return;
		problems.push(`console: ${m.text()}`);
	});
	const url = process.env.URL || 'http://127.0.0.1:4173/';
	const open = async (path = '/') => {
		await page.goto(url.replace(/\/$/, '') + path, { waitUntil: 'networkidle0', timeout: 30000 });
	};
	const snap = (store = 'player') =>
		page.evaluate((name) => {
			const a = window.__aura;
			return new Promise((resolve) => {
				let s;
				a[name].subscribe((v) => (s = v))();
				resolve(s);
			});
		}, store);
	const shot = (name) => page.screenshot({ path: `${process.env.SHOT_DIR || '/tmp'}/${name}.png` });
	/** Answer requests to the worldwide catalogs (and the relay) from a fixture: handler(req) → response | null. */
	const serve = (handler) => handlers.push(handler);
	return { browser, page, problems, open, snap, shot, serve, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
}
