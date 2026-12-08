<script>
	// Share codes: AURA-PLAYLIST://v1 (base64url JSON + CRC-32) and a QR symbol from the built-in encoder.
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import { player, currentTrack, playTrack } from '../stores/player.js';
	import { trackMap } from '../stores/catalog.js';
	import { createPlaylist } from '../stores/library.js';
	import { showToast, closeSheet } from '../stores/ui.js';
	import { encodeShare, decodeShare } from '../engines/shareCode.js';
	import { qrSvg } from '../engines/qr.js';
	import { haptic } from '../utils/haptics.js';

	export let open = false;
	let importText = '';
	let importError = null;
	let copied = false;
	let mode = 'queue';

	$: track = $currentTrack;
	$: payload = mode === 'track' && track ? { kind: 'track', title: track.title, ids: [track.id] } : { kind: 'playlist', title: ($player.context && $player.context.title) || 'Queue', ids: $player.queue };
	$: code = payload.ids.length ? encodeShare(payload) : '';
	$: svg = code ? qrSvg(code, 5) : '';
	$: canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

	async function copy() {
		try {
			await navigator.clipboard.writeText(code);
			copied = true;
			haptic('select');
			showToast('Share code copied');
			setTimeout(() => (copied = false), 1600);
		} catch {
			showToast('Select the code and copy it manually');
		}
	}

	async function share() {
		try {
			await navigator.share({ title: payload.title, text: `${payload.title} — AURA-TIDES`, url: code });
		} catch {
			/* dismissed */
		}
	}

	async function importCode() {
		importError = null;
		try {
			const data = decodeShare(importText);
			const map = $trackMap;
			const ids = data.ids.filter((id) => map[id]);
			const missing = data.ids.length - ids.length;
			if (!ids.length) throw new Error('None of these tracks are in this library');
			if (data.kind === 'track' || ids.length === 1) {
				await playTrack(ids[0], { queue: ids, context: { kind: 'playlist', id: 'shared', title: data.title || 'Shared track' } });
				showToast(`Playing ${map[ids[0]].title}`);
			} else {
				const playlist = await createPlaylist(data.title || 'Shared playlist', ids);
				await playTrack(ids[0], { queue: ids, context: { kind: 'playlist', id: playlist.id, title: playlist.title } });
				showToast(`Imported “${playlist.title}”${missing ? ` · ${missing} track${missing > 1 ? 's' : ''} not in this library` : ''}`);
			}
			haptic('play');
			importText = '';
			closeSheet();
		} catch (err) {
			importError = String((err && err.message) || err);
			haptic('error');
		}
	}
</script>

<Sheet title="Share" {open} on:close>
	<div class="row">
		<span>What to share</span>
		<span class="seg">
			<button class="chip" aria-pressed={mode === 'queue'} on:click={() => (mode = 'queue')}>Queue</button>
			<button class="chip" aria-pressed={mode === 'track'} disabled={!track} on:click={() => (mode = 'track')}>Track</button>
		</span>
	</div>
	{#if code}
		{#if svg}
			<div class="qr">{@html svg}</div>
		{:else}
			<p class="muted note">This share code is too long for a QR symbol — copy it and paste it on the other device.</p>
		{/if}
		<label class="sr-only" for="share-code">Share code</label>
		<input id="share-code" class="code" type="text" readonly value={code} on:focus={(e) => e.currentTarget.select()} />
		<div class="row btns">
			<button class="btn primary" on:click={copy}><Icon name={copied ? 'check' : 'share'} size={18} /> {copied ? 'Copied' : 'Copy code'}</button>
			{#if canShare}<button class="btn" on:click={share}><Icon name="share" size={18} /> Share…</button>{/if}
		</div>
		<p class="muted note">{payload.ids.length} track{payload.ids.length === 1 ? '' : 's'} · CRC-32 checked · scan the code with another AURA-TIDES device.</p>
	{:else}
		<p class="muted">Nothing queued yet.</p>
	{/if}

	<h3>Import a code</h3>
	<textarea bind:value={importText} rows="3" placeholder="AURA-PLAYLIST://v1/…" aria-label="Paste a share code"></textarea>
	{#if importError}<p class="error">{importError}</p>{/if}
	<button class="btn" disabled={!importText.trim()} on:click={importCode}><Icon name="plus" size={18} /> Import and play</button>
</Sheet>

<style>
	.seg {
		display: flex;
		gap: 6px;
	}
	.qr {
		display: flex;
		justify-content: center;
		margin: 12px 0;
	}
	.qr :global(svg) {
		width: min(240px, 100%);
		height: auto;
		border-radius: 14px;
	}
	.code {
		width: 100%;
		font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
		font-size: 12px;
	}
	.btns {
		justify-content: flex-start;
		gap: 8px;
		border-top: 0;
	}
	.note {
		font-size: 12px;
		margin: 0 0 6px;
	}
	h3 {
		margin: 18px 0 6px;
		font-size: 11px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	textarea {
		width: 100%;
		padding: 10px 12px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text);
		font: 12px ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
		resize: vertical;
		margin-bottom: 10px;
	}
	.error {
		color: var(--danger);
		font-size: 13px;
		margin: 0 0 8px;
	}
</style>
