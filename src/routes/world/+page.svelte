<script>
	// World — discovery across the worldwide sources: open-licensed music by "current" (genre),
	// the podcast chart of a store region, and live radio by country.
	import { onMount } from 'svelte';
	import { topPodcasts, radioCountries, stationsByCountry } from '$lib/sources/index.js';
	import { regionCode } from '$lib/sources/net.js';
	import { registerTracks } from '$lib/stores/worldRegistry.js';
	import { settings, setSetting } from '$lib/stores/settings.js';
	import { playTrack } from '$lib/stores/player.js';
	import { haptic } from '$lib/utils/haptics.js';
	import WorldResults from '$lib/components/WorldResults.svelte';
	import TrackRow from '$lib/components/TrackRow.svelte';
	import ShowRow from '$lib/components/ShowRow.svelte';
	import Icon from '$lib/components/Icon.svelte';

	const CURRENTS = [
		'Afrobeats', 'Highlife', 'Benga', 'Taarab', 'Soukous', 'Reggae', 'Dub', 'Cumbia', 'Samba', 'Bossa nova',
		'Flamenco', 'Rai', 'Qawwali', 'Hindustani', 'K-pop', 'City pop', 'Lo-fi', 'Ambient', 'Jazz', 'Blues',
		'Hip-hop', 'House', 'Techno', 'Folk', 'Celtic', 'Chanson', 'Balkan brass', 'Arabic pop', 'Gospel', 'Soul',
		'Funk', 'Disco', 'Rock', 'Metal', 'Indie', 'Classical'
	];
	const REGIONS = [
		['US', 'United States'], ['GB', 'United Kingdom'], ['KE', 'Kenya'], ['NG', 'Nigeria'], ['ZA', 'South Africa'],
		['GH', 'Ghana'], ['TZ', 'Tanzania'], ['UG', 'Uganda'], ['IN', 'India'], ['BR', 'Brazil'], ['FR', 'France'],
		['DE', 'Germany'], ['JP', 'Japan'], ['KR', 'South Korea'], ['MX', 'Mexico'], ['ES', 'Spain'], ['IT', 'Italy'],
		['TR', 'Turkey'], ['EG', 'Egypt'], ['SA', 'Saudi Arabia'], ['ID', 'Indonesia'], ['PH', 'Philippines'],
		['AU', 'Australia'], ['CA', 'Canada'], ['SE', 'Sweden'], ['NL', 'Netherlands'], ['AR', 'Argentina'],
		['CO', 'Colombia'], ['JM', 'Jamaica'], ['CN', 'China']
	];
	// Full-length recordings published before 1926: public domain in the United States.
	const ERAS = ['Blues', 'Jazz', 'Ragtime', 'Waltz', 'March', 'Polka', 'Foxtrot', 'Tango', 'Hawaiian', 'Gospel', 'Old-time', 'Country', 'Calypso', 'Klezmer', 'Opera', 'Vaudeville'];
	const TABS = [
		['music', 'Music', 'globe'],
		['heritage', 'Time Machine', 'clock'],
		['podcasts', 'Podcasts', 'mic'],
		['radio', 'Radio', 'radio']
	];

	let tab = 'music';
	let current = CURRENTS[0];
	let era = ERAS[0];
	let regionChoice = '';
	let shows = [];
	let showsState = 'idle';
	let showsError = '';
	let countries = [];
	let country = '';
	let stations = [];
	let stationsFor = null;
	let stationsState = 'idle';
	let stationsError = '';

	$: region = regionCode($settings.worldRegion);
	$: if (!regionChoice) regionChoice = region;
	$: if (tab === 'podcasts' && showsState === 'idle') loadShows(regionChoice);
	$: if (tab === 'radio' && !country && countries.length) country = countries.some((c) => c.code === region) ? region : countries[0].code;
	$: if (tab === 'radio' && country && country !== stationsFor) loadStations(country);
	$: stationIds = stations.map((t) => t.id);
	$: stationContext = { kind: 'playlist', id: `radio-${country}`, title: `Radio · ${country}` };

	async function loadShows(code) {
		showsState = 'loading';
		showsError = '';
		try {
			shows = (await topPodcasts(code, { limit: 14 })).shows;
			showsState = 'done';
		} catch (err) {
			showsState = 'error';
			showsError = String((err && err.message) || err);
		}
	}

	async function loadStations(code) {
		stationsFor = code;
		stationsState = 'loading';
		stationsError = '';
		try {
			stations = (await stationsByCountry(code, { limit: 24 })).tracks;
			registerTracks(stations);
			stationsState = 'done';
		} catch (err) {
			stations = [];
			stationsState = 'error';
			stationsError = String((err && err.message) || err);
		}
	}

	function changeRegion(value) {
		regionChoice = value;
		setSetting('worldRegion', value);
		showsState = 'idle';
		if (countries.some((c) => c.code === value)) country = value;
	}

	function playAll() {
		if (!stationIds.length) return;
		haptic('play');
		playTrack(stationIds[0], { queue: stationIds, context: stationContext });
	}

	onMount(async () => {
		try {
			countries = (await radioCountries()).slice(0, 80);
		} catch {
			countries = REGIONS.slice(0, 12).map(([code, name]) => ({ code, name, stations: 0 }));
		}
	});
</script>

<div class="page">
	<header>
		<h1>World</h1>
		<p class="muted lead">Open music catalogs, podcasts and live radio from everywhere — searched at once and played right here.</p>
		<div class="tabs" role="tablist">
			{#each TABS as [id, label, icon] (id)}
				<button class="chip" role="tab" aria-selected={tab === id} on:click={() => { haptic('tap'); tab = id; }}><Icon name={icon} size={14} /> {label}</button>
			{/each}
		</div>
	</header>

	{#if tab === 'music'}
		<div class="chips">
			{#each CURRENTS as name (name)}<button class="chip" aria-pressed={current === name} on:click={() => { haptic('select'); current = name; }}>{name}</button>{/each}
		</div>
		<WorldResults query={current} kinds={['music']} heading={`${current} · open music`} on:search={(e) => (current = e.detail.query)} />

	{:else if tab === 'heritage'}
		<p class="muted lead">Full-length recordings published before 1926 — in the public domain in the United States, free to play, download and keep. Every disc comes from the Internet Archive's 78 rpm collection.</p>
		<div class="chips">
			{#each ERAS as name (name)}<button class="chip" aria-pressed={era === name} on:click={() => { haptic('select'); era = name; }}>{name}</button>{/each}
		</div>
		<WorldResults query={era} sources={['heritage']} heading={`${era} · before 1926`} showLicenceFilter={false} on:search={(e) => (era = e.detail.query)} />

	{:else if tab === 'podcasts'}
		<label class="region">
			<span class="muted">Top chart for</span>
			<select value={regionChoice} on:change={(e) => changeRegion(e.currentTarget.value)}>
				{#each REGIONS as [code, name] (code)}<option value={code}>{name}</option>{/each}
			</select>
		</label>
		{#if showsState === 'loading'}
			<p class="muted empty">Loading the chart…</p>
		{:else if showsState === 'error'}
			<p class="muted empty">The chart could not be loaded: {showsError}</p>
		{:else if !shows.length}
			<p class="muted empty">No chart for this region.</p>
		{:else}
			<p class="muted note">Tap a show to read its public feed; episodes stream or download for offline listening.</p>
			{#each shows as show (show.id)}<ShowRow {show} country={regionChoice} />{/each}
		{/if}

	{:else}
		<label class="region">
			<span class="muted">Stations in</span>
			<select value={country} on:change={(e) => (country = e.currentTarget.value)}>
				{#each countries as c (c.code)}<option value={c.code}>{c.name}{c.stations ? ` · ${c.stations}` : ''}</option>{/each}
			</select>
		</label>
		{#if stationsState === 'loading'}
			<p class="muted empty">Tuning in…</p>
		{:else if stationsState === 'error'}
			<p class="muted empty">The radio directory could not be reached: {stationsError}</p>
		{:else if !stations.length}
			<p class="muted empty">No https stations listed for this country yet.</p>
		{:else}
			<div class="row">
				<span class="muted">{stations.length} live station{stations.length === 1 ? '' : 's'}</span>
				<button class="btn primary sm" on:click={playAll}><Icon name="play" size={14} /> Play all</button>
			</div>
			<div role="list">
				{#each stations as t (t.id)}<TrackRow track={t} showSource queue={stationIds} context={stationContext} />{/each}
			</div>
			<p class="muted note">Only stations with a secure (https) stream are listed; station data from the Radio Browser community directory.</p>
		{/if}
	{/if}
</div>

<style>
	.page {
		padding: 16px 18px 160px;
	}
	header h1 {
		margin: 0 0 4px;
		font-size: 26px;
		font-weight: 800;
		letter-spacing: -0.02em;
	}
	.lead {
		margin: 0 0 12px;
		font-size: 13px;
		line-height: 1.45;
	}
	.tabs,
	.chips {
		display: flex;
		gap: 8px;
		overflow-x: auto;
		scrollbar-width: none;
		margin: 0 -18px;
		padding: 0 18px;
	}
	.tabs::-webkit-scrollbar,
	.chips::-webkit-scrollbar {
		display: none;
	}
	.chips {
		margin-top: 14px;
	}
	.region {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-top: 14px;
		font-size: 13px;
	}
	.region select {
		flex: 1;
		min-width: 0;
		height: 38px;
		padding: 0 10px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text);
		font: inherit;
		font-size: 14px;
	}
	.region select option {
		background: var(--bg-2);
		color: var(--text);
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin: 14px 0 6px;
		font-size: 13px;
	}
	.sm {
		height: 34px;
		padding: 0 12px;
		font-size: 13px;
	}
	.empty {
		margin: 28px 0;
		text-align: center;
	}
	.note {
		font-size: 12px;
		margin: 12px 0 0;
	}
</style>
