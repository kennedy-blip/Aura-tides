<script>
	// Now Playing owns the screen: artwork, transport, AURA-DJ crossfade chip.
	import { openSheet } from '../stores/ui.js';
	import { player, currentTrack, toggle, next, previous, seek, cycleRepeat, toggleShuffle, playContext } from '../stores/player.js';
	import { dj, STEERS } from '../stores/dj.js';
	import { settings } from '../stores/settings.js';
	import Visualizer from './Visualizer.svelte';
	import { likedSet, toggleLike } from '../stores/library.js';
	import { catalog, formatTime, formatKey, assetUrl } from '../stores/catalog.js';
	import Icon from './Icon.svelte';
	import RoleChip from './RoleChip.svelte';
	import Lyrics from './Lyrics.svelte';
	import { haptic } from '../utils/haptics.js';

	$: track = $currentTrack;
	$: liked = track ? $likedSet.has(track.id) : false;
	$: fill = $player.duration > 0 ? Math.min(100, ($player.position / $player.duration) * 100) : 0;
	$: palette = (track && track.palette) || ['#1b2333', '#27344d', '#35486a', '#4a6391'];
	$: tierLabel = !track ? '' : track.live ? 'Live stream' : $player.tier === 'lossless' && track.files.lossless ? track.files.lossless.codec : track.files.lossy.codec;
	$: world = Boolean(track && track.source === 'world');
	// Worldwide tracks carry no audio analysis yet: show where the music comes from instead.
	$: auraLine = !track ? '' : world ? `${track.providerLabel} · ${track.license}` : `${track.bpm.toFixed(0)} BPM · ${formatKey(track.key, track.mode)} · ${track.lufs.toFixed(1)} LUFS`;
	$: djLabel = $dj.auto ? 'Radio' : (STEERS.find((s) => s.id === $dj.steer) || { label: 'Ready' }).label;
	$: essentials = $catalog.playlists[0];
	$: sleepLabel = $player.sleep.mode === 'minutes' ? ` · Sleep ${Math.floor($player.sleep.remaining / 60)}:${String($player.sleep.remaining % 60).padStart(2, '0')}` : $player.sleep.mode === 'track' ? ' · Sleep: end of track' : '';
	let view = 'art';
	let viewTrack = null;
	$: if (!track || !track.hasLyrics) view = 'art';
	$: if (track && track.id !== viewTrack) {
		viewTrack = track.id;
		view = 'art';
	}

</script>

<div class="now" style="--c1:{palette[1]};--c2:{palette[3]}">
	<div class="ambient" aria-hidden="true"></div>
	{#if $settings.visualizer}<Visualizer preset={$settings.visualizerPreset} {palette} accent={$settings.visualizerAccent} />{/if}

	<header class="top">
		<div class="from">
			<span class="eyebrow">Playing from {$player.context ? $player.context.title : 'AURA-TIDES'}</span>
			<span class="tier truncate">{tierLabel || 'Bundled CC0 library'}{sleepLabel}</span>
		</div>
		<span class="top-right">
			<button class="icon-btn" aria-label="Share" on:click={() => openSheet('share')}><Icon name="share" /></button>
			<RoleChip />
		</span>
	</header>

	<div class="art-wrap">
		{#if track && view === 'lyrics'}
			<div class="art lyrics-box"><Lyrics {track} /></div>
		{:else if track && track.artwork}
			<img class="art glass" src={assetUrl(track.artwork)} alt="{track.album} cover" width="480" height="480" />
		{:else}
			<div class="art glass placeholder" aria-hidden="true"><Icon name="wave" size={72} /></div>
		{/if}
	</div>

	{#if track}
		<div class="meta">
			<div class="titles">
				<h1 class="truncate">{track.title}</h1>
				<p class="artist truncate">{track.artist} · {track.album}</p>
				<p class="aura muted truncate">{auraLine}</p>
			</div>
			<button class="icon-btn like" class:on={liked} aria-pressed={liked} aria-label={liked ? 'Remove from Liked' : 'Add to Liked'} on:click={() => { haptic('like'); toggleLike(track.id); }}>
				<Icon name={liked ? 'heart-fill' : 'heart'} size={26} />
			</button>
		</div>
	{:else}
		<div class="meta">
			<div class="titles">
				<h1>AURA-TIDES</h1>
				<p class="artist">Bundled open-licensed library · no ads · no account</p>
			</div>
		</div>
	{/if}

	<div class="progress">
		<input
			type="range"
			min="0"
			max={$player.duration || 1}
			step="0.1"
			value={$player.position}
			style="--fill:{fill}%"
			aria-label="Seek"
			disabled={!track || track.live}
			on:input={(e) => seek(Number(e.currentTarget.value))}
		/>
		<div class="times muted">
			<span>{track && track.live ? 'LIVE' : formatTime($player.position)}</span>
			{#if $player.loading || $player.buffering}<span class="loading">{$player.buffering ? 'Buffering…' : 'Loading…'}</span>{/if}
			{#if $player.error}<span class="error truncate" title={$player.error}>{$player.error}</span>{/if}
			<span>{track && track.live ? '' : formatTime($player.duration)}</span>
		</div>
	</div>

	<div class="transport">
		<button class="icon-btn" class:on={$player.shuffle} aria-pressed={$player.shuffle} aria-label="Shuffle" on:click={() => { haptic('select'); toggleShuffle(); }}><Icon name="shuffle" /></button>
		<button class="icon-btn big" aria-label="Previous" on:click={() => { haptic('skip'); previous(); }}><Icon name="prev" size={30} /></button>
		<button class="play" aria-label={$player.isPlaying ? 'Pause' : 'Play'} on:click={() => { haptic('play'); toggle(); }}>
			<Icon name={$player.isPlaying ? 'pause' : 'play'} size={34} />
		</button>
		<button class="icon-btn big" aria-label="Next" on:click={() => { haptic('skip'); next(); }}><Icon name="next" size={30} /></button>
		<button class="icon-btn" class:on={$player.repeat !== 'off'} aria-label="Repeat: {$player.repeat}" on:click={cycleRepeat}>
			<Icon name="repeat" />
			{#if $player.repeat === 'one'}<span class="one">1</span>{/if}
		</button>
	</div>

	<div class="actions">
		<button class="chip" on:click={() => openSheet('dj')} aria-label="AURA-DJ">
			<Icon name="sparkles" size={14} /> AURA-DJ · {djLabel}
		</button>
		<span class="spacer"></span>
		<button class="icon-btn" class:on={view === 'lyrics'} aria-pressed={view === 'lyrics'} aria-label="Lyrics" disabled={!track || !track.hasLyrics} on:click={() => (view = view === 'lyrics' ? 'art' : 'lyrics')}><Icon name="mic" /></button>
		<button class="icon-btn" aria-label="Equalizer" on:click={() => openSheet('eq')}><Icon name="sliders" /></button>
		<button class="icon-btn" aria-label="Queue" on:click={() => openSheet('queue')}><Icon name="queue" /></button>
		<button class="icon-btn" aria-label="Settings" on:click={() => openSheet('settings')}><Icon name="more" /></button>
	</div>

	{#if !track && essentials}
		<button class="btn primary start" on:click={() => playContext('playlist', essentials.id)}>
			<Icon name="play" size={18} /> Play {essentials.title}
		</button>
	{/if}
</div>

<style>
	.now {
		position: relative;
		min-height: 100%;
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 14px 22px 96px;
	}
	.ambient {
		position: absolute;
		inset: -10% -20% 30%;
		background: radial-gradient(60% 55% at 30% 30%, var(--c1), transparent 70%), radial-gradient(55% 50% at 75% 40%, var(--c2), transparent 70%);
		filter: blur(60px);
		opacity: 0.75;
		pointer-events: none;
	}
	.top {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		min-height: 40px;
	}
	.from {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1;
	}
	.top-right {
		display: flex;
		align-items: center;
		gap: 2px;
	}
	.lyrics-box {
		overflow: hidden;
	}
	.icon-btn:disabled {
		opacity: 0.3;
	}
	.eyebrow {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tier {
		font-size: 12px;
		color: var(--text-dim);
	}
	.art-wrap {
		position: relative;
		display: flex;
		justify-content: center;
		margin: 6px 0 4px;
	}
	.art {
		width: max(180px, min(100%, calc(100dvh - 500px)));
		height: auto;
		aspect-ratio: 1;
		border-radius: 28px;
		object-fit: cover;
		display: block;
	}
	.placeholder {
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--text-dim);
		background: linear-gradient(135deg, var(--c1), var(--c2));
	}
	.meta {
		position: relative;
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 70px;
	}
	.titles {
		min-width: 0;
		flex: 1;
	}
	h1 {
		margin: 0;
		font-size: 22px;
		font-weight: 750;
		letter-spacing: -0.02em;
	}
	.artist {
		margin: 2px 0 0;
		font-size: 15px;
		color: var(--text-dim);
	}
	.aura {
		margin: 3px 0 0;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}
	.like.on {
		color: var(--accent);
	}
	.progress {
		position: relative;
	}
	.times {
		display: flex;
		justify-content: space-between;
		gap: 8px;
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		margin-top: -2px;
	}
	.loading,
	.error {
		color: var(--accent);
	}
	.error {
		color: var(--danger);
	}
	.transport {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 2px 4px;
	}
	.big {
		width: 52px;
		height: 52px;
		color: var(--text);
	}
	.play {
		width: 74px;
		height: 74px;
		border-radius: 50%;
		display: flex;
		align-items: center;
		justify-content: center;
		background: linear-gradient(135deg, var(--accent), var(--accent-2));
		color: var(--accent-ink);
		box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35);
		transition: transform 0.12s ease;
	}
	.play:active {
		transform: scale(0.94);
	}
	.one {
		position: absolute;
		font-size: 9px;
		font-weight: 800;
		margin-top: -2px;
	}
	.actions {
		position: relative;
		display: flex;
		align-items: center;
		gap: 2px;
	}
	.spacer {
		flex: 1;
	}
	.start {
		position: relative;
		align-self: center;
	}
</style>
