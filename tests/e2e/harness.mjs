// Shared launcher for the end-to-end checks (headless Chromium through puppeteer-core).
//   E2E_MODULES=/path/to/node_modules  CHROMIUM_PATH=/path/to/chromium  URL=http://127.0.0.1:4173/
import { createRequire } from 'node:module';

export async function launch({ width = 390, height = 844 } = {}) {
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
	page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
	page.on('console', (m) => {
		if (m.type() !== 'error') return;
		// The Python API is optional (static hosting, airplane mode): its failed requests are expected.
		const url = (m.location() && m.location().url) || '';
		if (/\/api\//.test(url) && /Failed to load resource/.test(m.text())) return;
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
	return { browser, page, problems, open, snap, shot, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
}
