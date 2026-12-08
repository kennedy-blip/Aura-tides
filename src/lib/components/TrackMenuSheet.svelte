<script>
	// Per-track actions: play next, queue, playlists, offline download.
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import { trackMap, assetUrl } from '../stores/catalog.js';
	import { addToQueue, playNextInQueue } from '../stores/player.js';
	import { library, addToPlaylist, removeFromPlaylist, createPlaylist } from '../stores/library.js';
	import { downloads, downloadTrack, removeDownload, cancelDownload } from '../stores/downloads.js';
	import { sheetPayload, closeSheet, showToast, openSheet } from '../stores/ui.js';
	import { haptic } from '../utils/haptics.js';

	export let open = false;
	let newTitle = '';

	$: id = $sheetPayload && $sheetPayload.trackId;
	$: track = id ? $trackMap[id] : null;
	$: downloaded = track ? $library.downloads.some((d) => d.id === track.id) : false;
	$: busy = track ? $downloads.active[track.id] !== undefined : false;

	async function togglePlaylist(playlist) {
		haptic('select');
		if (playlist.trackIds.includes(track.id)) {
			await removeFromPlaylist(playlist.id, track.id);
			showToast(`Removed from ${playlist.title}`);
		} else {
			await addToPlaylist(playlist.id, track.id);
			showToast(`Added to ${playlist.title}`);
		}
	}

	async function makePlaylist() {
		const title = newTitle.trim();
		if (!title) return;
		await createPlaylist(title, [track.id]);
		newTitle = '';
		haptic('select');
		showToast(`Created ${title}`);
	}

	async function toggleDownload() {
		haptic('select');
		if (busy) {
			await cancelDownload(track.id);
			showToast('Download cancelled');
		} else if (downloaded) {
			await removeDownload(track.id);
			showToast('Download removed');
		} else {
			const result = await downloadTrack(track);
			showToast(result === 'queued' ? 'Downloading in the background' : result === 'done' ? 'Downloaded for offline playback' : 'Download failed');
		}
		closeSheet();
	}
</script>

<Sheet title="Track actions" {open} on:close={closeSheet}>
	{#if track}
		<div class="head">
			{#if track.artwork}<img src={assetUrl(track.artwork)} alt="" width="48" height="48" />{:else}<span class="ph"><Icon name="wave" /></span>{/if}
			<span><b class="truncate">{track.title}</b><span class="muted truncate">{track.artist}</span></span>
		</div>
		<div class="actions">
			<button class="action" on:click={() => { haptic('tap'); playNextInQueue(track.id); showToast('Playing next'); closeSheet(); }}><Icon name="next" size={20} /> Play next</button>
			<button class="action" on:click={() => { haptic('tap'); addToQueue(track.id); showToast('Added to queue'); closeSheet(); }}><Icon name="queue" size={20} /> Add to queue</button>
			{#if track.downloadable !== false}
				<button class="action" on:click={toggleDownload}><Icon name={busy ? 'close' : downloaded ? 'check' : 'download'} size={20} /> {busy ? 'Cancel download' : downloaded ? 'Downloaded — remove' : 'Download for offline'}</button>
			{:else if track.preview}
				<button class="action" on:click={() => { haptic('select'); openSheet('full', { trackId: track.id }); }}><Icon name="search" size={20} /> Find a full-length version</button>
				<p class="muted small">Only a 30-second preview is licensed for this song, so it cannot be saved.</p>
			{:else}
				<p class="muted small">{track.live ? 'A live stream cannot be saved.' : 'This source allows streaming only.'}</p>
			{/if}
		</div>
		{#if track.source === 'world'}
			<h3>Source</h3>
			<p class="muted small">{track.providerLabel} · {track.license}</p>
			{#if track.attribution}<p class="muted small">{track.attribution}</p>{/if}
			{#if track.sourceUrl}<a class="action" href={track.sourceUrl} target="_blank" rel="noopener noreferrer"><Icon name="external" size={20} /> Open the source page</a>{/if}
		{/if}
		<h3>Playlists</h3>
		{#if $library.playlists.length}
			{#each $library.playlists as p (p.id)}
				<button class="action" aria-pressed={p.trackIds.includes(track.id)} on:click={() => togglePlaylist(p)}><Icon name={p.trackIds.includes(track.id) ? 'check' : 'plus'} size={20} /> <span class="truncate">{p.title}</span></button>
			{/each}
		{:else}
			<p class="muted small">No playlists yet — name one below.</p>
		{/if}
		<div class="new">
			<input type="text" bind:value={newTitle} placeholder="New playlist with this track" aria-label="New playlist name" on:keydown={(e) => e.key === 'Enter' && makePlaylist()} />
			<button class="btn primary sm" on:click={makePlaylist} disabled={!newTitle.trim()}>Create</button>
		</div>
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
	.actions {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.action {
		display: flex;
		align-items: center;
		gap: 12px;
		width: 100%;
		padding: 11px 8px;
		border-radius: 12px;
		text-align: left;
		font-size: 14px;
		font-weight: 550;
	}
	.action:hover,
	.action[aria-pressed='true'] {
		background: var(--surface);
	}
	.action[aria-pressed='true'] {
		color: var(--accent);
	}
	h3 {
		margin: 14px 0 4px;
		font-size: 11px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.small {
		font-size: 12px;
		margin: 4px 8px;
	}
	.new {
		display: flex;
		gap: 8px;
		margin-top: 8px;
	}
	.new input {
		flex: 1;
		min-width: 0;
		height: 38px;
		padding: 0 12px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text);
		font: inherit;
		font-size: 14px;
	}
	.sm {
		height: 38px;
	}
</style>
