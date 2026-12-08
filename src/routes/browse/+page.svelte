<script>
	import { catalog, assetUrl, trackMap } from '$lib/stores/catalog.js';
	import { playContext, playTrack } from '$lib/stores/player.js';
	import TrackRow from '$lib/components/TrackRow.svelte';
	import Icon from '$lib/components/Icon.svelte';

	$: c = $catalog;
	$: allIds = c.tracks.map((t) => t.id);
	const cover = (ids, map) => {
		const t = map[ids[0]];
		return t ? t.artwork : '';
	};
</script>

<div class="page">
	<header>
		<h1>Browse</h1>
		<p class="muted">{c.tracks.length} tracks · {c.albums.length} albums · {c.artists.length} artists · bundled CC0 library</p>
		<a class="rooms glass" href="/rooms"><Icon name="users" size={18} /> <span><b>Listen together</b><span class="muted">Rooms — one host, everyone in sync</span></span> <Icon name="next" size={16} /></a>
	</header>

	<section>
		<h2>Playlists</h2>
		<div class="rail">
			{#each c.playlists as p (p.id)}
				<button class="card" on:click={() => playContext('playlist', p.id)} aria-label="Play playlist {p.title}">
					{#if cover(p.trackIds, $trackMap)}<img src={assetUrl(cover(p.trackIds, $trackMap))} alt="" width="132" height="132" />{/if}
					<b class="truncate">{p.title}</b>
					<span class="muted truncate">{p.trackIds.length} tracks</span>
				</button>
			{/each}
		</div>
	</section>

	<section>
		<h2>Albums</h2>
		<div class="grid">
			{#each c.albums as a (a.id)}
				<button class="card" on:click={() => playContext('album', a.id)} aria-label="Play album {a.title} by {a.artist}">
					<img src={assetUrl(a.artwork)} alt="" width="150" height="150" />
					<b class="truncate">{a.title}</b>
					<span class="muted truncate">{a.artist} · {a.year}</span>
				</button>
			{/each}
		</div>
	</section>

	<section>
		<h2>Artists</h2>
		<div class="chips">
			{#each c.artists as a (a.id)}
				<button class="chip" on:click={() => playContext('artist', a.id)}><Icon name="users" size={14} /> {a.name}</button>
			{/each}
		</div>
	</section>

	<section>
		<h2>Moods</h2>
		<div class="chips">
			{#each c.moods as m (m)}<button class="chip" on:click={() => playContext('mood', m)}>{m}</button>{/each}
		</div>
	</section>

	<section>
		<h2>Genres</h2>
		<div class="chips">
			{#each c.genres as g (g)}<button class="chip" on:click={() => playContext('genre', g)}>{g}</button>{/each}
		</div>
	</section>

	<section>
		<h2>All tracks</h2>
		<div role="list">
			{#each c.tracks as t (t.id)}
				<TrackRow track={t} queue={allIds} context={{ kind: 'catalog', id: 'all', title: 'All tracks' }} />
			{/each}
		</div>
	</section>
</div>

<style>
	.page {
		padding: 16px 18px 160px;
	}
	header h1 {
		margin: 0;
		font-size: 26px;
		font-weight: 800;
		letter-spacing: -0.02em;
	}
	header p {
		margin: 2px 0 0;
		font-size: 12px;
	}
	.rooms {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-top: 14px;
		padding: 12px 14px;
		border-radius: 16px;
		color: var(--accent);
	}
	.rooms span {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-width: 0;
		color: var(--text);
	}
	.rooms b {
		font-size: 14px;
	}
	.rooms span span {
		font-size: 12px;
	}
	h2 {
		margin: 20px 0 8px;
		font-size: 12px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.rail {
		display: flex;
		gap: 12px;
		overflow-x: auto;
		scrollbar-width: none;
		margin: 0 -18px;
		padding: 0 18px;
	}
	.rail::-webkit-scrollbar {
		display: none;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 14px 12px;
	}
	.card {
		display: flex;
		flex-direction: column;
		gap: 2px;
		text-align: left;
		min-width: 0;
		flex: 0 0 132px;
	}
	.grid .card {
		flex: 1 1 auto;
	}
	.card img {
		width: 100%;
		height: auto;
		aspect-ratio: 1;
		border-radius: 14px;
		object-fit: cover;
		margin-bottom: 4px;
		box-shadow: 0 10px 24px rgba(0, 0, 0, 0.3);
	}
	.card b {
		font-size: 14px;
		font-weight: 650;
	}
	.card span {
		font-size: 12px;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
</style>
