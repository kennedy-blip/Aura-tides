<script>
	// 64 px mini-player shown above the dock on every route except Now Playing.
	import { player, currentTrack, toggle, next } from '../stores/player.js';
	import { assetUrl } from '../stores/catalog.js';
	import Icon from './Icon.svelte';

	$: track = $currentTrack;
	$: fill = $player.duration > 0 ? Math.min(100, ($player.position / $player.duration) * 100) : 0;
</script>

{#if track}
	<div class="mini glass" role="group" aria-label="Mini player">
		<a class="tap" href="/" aria-label="Open Now Playing">
			{#if track.artwork}<img src={assetUrl(track.artwork)} alt="" width="44" height="44" />{/if}
			<span class="info">
				<b class="truncate">{track.title}</b>
				<span class="muted truncate">{track.artist}</span>
			</span>
		</a>
		<button class="icon-btn" aria-label={$player.isPlaying ? 'Pause' : 'Play'} on:click={toggle}><Icon name={$player.isPlaying ? 'pause' : 'play'} size={24} /></button>
		<button class="icon-btn" aria-label="Next" on:click={next}><Icon name="next" size={22} /></button>
		<span class="bar" style="--fill:{fill}%" aria-hidden="true"></span>
	</div>
{/if}

<style>
	.mini {
		position: absolute;
		left: 10px;
		right: 10px;
		bottom: 78px;
		z-index: 19;
		height: 64px;
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 0 6px 0 10px;
		border-radius: 18px;
		overflow: hidden;
	}
	.tap {
		display: flex;
		align-items: center;
		gap: 10px;
		flex: 1;
		min-width: 0;
	}
	.tap img {
		border-radius: 10px;
		object-fit: cover;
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
	.bar {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 2px;
		background: linear-gradient(to right, var(--accent) var(--fill), var(--track) var(--fill));
	}
</style>
