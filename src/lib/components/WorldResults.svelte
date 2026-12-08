<script>
	// Worldwide results for one query: every source is asked in parallel, results and status
	// fill in as they arrive, and the related searches are derived from what came back.
	import { onDestroy, createEventDispatcher } from 'svelte';
	import { SOURCES, searchWorld, relatedSearches } from '../sources/index.js';
	import { regionCode } from '../sources/net.js';
	import { registerTracks } from '../stores/worldRegistry.js';
	import { settings, setSetting } from '../stores/settings.js';
	import { playTrack } from '../stores/player.js';
	import { haptic } from '../utils/haptics.js';
	import TrackRow from './TrackRow.svelte';
	import ShowRow from './ShowRow.svelte';
	import Icon from './Icon.svelte';

	export let query = '';
	/** Which kinds of source to ask: any of 'music', 'podcast', 'radio'. */
	export let kinds = ['music', 'podcast', 'radio'];
	export let heading = 'Worldwide';
	export let showLicenceFilter = true;

	let term = '';
	let lastQuery = null;
	let controller = null;
	let state = null;
	let related = [];
	const dispatch = createEventDispatcher();

	$: enabled = SOURCES.filter((s) => kinds.includes(s.kind)).map((s) => s.id);
	$: country = regionCode($settings.worldRegion);
	$: commercialOnly = $settings.worldCommercialOnly !== false;
	$: if (query !== lastQuery) {
		lastQuery = query;
		term = query;
		run(term);
	}
	$: status = state ? SOURCES.filter((s) => state.status[s.id]).map((s) => ({ id: s.id, label: s.label, hint: s.hint, ...state.status[s.id] })) : [];
	$: loading = status.some((s) => s.state === 'loading');
	$: tracks = state ? state.tracks : [];
	$: shows = state ? state.shows : [];
	$: stations = state ? state.stations : [];
	$: total = tracks.length + shows.length + stations.length;
	$: failed = status.length > 0 && status.every((s) => s.state === 'error');
	$: trackIds = tracks.map((t) => t.id);
	$: stationIds = stations.map((t) => t.id);
	$: context = { kind: 'search', id: 'world', title: `Worldwide: ${state ? state.query : term}` };
	$: radioContext = { kind: 'search', id: 'world-radio', title: `Radio: ${state ? state.query : term}` };

	async function run(value) {
		if (controller) controller.abort();
		const text = String(value || '').trim();
		if (text.length < 2 || !enabled.length) {
			state = null;
			related = [];
			controller = null;
			return;
		}
		controller = new AbortController();
		const { signal } = controller;
		// Every enabled source starts out loading, so the page never shows an empty count.
		state = { query: text, status: Object.fromEntries(enabled.map((id) => [id, { state: 'loading', count: 0 }])), tracks: [], shows: [], stations: [] };
		related = [];
		const apply = (snapshot) => {
			if (signal.aborted) return;
			state = snapshot;
			registerTracks([...snapshot.tracks, ...snapshot.stations]);
			related = relatedSearches(text, snapshot);
		};
		apply(await searchWorld(text, { sources: enabled, country, commercialOnly, signal, onUpdate: apply }));
	}

	function search(value) {
		haptic('select');
		term = value;
		lastQuery = value; // the page's own query follows; it must not start a second search
		run(value);
		dispatch('search', { query: value });
	}

	function playAll() {
		if (!trackIds.length) return;
		haptic('play');
		playTrack(trackIds[0], { queue: trackIds, context });
	}

	onDestroy(() => controller && controller.abort());
</script>

<section class="world">
	<header>
		<h2><Icon name="globe" size={15} /> {heading}</h2>
		{#if showLicenceFilter}
			<button class="chip" aria-pressed={commercialOnly} title="Hide licences that forbid commercial reuse (NC) or derivatives (ND)" on:click={() => setSetting('worldCommercialOnly', !commercialOnly)}>
				{commercialOnly ? 'Commercial-use licences' : 'All licences'}
			</button>
		{/if}
	</header>

	{#if !state}
		<p class="muted empty">Search a song, an artist, a podcast or a station — AURA-TIDES asks open music catalogs around the world at once.</p>
	{:else}
		{#if related.length}
			<div class="related">
				<span class="muted">Related searches</span>
				<div class="chips">
					{#each related as item (item.label)}<button class="chip" on:click={() => search(item.query)}>{item.label}</button>{/each}
				</div>
			</div>
		{/if}

		<p class="muted count">
			{#if loading}Searching the world's open catalogs…{:else}{total} result{total === 1 ? '' : 's'} for “{state.query}”{/if}
		</p>
		<div class="chips">
			{#each status as s (s.id)}
				<span class="chip status" class:bad={s.state === 'error'} title={s.state === 'error' ? `${s.hint} — ${s.error}` : s.hint}>
					{s.label}{s.state === 'done' ? ` · ${s.count}` : s.state === 'error' ? ' · unavailable' : ' · …'}
				</span>
			{/each}
		</div>

		{#if failed}
			<p class="muted empty">None of the worldwide sources could be reached. Check the connection, or try again in a moment.</p>
		{:else if !loading && !total}
			<p class="muted empty">No source had anything for “{state.query}”. Try another spelling or a related search.</p>
		{/if}

		{#if tracks.length}
			<div class="row">
				<h3>Songs</h3>
				{#if tracks.length > 1}<button class="btn sm" on:click={playAll}><Icon name="play" size={14} /> Play all</button>{/if}
			</div>
			<div role="list">
				{#each tracks as t (t.id)}<TrackRow track={t} showSource queue={trackIds} {context} />{/each}
			</div>
		{/if}

		{#if shows.length}
			<h3>Podcasts</h3>
			{#each shows as show (show.id)}<ShowRow {show} {country} />{/each}
		{/if}

		{#if stations.length}
			<h3>Live radio</h3>
			<div role="list">
				{#each stations as t (t.id)}<TrackRow track={t} showSource queue={stationIds} context={radioContext} />{/each}
			</div>
		{/if}

		<p class="muted note">
			Full tracks come from Openverse (Jamendo, Freesound, Wikimedia Commons), the Internet Archive and ccMixter under Creative Commons licences. Commercial songs appear as 30-second previews provided courtesy of iTunes. Podcasts play from the publisher's own feed. Radio is live and cannot be saved.
		</p>
	{/if}
</section>

<style>
	.world {
		margin-top: 22px;
		padding-top: 14px;
		border-top: 1px solid var(--border);
	}
	header {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	h2 {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0;
		font-size: 12px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	h3 {
		margin: 16px 0 6px;
		font-size: 12px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}
	.row h3 {
		margin: 16px 0 6px;
	}
	.sm {
		height: 30px;
		padding: 0 10px;
		font-size: 12px;
	}
	.chips {
		display: flex;
		gap: 8px;
		overflow-x: auto;
		scrollbar-width: none;
		margin: 8px -18px 0;
		padding: 0 18px;
	}
	.chips::-webkit-scrollbar {
		display: none;
	}
	.related {
		margin-top: 12px;
		font-size: 12px;
	}
	.related .chips {
		margin-top: 6px;
	}
	.count {
		font-size: 12px;
		margin: 14px 0 0;
	}
	.status {
		color: var(--text-dim);
	}
	.status.bad {
		color: var(--danger);
	}
	.empty {
		margin: 22px 0;
		text-align: center;
	}
	.note {
		font-size: 11px;
		line-height: 1.5;
		margin: 16px 0 0;
	}
</style>
