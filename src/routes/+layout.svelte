<script>
	import '../app.css';
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { page } from '$app/stores';
	import { loadCatalog } from '$lib/stores/catalog.js';
	import { hydrateSettings } from '$lib/stores/settings.js';
	import { hydrateProfile } from '$lib/stores/profile.js';
	import { hydrateLibrary } from '$lib/stores/library.js';
	import { hydrateHistory } from '$lib/stores/history.js';
	import { player, engine, playTrack, stop, toggle, next, seek, prepareDefaultQueue, setSleepTimer, mediaSessionActions } from '$lib/stores/player.js';
	import { registerServiceWorker, installPrompt, startWakeLock, wakeLockStatus, applyInstallPrompt, swState, installable } from '$lib/pwa.js';
	import { settings, setCrossfade, setSetting } from '$lib/stores/settings.js';
	import { catalog } from '$lib/stores/catalog.js';
	import { library } from '$lib/stores/library.js';
	import { profile, setRole } from '$lib/stores/profile.js';
	import { dj, startRadio, stopRadio, setSteer, playMix, whyNext } from '$lib/stores/dj.js';
	import { sync, flushSync, startSync } from '$lib/stores/sync.js';
	import { room, createRoom, joinRoom, leaveRoom, sendChat, memberId } from '$lib/stores/rooms.js';
	import { apiOnline, checkApi } from '$lib/api.js';
	import { history } from '$lib/stores/history.js';
	import { downloads, initDownloads, cancelDownload, autoDownloadLikes } from '$lib/stores/downloads.js';
	import { initMediaNotification, mediaNotification } from '$lib/stores/mediaNotification.js';
	import { sheet, openSheet, closeSheet, toast } from '$lib/stores/ui.js';
	import Dock from '$lib/components/Dock.svelte';
	import MiniPlayer from '$lib/components/MiniPlayer.svelte';
	import QueueSheet from '$lib/components/QueueSheet.svelte';
	import EqSheet from '$lib/components/EqSheet.svelte';
	import SettingsSheet from '$lib/components/SettingsSheet.svelte';
	import InspectorSheet from '$lib/components/InspectorSheet.svelte';
	import ShareSheet from '$lib/components/ShareSheet.svelte';
	import TrackMenuSheet from '$lib/components/TrackMenuSheet.svelte';
	import FullVersionSheet from '$lib/components/FullVersionSheet.svelte';
	import DjSheet from '$lib/components/DjSheet.svelte';
	import Icon from '$lib/components/Icon.svelte';

	const dockItems = [
		{ href: '/', label: 'Playing', icon: 'wave' },
		{ href: '/browse', label: 'Browse', icon: 'compass' },
		{ href: '/search', label: 'Search', icon: 'search' },
		{ href: '/world', label: 'World', icon: 'globe' },
		{ href: '/library', label: 'Library', icon: 'library' },
		{ href: '/dj', label: 'AURA-DJ', icon: 'sparkles' }
	];
	let device;
	let ready = false;
	let bootError = null;
	let inspector;

	$: isPlayer = $page.url.pathname === '/';

	onMount(async () => {
		try {
			await Promise.all([loadCatalog(), hydrateSettings(), hydrateProfile(), hydrateLibrary(), hydrateHistory()]);
			ready = true;
			prepareDefaultQueue();
			startSync();
			// Android: the media notification and the background download service (the web build
			// falls back to the browser's own Media Session and fetches downloads in the page).
			initMediaNotification();
			initDownloads();
			// The APK serves its own assets (no service worker in the Android WebView).
			if (!window.Capacitor) registerServiceWorker();
			installPrompt();
			startWakeLock();
		} catch (err) {
			bootError = String((err && err.message) || err);
		}
		// Automation hook (Inspector + end-to-end tests).
		window.__aura = {
			...(window.__aura || {}),
			player,
			engine,
			settings,
			catalog,
			library,
			profile,
			history,
			downloads,
			cancelDownload,
			autoDownloadLikes,
			mediaNotification,
			openSheet,
			closeSheet,
			playTrack,
			stop,
			toggle,
			next,
			seek,
			setCrossfade,
			setSetting,
			setSleepTimer,
			dj,
			startRadio,
			stopRadio,
			setSteer,
			playMix,
			whyNext,
			setRole,
			sync,
			flushSync,
			room,
			createRoom,
			joinRoom,
			leaveRoom,
			sendChat,
			memberId,
			mediaSession: mediaSessionActions,
			wakeLock: wakeLockStatus,
			installApp: applyInstallPrompt,
			swState,
			installable,
			checkApi,
			apiOnline,
			state: (name) => get({ player, settings, catalog, library, profile, history, dj, sync, room, downloads, mediaNotification }[name]),
			runInspector: () => (inspector ? inspector.run() : null),
			// Android's back button asks first (MainActivity): an open sheet closes before the page goes back.
			handleBack: () => {
				if (!get(sheet)) return false;
				closeSheet();
				return true;
			}
		};
		window.__auraBack = () => (window.__aura && window.__aura.handleBack ? window.__aura.handleBack() : false);
		// Offline shell: registered for the web build only (the APK serves its own assets).
		if (import.meta.env.PROD && 'serviceWorker' in navigator && !window.Capacitor) {
			navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
		}
	});

	function onPointer(e) {
		if (!device) return;
		const r = device.getBoundingClientRect();
		device.style.setProperty('--light-x', `${e.clientX - r.left}px`);
		device.style.setProperty('--light-y', `${e.clientY - r.top}px`);
	}
</script>

<div class="stage">
	<div class="device" bind:this={device} on:pointermove={onPointer}>
		{#if bootError}
			<div class="boot">
				<Icon name="info" size={32} />
				<h1>Could not start</h1>
				<p class="muted">{bootError}</p>
				<button class="btn primary" on:click={() => location.reload()}>Reload</button>
			</div>
		{:else if !ready}
			<div class="boot"><Icon name="wave" size={40} /><p class="muted">Loading library…</p></div>
		{:else}
			<main class="view"><slot /></main>
			{#if !isPlayer}<MiniPlayer />{/if}
			<Dock items={dockItems} />
			<QueueSheet open={$sheet === 'queue'} on:close={closeSheet} />
			<EqSheet open={$sheet === 'eq'} on:close={closeSheet} />
			<SettingsSheet open={$sheet === 'settings'} on:close={closeSheet} />
			<InspectorSheet bind:this={inspector} open={$sheet === 'inspector'} on:close={closeSheet} />
			<ShareSheet open={$sheet === 'share'} on:close={closeSheet} />
			<TrackMenuSheet open={$sheet === 'track'} on:close={closeSheet} />
			<FullVersionSheet open={$sheet === 'full'} on:close={closeSheet} />
			<DjSheet open={$sheet === 'dj'} on:close={closeSheet} />
			{#if $toast}<div class="toast glass" role="status">{$toast}</div>{/if}
		{/if}
	</div>
</div>

<style>
	.boot {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 10px;
		padding: 24px;
		text-align: center;
	}
	.boot h1 {
		font-size: 20px;
		margin: 0;
	}
	.toast {
		position: absolute;
		left: 50%;
		bottom: 152px;
		transform: translateX(-50%);
		z-index: 40;
		padding: 10px 16px;
		border-radius: 14px;
		font-size: 13px;
		font-weight: 600;
		max-width: 80%;
		text-align: center;
	}
</style>
