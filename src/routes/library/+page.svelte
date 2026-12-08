<script>
	import { library, toggleSave, createPlaylist, deletePlaylist, removeFromPlaylist, removeImport, importFile } from '$lib/stores/library.js';
	import { catalog, trackMap, albumMap, playlistMap, assetUrl, formatBytes } from '$lib/stores/catalog.js';
	import { player, playTrack, playContext, engine } from '$lib/stores/player.js';
	import { downloadMany, removeDownload, cancelDownload, downloads } from '$lib/stores/downloads.js';
	import { settings, setSetting } from '$lib/stores/settings.js';
	import { profile, can, setRole } from '$lib/stores/profile.js';
	import { analyzeBuffer } from '$lib/engines/featureClient.js';
	import { showToast } from '$lib/stores/ui.js';
	import { haptic } from '$lib/utils/haptics.js';
	import TrackRow from '$lib/components/TrackRow.svelte';
	import Icon from '$lib/components/Icon.svelte';

	let tab = 'liked';
	let offlineOnly = false;
	const tabs = [['liked', 'Liked'], ['downloads', 'Offline'], ['albums', 'Albums'], ['playlists', 'Playlists'], ['imports', 'Imports']];
	$: likedTracks = $library.likes.map((i) => $trackMap[i.refId]).filter(Boolean);
	$: likedIds = likedTracks.map((t) => t.id);
	$: downloadedSet = new Set($library.downloads.map((d) => d.id));
	$: offlineLiked = likedTracks.filter((t) => downloadedSet.has(t.id));
	$: shownLiked = offlineOnly ? offlineLiked : likedTracks;
	$: albums = $library.savedAlbums.map((i) => $albumMap[i.refId]).filter(Boolean);
	$: savedPlaylists = $library.savedPlaylists.map((i) => $playlistMap[i.refId]).filter(Boolean);
	$: downloadedTracks = $library.downloads.map((d) => $trackMap[d.id]).filter(Boolean);
	$: downloadIds = downloadedTracks.map((t) => t.id);
	$: downloadBytes = $library.downloads.reduce((sum, d) => sum + d.bytes, 0);
	$: queue = Object.values($downloads.queue);
	$: busy = Object.keys($downloads.active).length;
	$: canImport = can('import.local', $profile.role);
	$: likedContext = { kind: 'playlist', id: 'liked', title: 'Liked songs' };
	$: offlineContext = { kind: 'playlist', id: 'downloads', title: 'Offline downloads' };

	function shuffled(ids) {
		const out = [...ids];
		for (let i = out.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[out[i], out[j]] = [out[j], out[i]];
		}
		return out;
	}

	function playIds(ids, context) {
		if (!ids.length) return;
		haptic('play');
		playTrack(ids[0], { queue: ids, context });
	}

	async function newPlaylist() {
		const title = window.prompt('Playlist name', 'My playlist');
		if (!title) return;
		await createPlaylist(title, []);
		showToast('Playlist created');
	}

	async function onFiles(event) {
		const input = event.currentTarget;
		const files = Array.from(input.files || []);
		engine.unlock();
		for (const file of files) {
			try {
				const track = await importFile(file, (buf) => engine.decode(buf), (id, buf) => analyzeBuffer(id, buf));
				showToast(`Imported “${track.title}” · ${track.bpm.toFixed(0)} BPM · ${track.lufs.toFixed(1)} LUFS`);
			} catch (err) {
				showToast(`Could not import ${file.name}: ${(err && err.message) || err}`);
			}
		}
		input.value = '';
	}

	async function playImport(t) {
		haptic('play');
		const ok = await playTrack(t.id, { queue: $library.imports.map((x) => x.id), context: { kind: 'playlist', id: 'imports', title: 'Imported' } });
		if (!ok) showToast('The imported file is no longer stored on this device');
	}

	async function downloadAllLiked() {
		const targets = likedTracks.filter((t) => !downloadedSet.has(t.id) && $downloads.active[t.id] === undefined);
		const out = await downloadMany(targets);
		const parts = [];
		if (out.done) parts.push(`${out.done} downloaded`);
		if (out.queued) parts.push(`${out.queued} queued in the background`);
		if (out.failed) parts.push(`${out.failed} failed`);
		showToast(parts.join(' · ') || 'Every liked track is already on this device');
	}

	function removeAllDownloads() {
		downloadIds.forEach((id) => removeDownload(id));
		showToast('Downloads removed');
	}

	function jobLabel(job) {
		if (job.state === 'failed') return job.error || 'failed';
		if (job.state === 'waiting') return 'waiting for Wi-Fi';
		if (job.state === 'done') return 'finishing…';
		if (job.state === 'queued') return 'queued';
		return job.total ? `${Math.round(job.fraction * 100)}%` : 'starting…';
	}
</script>

<div class="page">
	<header>
		<h1>Library</h1>
		<div class="tabs" role="tablist">
			{#each tabs as [id, label] (id)}
				<button class="chip" role="tab" aria-selected={tab === id} aria-pressed={tab === id} on:click={() => (tab = id)}>{label}</button>
			{/each}
		</div>
	</header>

	{#if tab === 'liked'}
		{#if likedTracks.length}
			<div class="row">
				<span class="muted">{likedTracks.length} liked · {offlineLiked.length} offline</span>
				<span class="actions">
					<button class="btn sm" on:click={() => playIds(likedIds, likedContext)}><Icon name="play" size={14} /> Play</button>
					<button class="btn sm" on:click={() => playIds(shuffled(likedIds), likedContext)}><Icon name="shuffle" size={14} /> Shuffle</button>
					<button class="btn primary sm" on:click={downloadAllLiked} disabled={busy > 0}><Icon name="download" size={16} /> Download all</button>
				</span>
			</div>
			<div class="chips">
				<button class="chip" aria-pressed={offlineOnly} on:click={() => (offlineOnly = !offlineOnly)}>Offline only</button>
			</div>
			{#if shownLiked.length}
				<div role="list">
					{#each shownLiked as t (t.id)}<TrackRow track={t} queue={shownLiked.map((x) => x.id)} context={likedContext} />{/each}
				</div>
			{:else}
				<p class="muted empty">None of the liked tracks is downloaded yet. “Download all” keeps them for offline listening.</p>
			{/if}
		{:else}
			<p class="muted empty">Tap the heart on any track to keep it here. Likes also steer AURA-DJ.</p>
		{/if}

	{:else if tab === 'albums'}
		{#if albums.length}
			{#each albums as a (a.id)}
				<div class="item">
					<button class="main" on:click={() => playContext('album', a.id)}>
						<img src={assetUrl(a.artwork)} alt="" width="52" height="52" />
						<span><b class="truncate">{a.title}</b><span class="muted truncate">{a.artist} · {a.year}</span></span>
					</button>
					<button class="icon-btn" aria-label="Remove {a.title} from library" on:click={() => toggleSave('album', a.id)}><Icon name="check" /></button>
				</div>
			{/each}
		{:else}
			<p class="muted empty">Saved albums appear here. Save one below to keep it in your library.</p>
			<div class="chips">
				{#each $catalog.albums.slice(0, 6) as a (a.id)}<button class="chip" on:click={() => { toggleSave('album', a.id); showToast(`Saved ${a.title}`); }}><Icon name="plus" size={14} /> {a.title}</button>{/each}
			</div>
		{/if}

	{:else if tab === 'playlists'}
		<div class="row">
			<span class="muted">{$library.playlists.length} playlist{$library.playlists.length === 1 ? '' : 's'} · {savedPlaylists.length} saved</span>
			<button class="btn primary sm" on:click={newPlaylist}><Icon name="plus" size={16} /> New playlist</button>
		</div>
		{#each $library.playlists as p (p.id)}
			<div class="playlist">
				<div class="item">
					<button class="main" on:click={() => p.trackIds.length && playTrack(p.trackIds[0], { queue: p.trackIds, context: { kind: 'playlist', id: p.id, title: p.title } })}>
						<span class="avatar"><Icon name="queue" size={20} /></span>
						<span><b class="truncate">{p.title}</b><span class="muted truncate">{p.trackIds.length} track{p.trackIds.length === 1 ? '' : 's'}</span></span>
					</button>
					<button class="icon-btn" aria-label="Delete playlist {p.title}" on:click={() => { deletePlaylist(p.id); showToast('Playlist deleted'); }}><Icon name="trash" /></button>
				</div>
				{#each p.trackIds as id, i (id + i)}
					{@const t = $trackMap[id]}
					{#if t}
						<div class="mini">
							<button class="mini-main truncate" on:click={() => playTrack(t.id, { queue: p.trackIds, context: { kind: 'playlist', id: p.id, title: p.title } })}>{i + 1}. {t.title} <span class="muted">· {t.artist}</span></button>
							<button class="icon-btn sm" aria-label="Remove {t.title} from {p.title}" on:click={() => removeFromPlaylist(p.id, t.id)}><Icon name="close" size={16} /></button>
						</div>
					{/if}
				{/each}
			</div>
		{/each}
		{#each savedPlaylists as p (p.id)}
			<div class="item">
				<button class="main" on:click={() => playContext('playlist', p.id)}>
					<span class="avatar"><Icon name="queue" size={20} /></span>
					<span><b class="truncate">{p.title}</b><span class="muted truncate">{p.trackIds.length} tracks · curated</span></span>
				</button>
				<button class="icon-btn" aria-label="Remove {p.title} from library" on:click={() => toggleSave('playlist', p.id)}><Icon name="check" /></button>
			</div>
		{/each}
		{#if !$library.playlists.length && !savedPlaylists.length}
			<p class="muted empty">Create a playlist, or import an AURA-PLAYLIST:// share code from the Share sheet.</p>
		{/if}

	{:else if tab === 'downloads'}
		<div class="row">
			<span class="muted">{downloadedTracks.length} track{downloadedTracks.length === 1 ? '' : 's'} · {formatBytes(downloadBytes)}{queue.length ? ` · ${queue.length} in the queue` : ''}</span>
			{#if downloadedTracks.length}
				<span class="actions">
					<button class="btn sm" on:click={() => playIds(downloadIds, offlineContext)}><Icon name="play" size={14} /> Play</button>
					<button class="btn sm" on:click={removeAllDownloads}><Icon name="trash" size={16} /> Remove all</button>
				</span>
			{/if}
		</div>
		<div class="row">
			<span class="muted">Offline mode — play only what is on this device</span>
			<button class="chip" aria-pressed={$settings.offlineMode} on:click={() => setSetting('offlineMode', !$settings.offlineMode)}>{$settings.offlineMode ? 'On' : 'Off'}</button>
		</div>
		{#if queue.length}
			<h2>Queue</h2>
			{#each queue as job (job.id)}
				<div class="job">
					<span class="truncate"><b>{job.title}</b> <span class="muted">· {job.artist}</span></span>
					<span class="muted state">{jobLabel(job)}</span>
					<button class="icon-btn sm" aria-label="Cancel download of {job.title}" on:click={() => cancelDownload(job.id)}><Icon name="close" size={16} /></button>
					<span class="bar" style="--p:{Math.round((job.fraction || 0) * 100)}%" aria-hidden="true"></span>
				</div>
			{/each}
		{/if}
		{#if downloadedTracks.length}
			<div role="list">
				{#each downloadedTracks as t (t.id)}<TrackRow track={t} queue={downloadIds} context={offlineContext} />{/each}
			</div>
			<p class="muted note">Downloaded audio is stored on this device and plays with the network off. Inside the app the download keeps running in the background, with a notification when it is done.</p>
		{:else}
			<p class="muted empty">Use the download button on any track. Lossless tracks download as FLAC.</p>
		{/if}

	{:else if tab === 'imports'}
		{#if canImport}
			<label class="btn primary file">
				<Icon name="plus" size={18} /> Choose audio files
				<input type="file" accept="audio/*" multiple on:change={onFiles} />
			</label>
			{#if $library.imports.length}<button class="btn file" on:click={() => playImport($library.imports[0])}><Icon name="wave" size={18} /> Play latest import</button>{/if}
			<p class="muted note">Local files are analysed on this device (tempo, key, loudness, vocal score) by the same engine that built the catalog. Nothing is uploaded.</p>
		{:else}
			<div class="row">
				<span class="muted">Local imports are a Pro feature (free to switch).</span>
				<button class="chip" on:click={() => setRole('Pro')}>Switch to Pro</button>
			</div>
		{/if}
		{#each $library.imports as t (t.id)}
			<div class="item">
				<button class="main" on:click={() => playImport(t)}>
					<span class="avatar"><Icon name="wave" size={20} /></span>
					<span><b class="truncate">{t.title}</b><span class="muted truncate">{t.bpm.toFixed(0)} BPM · {t.lufs.toFixed(1)} LUFS · {formatBytes(t.files.lossy.bytes)}</span></span>
				</button>
				<button class="icon-btn" aria-label="Remove import {t.title}" on:click={() => removeImport(t.id)}><Icon name="trash" /></button>
			</div>
		{/each}
		{#if !$library.imports.length}
			<p class="muted empty">No imported files yet.</p>
		{/if}
	{/if}
</div>

<style>
	.page {
		padding: 16px 18px 160px;
	}
	header h1 {
		margin: 0 0 10px;
		font-size: 26px;
		font-weight: 800;
		letter-spacing: -0.02em;
	}
	h2 {
		margin: 16px 0 4px;
		font-size: 12px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	.tabs,
	.chips {
		display: flex;
		gap: 8px;
		overflow-x: auto;
		scrollbar-width: none;
		margin: 0 -18px;
		padding: 0 18px;
	}
	.tabs::-webkit-scrollbar,
	.chips::-webkit-scrollbar {
		display: none;
	}
	.chips {
		flex-wrap: wrap;
		margin: 12px 0 0;
		padding: 0;
	}
	.row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		margin: 14px 0 6px;
		font-size: 13px;
	}
	.actions {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
		justify-content: flex-end;
	}
	.sm {
		height: 34px;
		padding: 0 12px;
		font-size: 13px;
	}
	.empty {
		margin: 28px 0;
		text-align: center;
	}
	.note {
		font-size: 12px;
		margin: 12px 0 0;
	}
	.item {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 6px 0;
	}
	.main {
		display: flex;
		align-items: center;
		gap: 10px;
		flex: 1;
		min-width: 0;
		text-align: left;
	}
	.main img,
	.avatar {
		width: 52px;
		height: 52px;
		border-radius: 12px;
		object-fit: cover;
		flex: 0 0 auto;
	}
	.avatar {
		display: flex;
		align-items: center;
		justify-content: center;
		background: var(--surface-2);
		color: var(--text-dim);
	}
	.main span:last-child {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.main b {
		font-size: 15px;
		font-weight: 650;
	}
	.main span span {
		font-size: 12px;
	}
	.playlist {
		padding-bottom: 8px;
		border-bottom: 1px solid var(--border);
	}
	.mini {
		display: flex;
		align-items: center;
		padding-left: 62px;
	}
	.mini-main {
		flex: 1;
		min-width: 0;
		text-align: left;
		font-size: 13px;
		padding: 5px 0;
	}
	.job {
		position: relative;
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 8px 0;
		font-size: 13px;
	}
	.job > span:first-child {
		flex: 1;
		min-width: 0;
	}
	.job .state {
		font-size: 12px;
		white-space: nowrap;
	}
	.bar {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 2px;
		border-radius: 2px;
		background: linear-gradient(to right, var(--accent) var(--p), var(--track) var(--p));
	}
	.file {
		margin-top: 14px;
		cursor: pointer;
	}
	.file input {
		display: none;
	}
</style>
