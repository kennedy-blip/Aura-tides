<script>
	// One podcast show: tap to read its public RSS feed and list the latest episodes.
	import { loadEpisodes } from '../sources/index.js';
	import { registerTracks } from '../stores/worldRegistry.js';
	import TrackRow from './TrackRow.svelte';
	import Icon from './Icon.svelte';

	export let show;
	export let country = '';
	let open = false;
	let loading = false;
	let error = '';
	let episodes = [];
	$: ids = episodes.map((t) => t.id);

	async function toggle() {
		if (open) {
			open = false;
			return;
		}
		open = true;
		if (episodes.length || loading) return;
		loading = true;
		error = '';
		try {
			const out = await loadEpisodes(show, { country, limit: 25 });
			episodes = out.tracks;
			registerTracks(episodes);
		} catch (err) {
			error = String((err && err.message) || err);
		} finally {
			loading = false;
		}
	}
</script>

<div class="show">
	<button class="head" aria-expanded={open} on:click={toggle}>
		{#if show.artwork}<img src={show.artwork} alt="" width="48" height="48" />{:else}<span class="ph" aria-hidden="true"><Icon name="mic" size={18} /></span>{/if}
		<span class="info">
			<b class="truncate">{show.title}</b>
			<span class="muted truncate">{show.author || 'Podcast'}{show.episodes ? ` · ${show.episodes} episodes` : ''}{show.genres && show.genres.length ? ` · ${show.genres[0]}` : ''}</span>
		</span>
		<span class="chev" class:open aria-hidden="true"><Icon name="chevron-down" size={18} /></span>
	</button>
	{#if open}
		{#if loading}
			<p class="muted small">Reading the publisher's feed…</p>
		{:else if error}
			<p class="muted small">This feed could not be read: {error}</p>
		{:else if !episodes.length}
			<p class="muted small">No episodes with audio in this feed.</p>
		{:else}
			<div role="list">
				{#each episodes as t (t.id)}<TrackRow track={t} showSource queue={ids} context={{ kind: 'playlist', id: show.id, title: show.title }} />{/each}
			</div>
		{/if}
	{/if}
</div>

<style>
	.show {
		border-bottom: 1px solid var(--border);
	}
	.head {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 8px 4px;
		text-align: left;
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
		background: linear-gradient(135deg, var(--accent), var(--accent-2));
		color: var(--accent-ink);
	}
	.info {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1;
	}
	.info b {
		font-size: 14px;
		font-weight: 600;
	}
	.info span {
		font-size: 12px;
	}
	.chev {
		color: var(--text-dim);
		transition: transform 0.2s ease;
	}
	.chev.open {
		transform: rotate(180deg);
	}
	.small {
		font-size: 12px;
		margin: 4px 8px 10px;
	}
</style>
