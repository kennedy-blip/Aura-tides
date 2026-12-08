<script>
	import { catalog, trackMap, albumMap, artistMap, playlistMap, assetUrl } from '$lib/stores/catalog.js';
	import { search } from '$lib/engines/recommendMirror.js';
	import { playContext, playTrack } from '$lib/stores/player.js';
	import TrackRow from '$lib/components/TrackRow.svelte';
	import WorldResults from '$lib/components/WorldResults.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import { onDestroy } from 'svelte';

	let query = '';
	let genre = '';
	// The on-device search answers at once; the worldwide sources are asked once typing pauses.
	let debounced = '';
	let timer = null;
	$: {
		clearTimeout(timer);
		const text = query.trim();
		timer = setTimeout(() => (debounced = text), 450);
	}
	onDestroy(() => clearTimeout(timer));
	$: c = $catalog;
	$: hasFilter = Boolean(genre);
	$: results = query.trim() || hasFilter ? search(query, c.tracks, c.albums, c.artists, c.playlists, hasFilter ? { genre } : null) : null;
	$: tracks = results ? results.tracks.map((r) => $trackMap[r.id]).filter(Boolean) : [];
	$: albums = results ? results.albums.map((r) => $albumMap[r.id]).filter(Boolean) : [];
	$: artists = results ? results.artists.map((r) => $artistMap[r.id]).filter(Boolean) : [];
	$: playlists = results ? results.playlists.map((r) => $playlistMap[r.id]).filter(Boolean) : [];
	$: total = tracks.length + albums.length + artists.length + playlists.length;
	$: trackIds = tracks.map((t) => t.id);
</script>

<div class="page">
	<header>
		<div class="field glass">
			<Icon name="search" size={18} />
			<input type="text" bind:value={query} placeholder="Songs, albums, artists — typos welcome" aria-label="Search" autocomplete="off" />
			{#if query}<button class="icon-btn sm" aria-label="Clear search" on:click={() => (query = '')}><Icon name="close" size={16} /></button>{/if}
		</div>
		<div class="chips">
			<button class="chip" aria-pressed={genre === ''} on:click={() => (genre = '')}>All genres</button>
			{#each c.genres as g (g)}<button class="chip" aria-pressed={genre === g} on:click={() => (genre = genre === g ? '' : g)}>{g}</button>{/each}
		</div>
	</header>

	{#if results}
		<p class="muted count">{total} result{total === 1 ? '' : 's'}{genre ? ` in ${genre}` : ''}{results.tokens.length ? ` for “${results.tokens.join(' ')}”` : ''}</p>
		{#if !total}
			<p class="muted empty">Nothing matched. Try fewer words or clear the genre filter.</p>
		{/if}
		{#if tracks.length}
			<h2>Tracks</h2>
			<div role="list">
				{#each tracks as t (t.id)}<TrackRow track={t} queue={trackIds} context={{ kind: 'search', id: 'search', title: `Search: ${query || genre}` }} />{/each}
			</div>
		{/if}
		{#if albums.length}
			<h2>Albums</h2>
			{#each albums as a (a.id)}
				<button class="result" on:click={() => playContext('album', a.id)}>
					<img src={assetUrl(a.artwork)} alt="" width="44" height="44" />
					<span><b class="truncate">{a.title}</b><span class="muted truncate">{a.artist} · {a.year}</span></span>
				</button>
			{/each}
		{/if}
		{#if artists.length}
			<h2>Artists</h2>
			{#each artists as a (a.id)}
				<button class="result" on:click={() => playContext('artist', a.id)}>
					<span class="avatar"><Icon name="users" size={18} /></span>
					<span><b class="truncate">{a.name}</b><span class="muted truncate">{a.genres.join(' · ')}</span></span>
				</button>
			{/each}
		{/if}
		{#if playlists.length}
			<h2>Playlists</h2>
			{#each playlists as p (p.id)}
				<button class="result" on:click={() => playContext('playlist', p.id)}>
					<span class="avatar"><Icon name="queue" size={18} /></span>
					<span><b class="truncate">{p.title}</b><span class="muted truncate">{p.trackIds.length} tracks</span></span>
				</button>
			{/each}
		{/if}
	{:else}
		<p class="muted empty">Search runs entirely on this device — the same engine as the server, bit for bit.</p>
	{/if}

	{#if query.trim().length >= 2}
		<WorldResults query={debounced} on:search={(e) => (query = e.detail.query)} />
	{/if}
</div>

<style>
	.page {
		padding: 16px 18px 160px;
	}
	.field {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 46px;
		padding: 0 8px 0 14px;
		border-radius: 16px;
		color: var(--text-dim);
	}
	.field input {
		flex: 1;
		min-width: 0;
		background: none;
		border: 0;
		color: var(--text);
		font: inherit;
		font-size: 16px;
		outline: none;
	}
	.sm {
		width: 30px;
		height: 30px;
	}
	.chips {
		display: flex;
		gap: 8px;
		overflow-x: auto;
		scrollbar-width: none;
		margin: 12px -18px 0;
		padding: 0 18px;
	}
	.chips::-webkit-scrollbar {
		display: none;
	}
	.count {
		font-size: 12px;
		margin: 14px 0 0;
	}
	.empty {
		margin: 26px 0;
		text-align: center;
	}
	h2 {
		margin: 18px 0 6px;
		font-size: 12px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.result {
		display: flex;
		align-items: center;
		justify-content: flex-start;
		gap: 10px;
		width: 100%;
		padding: 6px 4px;
		text-align: left;
	}
	.result + .result {
		border-top: 1px solid var(--border);
	}
	.result img,
	.avatar {
		width: 44px;
		height: 44px;
		border-radius: 10px;
		object-fit: cover;
		flex: 0 0 auto;
	}
	.avatar {
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--surface-2);
		color: var(--text-dim);
	}
	.result span:last-child {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.result b {
		font-size: 14px;
		font-weight: 600;
	}
	.result span span {
		font-size: 12px;
	}
</style>
