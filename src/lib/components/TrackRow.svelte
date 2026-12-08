<script>
	// One track: play, like, download, queue.  Hovering warms the decode cache (desktop).
	import { player, playTrack, preloadTrack, currentTrack } from '../stores/player.js';
	import { likedSet, toggleLike, library } from '../stores/library.js';
	import { downloads, downloadTrack, removeDownload, cancelDownload } from '../stores/downloads.js';
	import { assetUrl, formatTime } from '../stores/catalog.js';
	import { openSheet, showToast } from '../stores/ui.js';
	import { haptic } from '../utils/haptics.js';
	import Icon from './Icon.svelte';

	export let track;
	export let queue = null;
	export let context = null;
	/** Show where a worldwide track comes from and under which licence. */
	export let showSource = false;

	$: liked = $likedSet.has(track.id);
	$: downloaded = $library.downloads.some((d) => d.id === track.id);
	$: progress = $downloads.active[track.id];
	$: busy = progress !== undefined;
	$: canDownload = track.downloadable !== false;
	$: isCurrent = Boolean($currentTrack && $currentTrack.id === track.id);

	function play() {
		haptic('play');
		playTrack(track.id, queue ? { queue, context } : {});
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
			showToast(result === 'queued' ? `Downloading “${track.title}” in the background` : result === 'done' ? `Downloaded “${track.title}” for offline playback` : 'Download failed');
		}
	}
</script>

<div class="track" class:current={isCurrent} role="listitem" data-id={track.id} on:pointerenter={() => preloadTrack(track.id)}>
	<button class="main" on:click={play} aria-label="Play {track.title} by {track.artist}">
		{#if track.artwork}
			<img src={assetUrl(track.artwork)} alt="" width="44" height="44" />
		{:else}
			<span class="ph" aria-hidden="true"><Icon name="wave" size={18} /></span>
		{/if}
		<span class="info">
			<b class="truncate">{track.title}</b>
			<span class="muted truncate">{track.artist} · {track.live ? 'LIVE' : formatTime(track.duration)}{track.preview ? ' preview' : ''}{track.files && track.files.lossless ? ' · FLAC' : ''}</span>
			{#if showSource}<span class="src truncate">{track.providerLabel} · {track.license}</span>{/if}
		</span>
	</button>
	{#if isCurrent && $player.isPlaying}<span class="now" aria-hidden="true"><Icon name="wave" size={16} /></span>{/if}
	<button class="icon-btn sm" class:on={liked} aria-pressed={liked} aria-label={liked ? `Remove ${track.title} from Liked` : `Add ${track.title} to Liked`} on:click={() => { haptic('like'); toggleLike(track.id); }}><Icon name={liked ? 'heart-fill' : 'heart'} size={18} /></button>
	{#if canDownload}
		<button class="icon-btn sm" class:on={downloaded} aria-pressed={downloaded} aria-label={busy ? `Cancel download of ${track.title}` : downloaded ? `Remove download of ${track.title}` : `Download ${track.title}`} on:click={toggleDownload}><Icon name={busy ? 'close' : downloaded ? 'check' : 'download'} size={18} /></button>
	{/if}
	<button class="icon-btn sm" aria-label="More actions for {track.title}" on:click={() => { haptic('tap'); openSheet('track', { trackId: track.id }); }}><Icon name="more" size={18} /></button>
	{#if busy}<span class="bar" style="--p:{progress * 100}%" aria-hidden="true"></span>{/if}
</div>

<style>
	.track {
		position: relative;
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 5px 0;
		border-radius: 12px;
	}
	.track.current {
		background: var(--surface);
	}
	.main {
		display: flex;
		align-items: center;
		gap: 10px;
		flex: 1;
		min-width: 0;
		text-align: left;
		padding: 2px 4px;
	}
	.main img,
	.ph {
		width: 44px;
		height: 44px;
		border-radius: 10px;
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
	}
	.info b {
		font-size: 14px;
		font-weight: 600;
	}
	.info span {
		font-size: 12px;
	}
	.info .src {
		font-size: 11px;
		color: var(--accent);
	}
	.sm {
		width: 34px;
		height: 34px;
	}
	.now {
		color: var(--accent);
	}
	.bar {
		position: absolute;
		left: 4px;
		right: 4px;
		bottom: 0;
		height: 2px;
		border-radius: 2px;
		background: linear-gradient(to right, var(--accent) var(--p), var(--track) var(--p));
	}
</style>
