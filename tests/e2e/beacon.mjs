// The Home Beacon house client (the third-party script in src/app.html) is not contacted by the
// deterministic end-to-end checks: the script answers as an empty file and its calls are refused,
// so a run works without a network.  A live run (WORLD_MODE=live) loads the real client instead.
const SCRIPT = /^https:\/\/home-beacon\.vercel\.app\/home-beacon\.js\b/;
const CALLS = /^https:\/\/suaukmetnxjciwmejofj\.supabase\.co\//;

/** True for the house client's script and for its calls. */
export const isBeaconUrl = (raw) => SCRIPT.test(raw) || CALLS.test(raw);

/**
 * Answer a request when it belongs to Home Beacon (needs request interception on the page).
 * @param {{ url(): string, respond(r: object): Promise<void>, abort(reason?: string): Promise<void> }} req
 * @returns {boolean} true when the request was answered and must not be continued
 */
export function answerBeacon(req) {
	const raw = req.url();
	if (SCRIPT.test(raw)) {
		req.respond({ status: 200, contentType: 'application/javascript', body: '' });
		return true;
	}
	if (CALLS.test(raw)) {
		req.abort('failed');
		return true;
	}
	return false;
}

/** For a page that is not opened through the shared launcher: intercept and answer Home Beacon. */
export async function stubBeacon(page) {
	await page.setRequestInterception(true);
	page.on('request', (req) => {
		if (!answerBeacon(req)) req.continue();
	});
}
