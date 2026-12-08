<script>
	import NowPlaying from '$lib/components/NowPlaying.svelte';
	import { openSheet } from '$lib/stores/ui.js';
</script>

<NowPlaying on:open={(e) => openSheet(e.detail)} />
