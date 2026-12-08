<script>
	// Runtime Inspector: the acceptance dashboard.  Replays the Python golden vectors against
	// the JS mirrors and re-measures the live Web Audio graph (crossfade, EQ, gapless, loudness).
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import { assetUrl } from '../stores/catalog.js';
	import { checkFeatureParity, checkRecommendationParity } from '../engines/parity.js';
	import { measureCrossfade, measureEq, measureGapless, measureLoudness } from '../engines/measure.js';
	import { EQ_FREQUENCIES } from '../engines/equalizer.js';
	import { measureOps, dbStats } from '../db/idb.js';
	import { player, engine } from '../stores/player.js';

	export let open = false;
	let report = null;
	let running = false;
	let error = null;

	const fx = (n, d = 4) => (Number.isFinite(n) ? Number(n.toFixed(d)) : n);

	export async function run() {
		running = true;
		error = null;
		try {
			const [featuresGolden, recommendationGolden] = await Promise.all([
				fetch(assetUrl('catalog/golden_vectors.json'), { cache: 'no-cache' }).then((r) => r.json()),
				fetch(assetUrl('catalog/recommendation_golden.json'), { cache: 'no-cache' }).then((r) => r.json())
			]);
			const features = checkFeatureParity(featuresGolden);
			const recommendation = checkRecommendationParity(recommendationGolden);
			const crossfade = await measureCrossfade();
			const eq = await measureEq({ enabled: true, preampDb: 0, q: 1, bands: EQ_FREQUENCIES.map((f) => (f === 1000 ? 6 : 0)) });
			const gapless = await measureGapless();
			const loudness = measureLoudness();
			const idb = await measureOps(60);
			const stores = await dbStats();
			const p = $player;
			const eqPass = Math.abs(eq[1].gainDb - 6) <= 0.3 && Math.abs(eq[0].gainDb) <= 0.3 && Math.abs(eq[2].gainDb) <= 0.3;
			report = {
				generatedAt: new Date().toISOString(),
				parity: {
					features: { ok: features.ok, compared: features.compared, maxDelta: features.maxDelta, elapsedMs: fx(features.elapsedMs, 1), mismatches: features.mismatches.slice(0, 8) },
					recommendation: { ok: recommendation.ok, sections: recommendation.sections, compared: recommendation.compared, maxDelta: recommendation.maxDelta, mismatches: recommendation.mismatches.slice(0, 8) }
				},
				crossfade: { start: crossfade.start.map((v) => fx(v)), mid: crossfade.mid.map((v) => fx(v)), end: crossfade.end.map((v) => fx(v)), pass: crossfade.pass },
				eq: { probes: eq.map((e) => ({ freq: e.freq, gainDb: fx(e.gainDb, 3) })), pass: eqPass },
				gapless: { maxError: gapless.maxError, gapSamples: gapless.gapSamples, boundary: gapless.boundary, pass: gapless.pass },
				loudness: { lufs: fx(loudness.lufs, 3), gainDb: fx(loudness.gainDb, 3), normalized: fx(loudness.normalized, 3), pass: loudness.pass },
				idb: { p50: fx(idb.p50, 3), p95: fx(idb.p95, 3), max: fx(idb.max, 3), pass: idb.pass, stores: stores.stores },
				playback: {
					tapToAudibleMs: p.metrics.tapToAudibleMs === null ? null : fx(p.metrics.tapToAudibleMs, 1),
					loadMs: p.metrics.loadMs === null ? null : fx(p.metrics.loadMs, 1),
					transitions: p.metrics.transitions,
					lastHandover: p.metrics.lastHandover,
					contextState: engine.context ? engine.context.state : 'none',
					sampleRate: engine.context ? engine.context.sampleRate : null,
					pass: p.metrics.tapToAudibleMs === null ? null : p.metrics.tapToAudibleMs < 300
				}
			};
			report.pass = report.parity.features.ok && report.parity.recommendation.ok && report.crossfade.pass && report.eq.pass && report.gapless.pass && report.loudness.pass && report.idb.pass && report.playback.pass !== false;
			if (typeof window !== 'undefined') window.__aura = { ...(window.__aura || {}), report };
		} catch (err) {
			error = String((err && err.message) || err);
		} finally {
			running = false;
		}
		return report;
	}

	$: if (open && !report && !running) run();

	const verdict = (v) => (v === null ? 'n/a' : v ? 'PASS' : 'FAIL');
</script>

<Sheet title="Runtime Inspector" {open} on:close>
	<div class="insp">
		<p class="muted intro">Golden vectors emitted by the Python references are replayed against the JS mirrors, and the live Web Audio graph is re-measured on this device.</p>
		<button class="btn primary" on:click={run} disabled={running}>
			<Icon name={running ? 'clock' : 'check'} size={18} /> {running ? 'Measuring…' : 'Run all checks'}
		</button>
		{#if error}<p class="fail">{error}</p>{/if}
		{#if report}
			<div class="verdict" class:ok={report.pass} class:bad={!report.pass}>{report.pass ? 'ALL CHECKS PASS' : 'ATTENTION NEEDED'}</div>

			<h3>Python ⇄ JS parity</h3>
			<div class="row"><span>Audio features / loudness / EQ reference</span><b class={report.parity.features.ok ? 'pass' : 'fail'}>{verdict(report.parity.features.ok)}</b></div>
			<div class="row"><span>Max |Δ| over {report.parity.features.compared} fields</span><b>{report.parity.features.maxDelta.toExponential(2)}</b></div>
			<div class="row"><span>Recommendation / radio / search ({report.parity.recommendation.sections} sections)</span><b class={report.parity.recommendation.ok ? 'pass' : 'fail'}>{verdict(report.parity.recommendation.ok)}</b></div>
			<div class="row"><span>Max |Δ| over {report.parity.recommendation.compared} fields</span><b>{report.parity.recommendation.maxDelta.toExponential(2)}</b></div>
			{#if report.parity.recommendation.mismatches.length}
				<pre class="mismatch">{JSON.stringify(report.parity.recommendation.mismatches, null, 1)}</pre>
			{/if}

			<h3>Crossfade (equal power)</h3>
			<div class="row"><span>Midpoint g₁, g₂</span><b class={report.crossfade.pass ? 'pass' : 'fail'}>{report.crossfade.mid.join(' / ')}</b></div>
			<div class="row"><span>Start → end</span><b>{report.crossfade.start.join(' / ')} → {report.crossfade.end.join(' / ')}</b></div>

			<h3>EQ · +6 dB @ 1 kHz, Q = 1</h3>
			{#each report.eq.probes as probe}
				<div class="row"><span>{probe.freq} Hz</span><b>{probe.gainDb >= 0 ? '+' : ''}{probe.gainDb.toFixed(3)} dB</b></div>
			{/each}
			<div class="row"><span>Verdict</span><b class={report.eq.pass ? 'pass' : 'fail'}>{verdict(report.eq.pass)}</b></div>

			<h3>Gapless continuity</h3>
			<div class="row"><span>Max sample error (2 s render)</span><b class={report.gapless.pass ? 'pass' : 'fail'}>{report.gapless.maxError.toExponential(2)}</b></div>
			<div class="row"><span>Samples off the waveform</span><b>{report.gapless.gapSamples}</b></div>

			<h3>Loudness normalisation</h3>
			<div class="row"><span>Test tone</span><b>{report.loudness.lufs} LUFS</b></div>
			<div class="row"><span>Gain → normalised</span><b class={report.loudness.pass ? 'pass' : 'fail'}>{report.loudness.gainDb >= 0 ? '+' : ''}{report.loudness.gainDb} dB → {report.loudness.normalized} LUFS</b></div>

			<h3>IndexedDB · aura_tides_db_v1</h3>
			<div class="row"><span>p50 / p95 / max</span><b class={report.idb.pass ? 'pass' : 'fail'}>{report.idb.p50} / {report.idb.p95} / {report.idb.max} ms</b></div>
			{#each Object.entries(report.idb.stores) as [name, info]}
				<div class="row"><span class="truncate">{name}</span><b>{info.records} rec · {(info.bytes / 1024).toFixed(1)} KB</b></div>
			{/each}

			<h3>Playback</h3>
			<div class="row"><span>Tap → audible</span><b class={report.playback.pass === false ? 'fail' : report.playback.pass ? 'pass' : ''}>{report.playback.tapToAudibleMs === null ? 'press play first' : `${report.playback.tapToAudibleMs} ms`}</b></div>
			<div class="row"><span>Fetch + decode</span><b>{report.playback.loadMs === null ? '—' : `${report.playback.loadMs} ms`}</b></div>
			<div class="row"><span>Context</span><b>{report.playback.contextState} · {report.playback.sampleRate || '—'} Hz</b></div>
			{#if report.playback.lastHandover}
				<div class="row"><span>Last hand-over</span><b>{report.playback.lastHandover.reason} · {report.playback.lastHandover.fadeSeconds.toFixed(2)} s</b></div>
				<div class="row"><span>Start drift</span><b>{report.playback.lastHandover.startDriftMs.toFixed(1)} ms</b></div>
			{/if}
		{/if}
	</div>
</Sheet>

<style>
	.insp {
		font-size: 13px;
	}
	.intro {
		margin: 0 0 12px;
	}
	h3 {
		margin: 18px 0 2px;
		font-size: 11px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.row {
		padding: 7px 0;
	}
	.row b {
		font-variant-numeric: tabular-nums;
		text-align: right;
	}
	.pass {
		color: var(--accent);
	}
	.fail {
		color: var(--danger);
	}
	.verdict {
		margin: 14px 0 0;
		padding: 10px;
		border-radius: 12px;
		text-align: center;
		font-weight: 800;
		letter-spacing: 0.08em;
		font-size: 12px;
	}
	.verdict.ok {
		background: color-mix(in srgb, var(--accent) 18%, transparent);
		color: var(--accent);
	}
	.verdict.bad {
		background: color-mix(in srgb, var(--danger) 18%, transparent);
		color: var(--danger);
	}
	.mismatch {
		max-height: 160px;
		overflow: auto;
		font-size: 11px;
		background: var(--surface);
		border-radius: 10px;
		padding: 8px;
	}
</style>
