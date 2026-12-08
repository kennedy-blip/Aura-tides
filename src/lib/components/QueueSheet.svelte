<script>
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import { player, currentTrack, upNext, playTrack, addToQueue, removeFromQueue, moveInQueue, clearQueue, toggleShuffle, cycleRepeat } from '../stores/player.js';
	import { catalog, assetUrl, formatTime } from '../stores/catalog.js';

	export let open = false;
	$: suggestions = $catalog.tracks.filter((t) => !$player.queue.includes(t.id)).slice(0, 6);
	$: repeatLabel = $player.repeat === 'off' ? 'Repeat off' : $player.repeat === 'all' ? 'Repeat all' : 'Repeat one';
</script>

<Sheet title="Queue" {open} on:close>
	{#if $currentTrack}
		<div class="track now">
			{#if $currentTrack.artwork}<img src={assetUrl($currentTrack.artwork)} alt="" width="44" height="44" />{/if}
			<div class="info">
				<b class="truncate">{$currentTrack.title}</b>
				<span class="muted truncate">{$currentTrack.artist}</span>
			</div>
			<span class="chip on">Playing</span>
		</div>
	{/if}

	<div class="row tools">
		<button class="chip" aria-pressed={$player.shuffle} on:click={toggleShuffle}><Icon name="shuffle" size={14} /> Shuffle</button>
		<button class="chip" aria-pressed={$player.repeat !== 'off'} on:click={cycleRepeat}><Icon name="repeat" size={14} /> {repeatLabel}</button>
		<button class="chip" on:click={clearQueue} disabled={$player.queue.length < 2}><Icon name="trash" size={14} /> Clear</button>
	</div>

	<h3>Up next · {$upNext.length}</h3>
	{#if !$upNext.length}
		<p class="muted">Nothing queued. Add tracks below or play a playlist.</p>
	{/if}
	{#each $upNext as t, i (t.id + '-' + i)}
		<div class="track">
			{#if t.artwork}<img src={assetUrl(t.artwork)} alt="" width="44" height="44" />{/if}
			<div class="info">
				<b class="truncate">{t.title}</b>
				<span class="muted truncate">{t.artist} · {formatTime(t.duration)}</span>
			</div>
			<button class="icon-btn sm" aria-label="Play {t.title} now" on:click={() => playTrack(t.id)}><Icon name="play" size={16} /></button>
			<button class="icon-btn sm" aria-label="Move {t.title} up" disabled={i === 0} on:click={() => moveInQueue($player.index + 1 + i, $player.index + i)}><Icon name="arrow-up" size={16} /></button>
			<button class="icon-btn sm" aria-label="Move {t.title} down" disabled={i === $upNext.length - 1} on:click={() => moveInQueue($player.index + 1 + i, $player.index + 2 + i)}><Icon name="arrow-down" size={16} /></button>
			<button class="icon-btn sm" aria-label="Remove {t.title} from queue" on:click={() => removeFromQueue($player.index + 1 + i)}><Icon name="close" size={16} /></button>
		</div>
	{/each}

	{#if suggestions.length}
		<h3>Add to queue</h3>
		{#each suggestions as t (t.id)}
			<div class="track">
				{#if t.artwork}<img src={assetUrl(t.artwork)} alt="" width="44" height="44" />{/if}
				<div class="info">
					<b class="truncate">{t.title}</b>
					<span class="muted truncate">{t.artist} · {formatTime(t.duration)}</span>
				</div>
				<button class="icon-btn sm" aria-label="Add {t.title} to queue" on:click={() => addToQueue(t.id)}><Icon name="plus" size={18} /></button>
			</div>
		{/each}
	{/if}
</Sheet>

<style>
	h3 {
		margin: 16px 0 4px;
		font-size: 11px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.track {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 6px 0;
	}
	.track img {
		border-radius: 10px;
		object-fit: cover;
		flex: 0 0 auto;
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
	.sm {
		width: 30px;
		height: 30px;
	}
	.sm:disabled {
		opacity: 0.3;
	}
	.tools {
		justify-content: flex-start;
		gap: 8px;
		flex-wrap: wrap;
	}
	.now {
		padding-bottom: 10px;
	}
</style>
