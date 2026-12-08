<script>
	// Worldwide results for one query: every source is asked in parallel, results and status
	// fill in as they arrive, and the related searches are derived from what came back.
	import { onDestroy, createEventDispatcher } from 'svelte';
	import { SOURCES, searchWorld, relatedSearches } from '../sources/index.js';
	import { regionCode } from '../sources/net.js';
	import { registerTracks } from '../stores/worldRegistry.js';
	import { settings, setSetting } from '../stores/settings.js';
	import { trackMap } from '../stores/catalog.js';
	import { library } from '../stores/library.js';
	import { playTrack } from '../stores/player.js';
	import { openSheet } from '../stores/ui.js';
	import { haptic } from '../utils/haptics.js';
	import TrackRow from './TrackRow.svelte';
	import ShowRow from './ShowRow.svelte';
	import Icon from './Icon.svelte';

	export let query = '';
	/** Which kinds of source to ask: any of 'music', 'podcast', 'radio'. */
	export let kinds = ['music', 'podcast', 'radio'];
	/** Exact source ids to ask instead of whole kinds (e.g. ['heritage']). */
	export let sources = null;
	export let heading = 'Worldwide';
	export let showLicenceFilter = true;

	let term = '';
	let lastQuery = null;
	let lastOffline = false;
	let controller = null;
	let state = null;
	let related = [];
	const dispatch = createEventDispatcher();

	$: enabled = sources || SOURCES.filter((s) => kinds.includes(s.kind)).map((s) => s.id);
	$: country = regionCode($settings.worldRegion);
	$: commercialOnly = $settings.worldCommercialOnly !== false;
	$: offlineMode = Boolean($settings.offlineMode);
	$: fullOnly = Boolean($settings.worldFullLengthOnly);
	$: if (query !== lastQuery || offlineMode !== lastOffline) {
		lastQuery = query;
		lastOffline = offlineMode;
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
	// Full-length recordings first; the 30-second previews of commercial songs are kept apart.
	$: fullTracks = tracks.filter((t) => !t.preview);
	$: previewTracks = tracks.filter((t) => t.preview);
	$: fullIds = fullTracks.map((t) => t.id);
	$: previewIds = previewTracks.map((t) => t.id);
	$: stationIds = stations.map((t) => t.id);
	$: context = { kind: 'search', id: 'world', title: `Worldwide: ${state ? state.query : term}` };
	$: previewContext = { kind: 'search', id: 'world-previews', title: `Previews: ${state ? state.query : term}` };
	$: radioContext = { kind: 'search', id: 'world-radio', title: `Radio: ${state ? state.query : term}` };
	// Offline mode: nothing is asked of the network; the downloaded tracks answer instead.
	$: offlineTracks = offlineMode ? downloadedMatching(term) : [];

	function downloadedMatching(value) {
		const words = String(value || '').toLowerCase().split(/\s+/).filter((w) => w.length > 1);
		return $library.downloads
			.map((d) => $trackMap[d.id])
			.filter((t) => t && (!words.length || words.some((w) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(w))));
	}

	async function run(value) {
		if (controller) controller.abort();
		const text = String(value || '').trim();
		if (offlineMode || text.length < 2 || !enabled.length) {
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
		if (!fullIds.length) return;
		haptic('play');
		playTrack(fullIds[0], { queue: fullIds, context });
	}

	function playOffline() {
		if (!offlineTracks.length) return;
		haptic('play');
		playTrack(offlineTracks[0].id, { queue: offlineTracks.map((t) => t.id), context: { kind: 'playlist', id: 'offline', title: 'Offline' } });
	}

	/** Look for full-length recordings of the song behind a 30-second preview. */
	function findFull(track) {
		haptic('select');
		openSheet('full', { trackId: track.id });
	}

	onDestroy(() => controller && controller.abort());
</script>

<section class="world">
	<header>
		<h2><Icon name="globe" size={15} /> {heading}</h2>
		{#if !offlineMode}
			<button class="chip" aria-pressed={fullOnly} title="Hide the 30-second previews of commercial songs" on:click={() => setSetting('worldFullLengthOnly', !fullOnly)}>Full-length only</button>
			{#if showLicenceFilter}
				<button class="chip" aria-pressed={commercialOnly} title="Hide licences that forbid commercial reuse (NC) or derivatives (ND)" on:click={() => setSetting('worldCommercialOnly', !commercialOnly)}>
					{commercialOnly ? 'Commercial-use licences' : 'All licences'}
				</button>
			{/if}
		{/if}
	</header>

	{#if offlineMode}
		<p class="muted count">Offline mode · {offlineTracks.length} downloaded track{offlineTracks.length === 1 ? '' : 's'}{term ? ` for “${term}”` : ''}</p>
		{#if offlineTracks.length}
			<div class="row">
				<h3>On this device</h3>
				<button class="btn sm" on:click={playOffline}><Icon name="play" size={14} /> Play all</button>
			</div>
			<div role="list">
				{#each offlineTracks as t (t.id)}<TrackRow track={t} showSource queue={offlineTracks.map((x) => x.id)} context={{ kind: 'playlist', id: 'offline', title: 'Offline' }} />{/each}
			</div>
		{:else}
			<p class="muted empty">Nothing downloaded matches. Turn off Offline mode in Settings to search the world's catalogs again.</p>
		{/if}
	{:else if !state}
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

		{#if fullTracks.length}
			<div class="row">
				<h3>Full-length songs</h3>
				{#if fullTracks.length > 1}<button class="btn sm" on:click={playAll}><Icon name="play" size={14} /> Play all</button>{/if}
			</div>
			<div role="list">
				{#each fullTracks as t (t.id)}<TrackRow track={t} showSource queue={fullIds} {context} />{/each}
			</div>
		{/if}

		{#if previewTracks.length && !fullOnly}
			<div class="row">
				<h3>30-second previews</h3>
				<button class="btn sm" on:click={() => findFull(previewTracks[0])}><Icon name="search" size={14} /> Find full versions</button>
			</div>
			<p class="muted note">Commercial songs are only licensed here as previews. “Find full versions” searches the open catalogs for the same song — a cover, a live take or a public-domain original.</p>
			<div role="list">
				{#each previewTracks as t (t.id)}<TrackRow track={t} showSource queue={previewIds} context={previewContext} />{/each}
			</div>
		{:else if previewTracks.length && fullOnly}
			<p class="muted note">{previewTracks.length} commercial song{previewTracks.length === 1 ? ' is' : 's are'} hidden: only 30-second previews are licensed for them. Turn off “Full-length only” to see them.</p>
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
			Full tracks come from Openverse (Jamendo, Freesound, Wikimedia Commons), the Internet Archive and ccMixter under Creative Commons licences, and from Heritage: recordings published before 1926, which are in the public domain in the United States. Commercial songs appear as 30-second previews provided courtesy of iTunes. Podcasts play from the publisher's own feed. Radio is live and cannot be saved.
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
