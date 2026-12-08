<script>
	// Listening rooms: the host's playback is the room's playback.
	import { onMount } from 'svelte';
	import { page } from '$app/stores';
	import { room, isHost, createRoom, joinRoom, leaveRoom, sendChat, addTrackToRoom, followState } from '$lib/stores/rooms.js';
	import { apiOnline, checkApi } from '$lib/api.js';
	import { profile, can, setRole } from '$lib/stores/profile.js';
	import { catalog, trackMap, assetUrl, formatTime } from '$lib/stores/catalog.js';
	import { encodeQr, qrToSvg } from '$lib/engines/qr.js';
	import { showToast } from '$lib/stores/ui.js';
	import { haptic } from '$lib/utils/haptics.js';
	import Icon from '$lib/components/Icon.svelte';

	let name = '';
	let code = '';
	let chatText = '';
	let query = '';
	let busy = false;
	let showQr = false;

	$: canHost = can('room.host', $profile.role);
	$: members = $room ? Object.entries($room.members || {}) : [];
	$: hostName = $room ? ($room.members[$room.hostId] || {}).name || 'Host' : '';
	$: joinUrl = $room && typeof location !== 'undefined' ? `${location.origin}/rooms?join=${$room.code}` : '';
	$: qr = joinUrl && showQr ? qrToSvg(encodeQr(joinUrl), 4) : '';
	$: roomTrack = $room && $room.state.trackId ? $trackMap[$room.state.trackId] : null;
	$: queueTracks = $room ? ($room.state.queue || []).map((id) => $trackMap[id]).filter(Boolean) : [];
	$: suggestions = query.trim() ? $catalog.tracks.filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 5) : [];
	$: iAmHost = isHost();

	async function create() {
		busy = true;
		haptic('select');
		await createRoom(name.trim() || `${$profile.displayName}'s room`);
		busy = false;
	}
	async function join() {
		busy = true;
		haptic('select');
		await joinRoom(code);
		busy = false;
	}
	async function copy() {
		try {
			await navigator.clipboard.writeText($room.code);
			showToast('Room code copied');
		} catch {
			showToast($room.code);
		}
	}
	function chat() {
		if (!chatText.trim()) return;
		haptic('tap');
		sendChat(chatText);
		chatText = '';
	}

	onMount(() => {
		checkApi();
		const wanted = $page.url.searchParams.get('join');
		if (wanted) {
			code = wanted;
			joinRoom(wanted);
		}
	});
</script>

<div class="page">
	{#if !$room}
		<header>
			<h1><Icon name="users" size={24} /> Rooms</h1>
			<p class="muted">Listen together: whoever hosts picks the music, everyone else follows in sync.</p>
		</header>

		<div class="status glass">
			<span class="dot" class:on={$apiOnline === true}></span>
			<span>{$apiOnline === true ? 'Room service connected' : $apiOnline === false ? 'Room service unreachable right now' : 'Checking the room service…'}</span>
		</div>

		<section class="card glass">
			<h2>Host a room</h2>
			{#if canHost}
				<div class="field">
					<input type="text" bind:value={name} placeholder="Room name" aria-label="Room name" maxlength="60" on:keydown={(e) => e.key === 'Enter' && create()} />
					<button class="btn primary" on:click={create} disabled={busy}>Create</button>
				</div>
				<p class="muted small">You control playback; guests can chat and add tracks.</p>
			{:else}
				<div class="gate">
					<span class="muted">Hosting is a Pro feature (free to switch).</span>
					<button class="chip" on:click={() => setRole('Pro')}>Switch to Pro</button>
				</div>
			{/if}
		</section>

		<section class="card glass">
			<h2>Join a room</h2>
			<div class="field">
				<input type="text" bind:value={code} placeholder="TIDE-ABCDEF" aria-label="Room code" maxlength="10" autocapitalize="characters" spellcheck="false" on:keydown={(e) => e.key === 'Enter' && join()} />
				<button class="btn" on:click={join} disabled={busy || !code.trim()}>Join</button>
			</div>
		</section>
	{:else}
		<header>
			<h1 class="truncate">{$room.name}</h1>
			<div class="code">
				<button class="chip big" on:click={copy} aria-label="Copy room code"><Icon name="share" size={14} /> {$room.code}</button>
				<button class="chip" aria-pressed={showQr} on:click={() => (showQr = !showQr)}>QR</button>
			</div>
		</header>

		{#if showQr}
			<div class="qr glass">
				{#if qr}<div class="qr-svg">{@html qr}</div>{/if}
				<p class="muted small">Scan to join · {joinUrl}</p>
			</div>
		{/if}

		<section class="card glass">
			<div class="row">
				<span class="eyebrow">{iAmHost ? 'You are the host' : `Following ${hostName}`}</span>
				{#if !iAmHost}<button class="chip" on:click={() => { haptic('tap'); followState($room.state); }}><Icon name="repeat" size={14} /> Sync</button>{/if}
			</div>
			{#if roomTrack}
				<div class="now">
					{#if roomTrack.artwork}<img src={assetUrl(roomTrack.artwork)} alt="" width="56" height="56" />{/if}
					<span>
						<b class="truncate">{roomTrack.title}</b>
						<span class="muted truncate">{roomTrack.artist}</span>
						<span class="muted small">{$room.state.isPlaying ? 'Playing' : 'Paused'} · {formatTime($room.state.position)}</span>
					</span>
				</div>
			{:else}
				<p class="muted small">Nothing is playing yet — {iAmHost ? 'press play anywhere in the app.' : 'waiting for the host.'}</p>
			{/if}
		</section>

		<section>
			<h2>Listeners ({members.length})</h2>
			<div class="chips">
				{#each members as [id, m] (id)}
					<span class="chip static" class:host={id === $room.hostId}><Icon name={id === $room.hostId ? 'sparkles' : 'users'} size={13} /> {m.name}</span>
				{/each}
			</div>
		</section>

		<section>
			<h2>Room queue ({queueTracks.length})</h2>
			<div class="field">
				<input type="text" bind:value={query} placeholder="Add a track…" aria-label="Add a track to the room" />
			</div>
			{#if suggestions.length}
				<div class="suggest">
					{#each suggestions as t (t.id)}
						<button class="sug" on:click={() => { haptic('select'); addTrackToRoom(t.id); query = ''; }}><Icon name="plus" size={16} /> <span class="truncate">{t.title} <span class="muted">· {t.artist}</span></span></button>
					{/each}
				</div>
			{/if}
			<ol class="queue">
				{#each queueTracks as t (t.id)}
					<li class:current={$room.state.trackId === t.id}><span class="truncate">{t.title}</span> <span class="muted truncate">· {t.artist}</span></li>
				{/each}
			</ol>
		</section>

		<section>
			<h2>Chat</h2>
			<div class="chat">
				{#each $room.chat || [] as msg, i (i)}
					<p class:mine={msg.mine}><b>{msg.name}</b> {msg.text}</p>
				{:else}
					<p class="muted small">Say hello.</p>
				{/each}
			</div>
			<div class="field">
				<input type="text" bind:value={chatText} placeholder="Message" aria-label="Chat message" maxlength="280" on:keydown={(e) => e.key === 'Enter' && chat()} />
				<button class="btn" on:click={chat} disabled={!chatText.trim()}>Send</button>
			</div>
		</section>

		<button class="btn leave" on:click={() => { haptic('tap'); leaveRoom(); }}><Icon name="close" size={16} /> Leave room</button>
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
	.code {
		display: flex;
		gap: 8px;
		margin-top: 10px;
	}
	.big {
		font-size: 15px;
		font-weight: 700;
		letter-spacing: 0.06em;
	}
	h2 {
		margin: 0 0 8px;
		font-size: 12px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	section {
		margin-top: 18px;
	}
	.card {
		padding: 14px;
		border-radius: 18px;
	}
	.status {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-top: 14px;
		padding: 10px 14px;
		border-radius: 14px;
		font-size: 12px;
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--text-dim);
		flex: 0 0 auto;
	}
	.dot.on {
		background: var(--accent);
		box-shadow: 0 0 10px var(--accent);
	}
	.field {
		display: flex;
		gap: 8px;
	}
	.field input {
		flex: 1;
		min-width: 0;
		height: 42px;
		padding: 0 12px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text);
		font: inherit;
		font-size: 16px;
	}
	.small {
		font-size: 12px;
		margin: 8px 0 0;
	}
	.gate,
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		font-size: 13px;
	}
	.eyebrow {
		font-size: 11px;
		font-weight: 700;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--accent);
	}
	.now {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-top: 10px;
	}
	.now img {
		width: 56px;
		height: 56px;
		border-radius: 12px;
		object-fit: cover;
	}
	.now span:last-child {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.now b {
		font-size: 15px;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chip.static {
		cursor: default;
	}
	.chip.host {
		color: var(--accent);
		border-color: var(--accent);
	}
	.suggest {
		margin-top: 6px;
		border-radius: 12px;
		background: var(--surface);
	}
	.sug {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 9px 10px;
		text-align: left;
		font-size: 13px;
	}
	.queue {
		margin: 10px 0 0;
		padding-left: 20px;
		font-size: 13px;
	}
	.queue li {
		padding: 3px 0;
	}
	.queue li.current {
		color: var(--accent);
		font-weight: 650;
	}
	.chat {
		display: flex;
		flex-direction: column;
		gap: 4px;
		max-height: 220px;
		overflow-y: auto;
		margin-bottom: 8px;
	}
	.chat p {
		margin: 0;
		font-size: 13px;
		line-height: 1.4;
	}
	.chat p b {
		color: var(--accent);
		font-weight: 650;
	}
	.chat p.mine b {
		color: var(--accent-2);
	}
	.qr {
		margin-top: 12px;
		padding: 14px;
		border-radius: 18px;
		text-align: center;
	}
	.qr-svg {
		width: min(220px, 100%);
		margin: 0 auto;
	}
	.qr-svg :global(svg) {
		width: 100%;
		height: auto;
		display: block;
		border-radius: 10px;
	}
	.leave {
		margin-top: 22px;
		width: 100%;
	}
</style>
