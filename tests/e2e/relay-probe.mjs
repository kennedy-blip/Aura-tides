#!/usr/bin/env node
// AURA-TIDES · relay probe
//
//   node tests/e2e/relay-probe.mjs https://<deployment> $'feed https://…\naudio https://…\nimage https://…'
//
// One `kind url` per line.  For `audio`, `feed` and `json` it prints what the upstream answers
// the relay (status, type, size, final address) and what the deployment's /api/proxy answers for
// the same address; `audio` is also read the way a browser asks for it (with an Origin, with a
// Referer).  `image` is read the way an <img> in the app does, with and without a Referer, and
// `page` prints the answer's headers plus its first enclosure addresses or link tags.
// Diagnostic only: it reports, it never fails.
import { readFileSync } from 'node:fs';

const [base = '', spec = ''] = process.argv.slice(2);
if (!base || !spec.trim()) {
	console.error('usage: node tests/e2e/relay-probe.mjs https://<deployment> "<kind url>\\n<kind url>"');
	process.exit(2);
}
const origin = base.replace(/\/$/, '');
const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const UA = `AURA-TIDES/${version} (+https://github.com/kennedy-blip/Aura-tides)`;
const TIMEOUT = 20000;
const signal = () => AbortSignal.timeout(TIMEOUT);
const describe = (res) => `${res.status} ${res.headers.get('content-type') || '(no type)'}${res.headers.get('content-length') ? ` ${res.headers.get('content-length')} bytes` : ''}`;
const moved = (res, url) => (res.url && res.url !== url ? ` → ${new URL(res.url).host}${new URL(res.url).search ? '?…' : ''}` : '');
const items = (text) => (text.match(/<item[\s>]/gi) || []).length;
const where = (url) => {
	try {
		const u = new URL(url);
		return `${u.host}${u.pathname.length > 70 ? u.pathname.slice(0, 70) + '…' : u.pathname}`;
	} catch {
		return url.slice(0, 90);
	}
};

/** What the upstream answers the relay (the relay's own User-Agent, no Origin, no Referer). */
async function upstream(kind, url, extra = {}) {
	const headers = { 'user-agent': UA, accept: '*/*', 'accept-encoding': 'identity', ...extra };
	if (kind === 'audio') headers.range = 'bytes=0-1023';
	const res = await fetch(url, { headers, redirect: 'follow', signal: signal() });
	const line = `${describe(res)}${moved(res, url)}`;
	if (kind === 'feed' || kind === 'json') {
		const text = await res.text();
		return `${line}, ${text.length} chars${kind === 'feed' ? `, ${items(text)} items` : ''}`;
	}
	if (res.body) await res.body.cancel();
	return line;
}

/** What the deployment's relay answers for the same address. */
async function relay(kind, url) {
	const res = await fetch(`${origin}/api/proxy?kind=${kind}&url=${encodeURIComponent(url)}`, { headers: { 'user-agent': UA }, signal: signal() });
	if (!res.ok) {
		const body = await res.text();
		let error = body.slice(0, 200);
		try {
			error = JSON.parse(body).error || error;
		} catch {
			/* not JSON */
		}
		return `${res.status} ${error}`;
	}
	const tile = res.headers.get('x-aura-image');
	if (kind === 'feed') {
		const text = await res.text();
		return `${describe(res)}, ${text.length} chars, ${items(text)} items`;
	}
	if (res.body) await res.body.cancel();
	return `${describe(res)}${tile ? ` (${tile})` : ''}`;
}

/** An <img> in the app: no Origin, with and without the Referer the browser would send. */
async function image(url) {
	const lines = [];
	for (const [label, headers] of [['no referer', {}], ['referer', { referer: `${origin}/` }]]) {
		try {
			const res = await fetch(url, { headers: { 'user-agent': UA, ...headers }, redirect: 'follow', signal: signal() });
			const corp = res.headers.get('cross-origin-resource-policy');
			lines.push(`${label}: ${describe(res)}${corp ? ` CORP=${corp}` : ''}${moved(res, url)}`);
			if (res.body) await res.body.cancel();
		} catch (err) {
			lines.push(`${label}: ${String((err && err.message) || err)}`);
		}
	}
	return lines.join(' | ');
}

/** A page or feed read the way the relay reads it: every header, then what it points to. */
async function page(url) {
	const res = await fetch(url, { headers: { 'user-agent': UA, accept: '*/*', 'accept-encoding': 'identity' }, redirect: 'follow', signal: signal() });
	const lines = [`${describe(res)}${moved(res, url)}`];
	for (const [name, value] of res.headers) if (name !== 'set-cookie') lines.push(`  ${name}: ${value.slice(0, 160)}`);
	const text = await res.text();
	const enclosures = [...text.matchAll(/<enclosure\b[^>]*\burl\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
	if (enclosures.length) lines.push(`  ${enclosures.length} enclosures, first: ${enclosures.slice(0, 3).map(where).join(' , ')}`);
	const links = [...text.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0].replace(/\s+/g, ' ')).filter((tag) => /alternate|rss|atom|feed|podcast/i.test(tag));
	if (links.length) lines.push(`  links: ${links.slice(0, 8).join(' ')}`.slice(0, 1500));
	if (!enclosures.length && !links.length) lines.push(`  body: ${text.replace(/\s+/g, ' ').slice(0, 600)}`);
	return lines.join('\n');
}

for (const line of spec.split('\n').map((l) => l.trim()).filter(Boolean)) {
	const match = /^(\w+)\s+(\S+)$/.exec(line);
	if (!match) {
		console.log(`?      ${line}  (expected "<kind url>")`);
		continue;
	}
	const [, kind, url] = match;
	try {
		if (kind === 'image') {
			console.log(`image  ${url}\n       upstream ${await image(url)}\n       relay    ${await relay(kind, url)}`);
			continue;
		}
		if (kind === 'page') {
			console.log(`page   ${url}\n${await page(url)}`);
			continue;
		}
		console.log(`${kind.padEnd(6)} ${url}\n       upstream ${await upstream(kind, url)}`);
		if (kind === 'audio') {
			console.log(`       +Origin  ${await upstream(kind, url, { origin })}`);
			console.log(`       +Referer ${await upstream(kind, url, { referer: `${origin}/` })}`);
			console.log(`       +SC ref  ${await upstream(kind, url, { referer: 'https://soundcloud.com/' })}`);
		}
		console.log(`       relay    ${await relay(kind, url)}`);
	} catch (err) {
		console.log(`${kind.padEnd(6)} ${url}\n       ${String((err && err.message) || err)}`);
	}
}
