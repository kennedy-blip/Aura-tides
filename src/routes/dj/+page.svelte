<script>
	// AURA-DJ: daily mixes, discovery, endless stations and a transparent taste profile.
	import { catalog, trackMap, assetUrl } from '$lib/stores/catalog.js';
	import { history } from '$lib/stores/history.js';
	import { likedIds } from '$lib/stores/library.js';
	import { profile, can, setRole } from '$lib/stores/profile.js';
	import { currentTrack } from '$lib/stores/player.js';
	import { dj, STEERS, taste, mixes, discovery, rewind, startRadio, stopRadio, setSteer, playMix } from '$lib/stores/dj.js';
	import { FEATURE_KEYS, FEATURE_LABELS } from '$lib/engines/recommendMirror.js';
	import { showToast } from '$lib/stores/ui.js';
	import { haptic } from '$lib/utils/haptics.js';
	import Icon from '$lib/components/Icon.svelte';

	$: c = $catalog;
	$: p = $trackMap && $history && $likedIds ? taste() : null;
	$: daily = p ? mixes() : [];
	$: fresh = p ? discovery() : [];
	$: old = p ? rewind() : [];
	$: freshIds = fresh.map((r) => r.id);
	$: oldIds = old.map((r) => r.id);
	$: steerAllowed = can('dj.steer', $profile.role);
	$: station = $dj.auto && $dj.seed ? $dj.seed.title : '';
	$: track = $currentTrack;
	$: byGenre = Object.fromEntries(c.genres.map((g) => [g, c.tracks.filter((t) => t.genre === g).map((t) => t.id)]));
	$: byMood = Object.fromEntries(c.moods.map((m) => [m, c.tracks.filter((t) => (t.moods || []).includes(m)).map((t) => t.id)]));

	const cover = (ids) => {
		const t = $trackMap[ids[0]];
		return t && t.artwork ? assetUrl(t.artwork) : '';
	};
	const names = (ids) => ids.slice(0, 3).map((id) => ($trackMap[id] || {}).title || '').filter(Boolean).join(' · ');

	function steer(id) {
		haptic('select');
		if (!setSteer(id)) showToast('Steering is a Pro feature');
	}
	function stationFrom(kind, title, trackIds) {
		haptic('play');
		startRadio({ type: 'playlist', id: `${kind}:${title}`, title, trackIds });
		showToast(`Radio · ${title}`);
	}
</script>

<div class="page">
	<header>
		<h1><Icon name="sparkles" size={24} /> AURA-DJ</h1>
		<p class="muted">Recommendations computed on this device from tempo, key, loudness and how you listen. Nothing is uploaded.</p>
	</header>

	<section>
		<h2>Steer</h2>
		{#if steerAllowed}
			<div class="chips">
				{#each STEERS as s (String(s.id))}
					<button class="chip" aria-pressed={$dj.steer === s.id} on:click={() => steer(s.id)}>{s.label}</button>
				{/each}
			</div>
		{:else}
			<div class="gate">
				<span class="muted">Steering is a Pro feature (free to switch).</span>
				<button class="chip" on:click={() => setRole('Pro')}>Switch to Pro</button>
			</div>
		{/if}
		{#if station}
			<div class="station glass">
				<span class="truncate"><Icon name="radio" size={16} /> Station on · {station}</span>
				<button class="chip" on:click={() => { stopRadio(); showToast('Station stopped'); }}>Stop</button>
			</div>
		{/if}
	</section>

	<section>
		<h2>Made for you</h2>
		<div class="rail">
			{#each daily as mix (mix.id)}
				<button class="card" on:click={() => { haptic('play'); playMix(mix.title, mix.id, mix.trackIds); }} aria-label="Play {mix.title}: {mix.subtitle}">
					{#if cover(mix.trackIds)}<img src={cover(mix.trackIds)} alt="" width="132" height="132" />{/if}
					<b class="truncate">{mix.title}</b>
					<span class="muted sub">{mix.subtitle}</span>
				</button>
			{/each}
			{#if freshIds.length}
				<button class="card wide" on:click={() => { haptic('play'); playMix('Discover Weekly', 'discover-weekly', freshIds); }} aria-label="Play Discover Weekly">
					<span class="badge"><Icon name="sparkles" size={14} /> Fresh picks</span>
					<b>Discover Weekly</b>
					<span class="muted">{freshIds.length} unplayed tracks, new artists first</span>
					<span class="muted names">{names(freshIds)}</span>
				</button>
			{/if}
			{#if oldIds.length}
				<button class="card wide" on:click={() => { haptic('play'); playMix('Repeat Rewind', 'repeat-rewind', oldIds); }} aria-label="Play Repeat Rewind">
					<span class="badge"><Icon name="repeat" size={14} /> Rediscover</span>
					<b>Repeat Rewind</b>
					<span class="muted">Played twice, not heard in 3+ days</span>
					<span class="muted names">{names(oldIds)}</span>
				</button>
			{/if}
		</div>
	</section>

	<section>
		<h2>Radio</h2>
		{#if track}
			<div class="pair">
				<button class="btn" on:click={() => { haptic('play'); startRadio({ type: 'track', id: track.id, title: track.title }); }}><Icon name="radio" size={18} /> Track radio</button>
				<button class="btn" on:click={() => { haptic('play'); startRadio({ type: 'artist', id: track.artistId, title: track.artist }); }}><Icon name="users" size={18} /> Artist radio</button>
			</div>
			<p class="muted hint">Seeded by “{track.title}” — it keeps going until you stop it.</p>
		{:else}
			<p class="muted hint">Play something first, or start a genre station below.</p>
		{/if}
		<h3>By genre</h3>
		<div class="chips">
			{#each c.genres as g (g)}<button class="chip" on:click={() => stationFrom('genre', g, byGenre[g])}>{g}</button>{/each}
		</div>
		<h3>By mood</h3>
		<div class="chips">
			{#each c.moods as m (m)}<button class="chip" on:click={() => stationFrom('mood', m, byMood[m])}>{m}</button>{/each}
		</div>
	</section>

	{#if p}
		<section>
			<h2>Your taste profile</h2>
			<p class="muted hint">{p.plays} plays · {p.liked} likes · recency- and completion-weighted averages of the audio features.</p>
			<div class="bars">
				{#each FEATURE_KEYS as key, i (key)}
					<div class="bar-row">
						<span>{FEATURE_LABELS[key]}</span>
						<span class="bar"><i style="width:{Math.round(p.target[i] * 100)}%"></i></span>
						<span class="val">{Math.round(p.target[i] * 100)}</span>
					</div>
				{/each}
			</div>
		</section>
	{/if}
</div>

<style>
	.page {
		padding: 16px 18px 160px;
	}
	header h1 {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0;
		font-size: 26px;
		font-weight: 800;
		letter-spacing: -0.02em;
	}
	header p {
		margin: 4px 0 0;
		font-size: 12px;
		line-height: 1.45;
	}
	h2 {
		margin: 22px 0 8px;
		font-size: 12px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	h3 {
		margin: 14px 0 6px;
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
	.gate,
	.station {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		font-size: 13px;
	}
	.station {
		margin-top: 10px;
		padding: 8px 8px 8px 12px;
		border-radius: 14px;
	}
	.station span {
		display: flex;
		align-items: center;
		gap: 8px;
		color: var(--accent);
		font-weight: 600;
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
	.card {
		display: flex;
		flex-direction: column;
		gap: 2px;
		text-align: left;
		min-width: 0;
		flex: 0 0 132px;
	}
	.card img {
		width: 132px;
		height: 132px;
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
	.sub {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		overflow: hidden;
		line-height: 1.3;
	}
	.card.wide {
		flex: 0 0 210px;
		justify-content: center;
		gap: 4px;
		padding: 14px;
		border-radius: 16px;
		background: linear-gradient(145deg, var(--surface-2), var(--surface));
		border: 1px solid var(--border);
		min-height: 132px;
	}
	.card.wide b {
		font-size: 17px;
	}
	.badge {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 11px !important;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--accent);
	}
	.names {
		font-size: 11px !important;
	}
	.pair {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 10px;
	}
	.hint {
		font-size: 12px;
		margin: 8px 0 0;
	}
	.bars {
		display: flex;
		flex-direction: column;
		gap: 7px;
		margin-top: 10px;
	}
	.bar-row {
		display: grid;
		grid-template-columns: 112px 1fr 28px;
		align-items: center;
		gap: 10px;
		font-size: 12px;
	}
	.bar {
		height: 6px;
		border-radius: 3px;
		background: var(--track);
		overflow: hidden;
	}
	.bar i {
		display: block;
		height: 100%;
		border-radius: 3px;
		background: linear-gradient(90deg, var(--accent), var(--accent-2));
	}
	.val {
		text-align: right;
		color: var(--text-dim);
		font-variant-numeric: tabular-nums;
	}
</style>
