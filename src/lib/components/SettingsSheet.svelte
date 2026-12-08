<script>
	import { createEventDispatcher } from 'svelte';
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import { settings, THEMES, setTheme, setCrossfade, setSetting } from '../stores/settings.js';
	import { profile, ROLES, setRole, setDisplayName, syncKey, setSyncKey } from '../stores/profile.js';
	import { openSheet } from '../stores/ui.js';
	import { catalog } from '../stores/catalog.js';
	import { player, setSleepTimer } from '../stores/player.js';
	import { can } from '../stores/profile.js';
	import { sync, flushSync, scheduleSync } from '../stores/sync.js';
	import { apiOnline } from '../api.js';
	import { showToast } from '../stores/ui.js';
	import { swState, installable, applyInstallPrompt } from '../pwa.js';
	import { downloads } from '../stores/downloads.js';
	import { mediaNotification } from '../stores/mediaNotification.js';
	import { isNative, nativePlugin } from '../native.js';

	const VISUALIZER_PRESETS = [['tide', 'Tide'], ['bars', 'Bars'], ['orb', 'Orb']];
	$: customAllowed = can('visualizer.custom', $profile.role);
	async function syncNow() {
		const out = await flushSync();
		showToast(out ? `Synced · ${out.applied.length} change${out.applied.length === 1 ? '' : 's'} sent` : $apiOnline === false ? 'API unreachable — changes stay queued on this device' : 'Sync failed');
	}
	// The sync key is the library's namespace on the API: paste another device's key to share it.
	function applySyncKey(e) {
		const key = e.currentTarget.value.trim();
		if (key === $syncKey) return;
		if (!setSyncKey(key)) {
			e.currentTarget.value = $syncKey;
			showToast('A sync key is 16–64 letters, digits, - or _');
			return;
		}
		showToast('Sync key saved — syncing');
		scheduleSync(300);
	}
	async function copySyncKey() {
		try {
			await navigator.clipboard.writeText($syncKey);
			showToast('Sync key copied');
		} catch {
			showToast($syncKey);
		}
	}

	export let open = false;
	const dispatch = createEventDispatcher();
	$: xf = $settings.crossfade;
	$: native = isNative();
	$: notifications = $mediaNotification.granted;
	async function askNotifications() {
		const plugin = nativePlugin('TideMedia') || nativePlugin('TideDownloads');
		if (!plugin) return;
		try {
			const result = await plugin.requestNotifications();
			mediaNotification.update((s) => ({ ...s, granted: Boolean(result && result.granted) }));
		} catch {
			/* the dialog could not be shown */
		}
	}
</script>

<Sheet title="Settings" {open} on:close>
	<h3>Appearance</h3>
	<div class="themes">
		{#each THEMES as t (t.id)}
			<button class="theme" class:on={$settings.theme === t.id} aria-pressed={$settings.theme === t.id} on:click={() => setTheme(t.id)}>
				<span class="swatch" style="background:{t.color}"></span>{t.label}
			</button>
		{/each}
	</div>

	<h3>Audio</h3>
	<div class="row">
		<label for="quality">Quality</label>
		<select id="quality" value={$settings.quality} on:change={(e) => setSetting('quality', e.currentTarget.value)}>
			<option value="lossless">Lossless (FLAC where available)</option>
			<option value="high">High (MP3 128 kbps)</option>
		</select>
	</div>
	<div class="row">
		<span>Loudness normalisation · −14 LUFS</span>
		<button class="chip" aria-pressed={$settings.normalize} on:click={() => setSetting('normalize', !$settings.normalize)}>{$settings.normalize ? 'On' : 'Off'}</button>
	</div>
	<div class="row">
		<label for="xf-mode">Transition</label>
		<select id="xf-mode" value={xf.mode} on:change={(e) => setCrossfade({ mode: e.currentTarget.value })}>
			<option value="auto">AURA-DJ auto (one bar, beat-aligned)</option>
			<option value="fixed">Fixed crossfade</option>
			<option value="gapless">Gapless (sample-continuous)</option>
		</select>
	</div>
	{#if xf.mode === 'fixed'}
		<div class="row">
			<label for="xf-sec">Fade · {xf.seconds.toFixed(1)} s</label>
			<input id="xf-sec" type="range" min="0.5" max="12" step="0.5" value={xf.seconds} style="--fill:{(xf.seconds / 12) * 100}%" on:input={(e) => setCrossfade({ seconds: Number(e.currentTarget.value) })} />
		</div>
	{/if}
	{#if xf.mode !== 'gapless'}
		<div class="row">
			<span>Start the fade on a beat</span>
			<button class="chip" aria-pressed={xf.beatAlign} on:click={() => setCrossfade({ beatAlign: !xf.beatAlign })}>{xf.beatAlign ? 'On' : 'Off'}</button>
		</div>
	{/if}
	<div class="row">
		<span>Haptics</span>
		<button class="chip" aria-pressed={$settings.haptics} on:click={() => setSetting('haptics', !$settings.haptics)}>{$settings.haptics ? 'On' : 'Off'}</button>
	</div>

	<h3>Offline & downloads</h3>
	<div class="row">
		<span>Offline mode · play only what is on this device</span>
		<button class="chip" aria-pressed={$settings.offlineMode} on:click={() => setSetting('offlineMode', !$settings.offlineMode)}>{$settings.offlineMode ? 'On' : 'Off'}</button>
	</div>
	<div class="row">
		<span>Auto-download liked tracks on Wi-Fi</span>
		<button class="chip" aria-pressed={$settings.autoDownloadLikes} on:click={() => setSetting('autoDownloadLikes', !$settings.autoDownloadLikes)}>{$settings.autoDownloadLikes ? 'On' : 'Off'}</button>
	</div>
	<div class="row">
		<label for="dl-quality">Download quality</label>
		<select id="dl-quality" value={$settings.downloadQuality || 'best'} on:change={(e) => setSetting('downloadQuality', e.currentTarget.value)}>
			<option value="best">Best available (FLAC where there is one)</option>
			<option value="lossy">Smaller files (MP3)</option>
		</select>
	</div>
	{#if native}
		<div class="row">
			<span class="muted">Background downloads · {$downloads.native ? 'on' : 'unavailable'} · notifications {notifications === null ? 'not asked yet' : notifications ? 'allowed' : 'blocked'}</span>
			<button class="btn sm" on:click={askNotifications}>Allow</button>
		</div>
	{/if}

	<h3>Visualizer</h3>
	<div class="row">
		<span>Audio-reactive backdrop</span>
		<button class="chip" aria-pressed={$settings.visualizer} on:click={() => setSetting('visualizer', !$settings.visualizer)}>{$settings.visualizer ? 'On' : 'Off'}</button>
	</div>
	<div class="row">
		<span>Preset</span>
		<span class="sleep">
			{#each VISUALIZER_PRESETS as [id, label]}
				<button class="chip" aria-pressed={$settings.visualizerPreset === id} on:click={() => setSetting('visualizerPreset', id)}>{label}</button>
			{/each}
		</span>
	</div>
	<div class="row">
		<span>Custom colour {customAllowed ? '' : '· Pro'}</span>
		{#if customAllowed}
			<span class="sleep">
				<input type="color" aria-label="Visualizer colour" value={$settings.visualizerAccent || '#5eead4'} on:input={(e) => setSetting('visualizerAccent', e.currentTarget.value)} />
				<button class="chip" on:click={() => setSetting('visualizerAccent', '')}>Track palette</button>
			</span>
		{:else}
			<button class="chip" on:click={() => setRole('Pro')}>Switch to Pro</button>
		{/if}
	</div>
	<div class="row">
		<span>Reduce motion</span>
		<button class="chip" aria-pressed={$settings.reducedMotion} on:click={() => setSetting('reducedMotion', !$settings.reducedMotion)}>{$settings.reducedMotion ? 'On' : 'Off'}</button>
	</div>

	<h3>Sync</h3>
	<div class="row">
		<span class="muted">{$sync.state === 'synced' ? `Synced ${new Date($sync.lastSyncedAt).toLocaleTimeString()}` : $sync.state === 'offline' || $apiOnline === false ? 'API unreachable — queued on this device' : $sync.state === 'syncing' ? `Syncing ${$sync.pending}…` : $sync.state === 'error' ? `Sync failed: ${$sync.error}` : 'Not synced yet'}</span>
		<button class="btn sm" on:click={syncNow}>Sync now</button>
	</div>
	<div class="row">
		<label for="sync-key">Sync key</label>
		<span class="key">
			<input id="sync-key" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" maxlength="64" value={$syncKey} on:change={applySyncKey} />
			<button class="btn sm" on:click={copySyncKey}>Copy</button>
		</span>
	</div>
	<p class="muted about">The same key on another device syncs the same library and history. Anyone who has the key can change that library, so keep it private.</p>
	<div class="row">
		<label for="api-base">API base URL</label>
		<input id="api-base" type="url" inputmode="url" placeholder="same origin" value={$settings.apiBase} on:change={(e) => setSetting('apiBase', e.currentTarget.value.trim())} />
	</div>

	<h3>Device</h3>
	<div class="row">
		<span class="muted">Offline shell · {$swState.state === 'active' ? 'ready' : $swState.state === 'unsupported' ? 'not supported here' : $swState.state === 'failed' ? `failed: ${$swState.error}` : $swState.state}</span>
		{#if $installable}
			<button class="btn sm" on:click={applyInstallPrompt}>Install app</button>
		{:else}
			<span class="muted">Add to Home Screen</span>
		{/if}
	</div>

	<h3>Sleep timer</h3>
	<div class="row">
		<span class="muted">{$player.sleep.mode === 'minutes' ? `${Math.floor($player.sleep.remaining / 60)}:${String($player.sleep.remaining % 60).padStart(2, '0')} left` : $player.sleep.mode === 'track' ? 'Stops after this track' : 'Off'}</span>
		<span class="sleep">
			{#each [['off', 'Off'], [15, '15 min'], [30, '30 min'], [60, '60 min'], ['track', 'End of track']] as [mode, label]}
				<button class="chip" aria-pressed={$player.sleep.mode === (mode === 'off' ? 'off' : mode === 'track' ? 'track' : 'minutes')} on:click={() => setSleepTimer(mode)}>{label}</button>
			{/each}
		</span>
	</div>

	<h3>Account · local role</h3>
	<div class="row">
		<label for="role">Tier</label>
		<select id="role" value={$profile.role} on:change={(e) => setRole(e.currentTarget.value)}>
			{#each ROLES as r}<option value={r}>{r}</option>{/each}
		</select>
	</div>
	<div class="row">
		<label for="name">Display name</label>
		<input id="name" type="text" value={$profile.displayName} maxlength="40" on:change={(e) => setDisplayName(e.currentTarget.value)} />
	</div>

	<h3>Diagnostics</h3>
	<div class="row">
		<span>Parity, EQ, crossfade, IndexedDB</span>
		<button class="btn primary sm" on:click={() => openSheet('inspector')}><Icon name="check" size={16} /> Inspector</button>
	</div>

	<h3>About</h3>
	<p class="muted about">{$catalog.meta ? $catalog.meta.notice : 'Bundled open-licensed library.'}</p>
	<p class="muted about">AURA-TIDES is an independent player. It does not stream any commercial catalog and is not affiliated with Spotify or any other streaming service.</p>
</Sheet>

<style>
	h3 {
		margin: 16px 0 4px;
		font-size: 11px;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--text-dim);
	}
	h3:first-child {
		margin-top: 0;
	}
	.themes {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
	}
	.theme {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 10px;
		border-radius: 12px;
		border: 1px solid var(--border);
		background: var(--surface);
		font-size: 13px;
		font-weight: 600;
		text-align: left;
	}
	.theme.on {
		border-color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
	}
	.swatch {
		width: 18px;
		height: 18px;
		border-radius: 50%;
		border: 1px solid var(--border);
		flex: 0 0 auto;
	}
	.sm {
		height: 34px;
		padding: 0 12px;
		font-size: 13px;
	}
	.about {
		font-size: 12px;
		margin: 6px 0;
	}
	.sleep {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 6px;
	}
	select,
	input[type='text'] {
		max-width: 200px;
	}
	.key {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}
	.key input {
		width: 132px;
		font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
		font-size: 13px;
	}
</style>
