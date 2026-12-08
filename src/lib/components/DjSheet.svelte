<script>
	// AURA-DJ sheet: why the next track, one-tap steering, stations from what is playing.
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import { player, currentTrack } from '../stores/player.js';
	import { dj, STEERS, startRadio, stopRadio, setSteer, whyNext } from '../stores/dj.js';
	import { profile, can, setRole } from '../stores/profile.js';
	import { closeSheet, showToast } from '../stores/ui.js';
	import { haptic } from '../utils/haptics.js';

	export let open = false;
	$: track = $currentTrack;
	$: why = open && $player.trackId && $player.index >= 0 ? whyNext() : null;
	$: steerAllowed = can('dj.steer', $profile.role);

	function steer(id) {
		haptic('select');
		if (!setSteer(id)) showToast('Steering is a Pro feature');
	}
</script>

<Sheet title="AURA-DJ" {open} on:close={closeSheet}>
	{#if why}
		<div class="why glass">
			<span class="eyebrow"><Icon name="sparkles" size={14} /> Why this is next</span>
			<b>{why.headline}</b>
			<p>{why.reason}.</p>
		</div>
	{:else}
		<p class="muted small">Nothing is queued after this track. Start a station and AURA-DJ keeps the music going.</p>
	{/if}

	<h3>Steer the station</h3>
	{#if steerAllowed}
		<div class="chips">
			{#each STEERS as s (String(s.id))}
				<button class="chip" aria-pressed={$dj.steer === s.id} on:click={() => steer(s.id)}>{s.label}</button>
			{/each}
		</div>
	{:else}
		<div class="row">
			<span class="muted small">Steering is a Pro feature (free to switch).</span>
			<button class="chip" on:click={() => setRole('Pro')}>Switch to Pro</button>
		</div>
	{/if}

	{#if track}
		<h3>Radio</h3>
		<button class="action" on:click={() => { haptic('play'); startRadio({ type: 'track', id: track.id, title: track.title }); closeSheet(); }}>
			<Icon name="radio" size={20} /> <span class="truncate">Track radio · {track.title}</span>
		</button>
		<button class="action" on:click={() => { haptic('play'); startRadio({ type: 'artist', id: track.artistId, title: track.artist }); closeSheet(); }}>
			<Icon name="users" size={20} /> <span class="truncate">Artist radio · {track.artist}</span>
		</button>
	{/if}
	{#if $dj.auto}
		<button class="action" on:click={() => { stopRadio(); showToast('Station stopped — the queue ends normally'); }}>
			<Icon name="close" size={20} /> <span class="truncate">Stop station · {$dj.seed ? $dj.seed.title : ''}</span>
		</button>
	{/if}
	<a class="btn primary open" href="/dj" on:click={closeSheet}><Icon name="sparkles" size={18} /> Open AURA-DJ</a>
</Sheet>

<style>
	.why {
		padding: 12px 14px;
		border-radius: 16px;
	}
	.why b {
		display: block;
		margin-top: 6px;
		font-size: 15px;
	}
	.why p {
		margin: 4px 0 0;
		font-size: 13px;
		color: var(--text-dim);
	}
	.why p::first-letter {
		text-transform: uppercase;
	}
	.eyebrow {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--accent);
	}
	h3 {
		margin: 16px 0 6px;
		font-size: 11px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
	}
	.small {
		font-size: 12px;
		margin: 0;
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
	.action:hover {
		background: var(--surface);
	}
	.open {
		margin-top: 14px;
		width: 100%;
	}
</style>
