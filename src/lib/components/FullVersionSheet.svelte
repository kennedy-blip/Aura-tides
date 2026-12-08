<script>
	// "Find a full-length version": a commercial song only has a 30-second preview here, so the
	// open catalogs are searched for the same song — a cover, a live take, a public-domain
	// original — and the answers are ranked by how well title and artist agree.
	import { onDestroy } from 'svelte';
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import TrackRow from './TrackRow.svelte';
	import { trackMap, assetUrl } from '../stores/catalog.js';
	import { searchWorld, fullVersionQueries, rankFullVersions } from '../sources/index.js';
	import { registerTracks } from '../stores/worldRegistry.js';
	import { sheetPayload, closeSheet } from '../stores/ui.js';

	/** The sources that carry whole songs (never the preview store). */
	const FULL_SOURCES = ['openverse', 'archive', 'ccmixter', 'heritage'];

	export let open = false;
	let controller = null;
	let state = 'idle'; // idle | loading | done | error
	let matches = [];
	let searched = '';
	let error = '';
	let lastId = null;

	$: id = $sheetPayload && $sheetPayload.trackId;
	$: track = id ? $trackMap[id] : null;
	$: if (open && track && track.id !== lastId) {
		lastId = track.id;
		run(track);
	}
	$: if (!open && lastId !== null) {
		lastId = null;
		if (controller) controller.abort();
		state = 'idle';
		matches = [];
	}
	$: matchIds = matches.map((t) => t.id);
	$: context = { kind: 'search', id: `full:${track ? track.id : ''}`, title: `Full versions of ${track ? track.title : ''}` };

	async function run(preview) {
		if (controller) controller.abort();
		controller = new AbortController();
		const { signal } = controller;
		const queries = fullVersionQueries(preview);
		state = 'loading';
		matches = [];
		error = '';
		searched = queries.join('” and “');
		try {
			const answers = await Promise.all(queries.map((query) => searchWorld(query, { sources: FULL_SOURCES, commercialOnly: false, signal }).catch(() => null)));
			if (signal.aborted) return;
			const found = answers.filter(Boolean).flatMap((answer) => answer.tracks);
			registerTracks(found);
			matches = rankFullVersions(preview, found);
			state = 'done';
		} catch (err) {
			if (signal.aborted) return;
			state = 'error';
			error = String((err && err.message) || err);
		}
	}

	onDestroy(() => controller && controller.abort());
</script>

<Sheet title="Full-length versions" {open} on:close={closeSheet}>
	{#if track}
		<div class="head">
			{#if track.artwork}<img src={assetUrl(track.artwork)} alt="" width="48" height="48" />{:else}<span class="ph"><Icon name="wave" /></span>{/if}
			<span><b class="truncate">{track.title}</b><span class="muted truncate">{track.artist} · 30-second preview</span></span>
		</div>
		{#if state === 'loading'}
			<p class="muted small">Searching the open catalogs for “{searched}”…</p>
		{:else if state === 'error'}
			<p class="muted small">The catalogs could not be reached: {error}</p>
		{:else if state === 'done' && !matches.length}
			<p class="muted small">No full-length recording of this song was found in the open catalogs. The preview stays playable; the store page has the original.</p>
		{:else if matches.length}
			<p class="muted small">{matches.length} full-length recording{matches.length === 1 ? '' : 's'}, best match first. Tap one to play or download it.</p>
			<div role="list">
				{#each matches as t (t.id)}<TrackRow track={t} showSource queue={matchIds} {context} />{/each}
			</div>
		{/if}
		{#if track.sourceUrl}
			<a class="action" href={track.sourceUrl} target="_blank" rel="noopener noreferrer"><Icon name="external" size={20} /> Open the store page</a>
		{/if}
	{/if}
</Sheet>

<style>
	.head {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-bottom: 12px;
	}
	.head img,
	.ph {
		width: 48px;
		height: 48px;
		border-radius: 12px;
		object-fit: cover;
		flex: 0 0 auto;
	}
	.ph {
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--surface-2);
	}
	.head span:last-child {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.head b {
		font-size: 15px;
	}
	.head span span {
		font-size: 12px;
	}
	.small {
		font-size: 12px;
		margin: 6px 8px;
		line-height: 1.5;
	}
	.action {
		display: flex;
		align-items: center;
		gap: 12px;
		width: 100%;
		padding: 11px 8px;
		margin-top: 8px;
		border-radius: 12px;
		text-align: left;
		font-size: 14px;
		font-weight: 550;
	}
	.action:hover {
		background: var(--surface);
	}
</style>
