<script>
	// Lyrics Sync Karaoke: per-word highlight driven by the playback position; tap a line to seek.
	import { tick } from 'svelte';
	import { player, seek } from '../stores/player.js';
	import { assetUrl } from '../stores/catalog.js';
	import { parseLrc, activeLine, wordProgress } from '../engines/lrc.js';
	import { haptic } from '../utils/haptics.js';

	export let track;
	let doc = null;
	let state = 'loading';
	let loadedFor = null;
	let container;
	let lineEls = [];
	let lastIdx = -2;

	async function load(t) {
		loadedFor = t.id;
		doc = null;
		state = 'loading';
		try {
			const res = await fetch(assetUrl(t.lyrics), { cache: 'no-cache' });
			if (!res.ok) throw new Error(`Lyrics unavailable (${res.status})`);
			const parsed = parseLrc(await res.text());
			if (loadedFor !== t.id) return;
			doc = parsed;
			state = parsed.lines.length ? 'ready' : 'empty';
		} catch (err) {
			if (loadedFor === t.id) state = 'error';
		}
	}

	$: if (track && track.lyrics && track.id !== loadedFor) load(track);
	$: lines = doc ? doc.lines : [];
	$: idx = activeLine(lines, $player.position);
	$: if (idx !== lastIdx && container) {
		lastIdx = idx;
		const el = lineEls[idx];
		if (el) tick().then(() => container.scrollTo({ top: el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' }));
	}
</script>

<div class="lyrics glass" bind:this={container} aria-live="off">
	{#if state === 'ready'}
		{#each lines as line, i (line.time)}
			<button class="line" class:active={i === idx} class:past={i < idx} bind:this={lineEls[i]} on:click={() => { haptic('select'); seek(line.time); }}>
				{#if i === idx && line.words.length}
					{#each line.words as w (w.time)}<span class="w" style="--p:{wordProgress(w, $player.position)}">{w.text + ' '}</span>{/each}
				{:else}
					{line.text}
				{/if}
			</button>
		{/each}
	{:else if state === 'loading'}
		<p class="muted">Loading lyrics…</p>
	{:else}
		<p class="muted">No synced lyrics for this track.</p>
	{/if}
</div>

<style>
	.lyrics {
		width: 100%;
		height: 100%;
		overflow-y: auto;
		scrollbar-width: none;
		border-radius: 28px;
		padding: 22px 20px;
		display: flex;
		flex-direction: column;
		gap: 6px;
		text-align: left;
	}
	.lyrics::-webkit-scrollbar {
		display: none;
	}
	.line {
		font-size: 19px;
		font-weight: 700;
		line-height: 1.3;
		color: var(--text-dim);
		opacity: 0.55;
		text-align: left;
		padding: 4px 0;
		transition: opacity 0.2s ease, transform 0.2s ease;
		transform-origin: left center;
	}
	.line.past {
		opacity: 0.35;
	}
	.line.active {
		opacity: 1;
		color: var(--text);
		font-size: 22px;
		transform: scale(1.02);
	}
	.w {
		background: linear-gradient(to right, var(--accent) calc(var(--p) * 100%), var(--text) 0);
		-webkit-background-clip: text;
		background-clip: text;
		color: transparent;
		white-space: pre-wrap;
	}
	p {
		margin: auto;
	}
</style>
