<script>
	// Bottom sheet with a spring slide-in (svelte/motion only).
	import { onMount, createEventDispatcher } from 'svelte';
	import { spring } from 'svelte/motion';
	import Icon from './Icon.svelte';

	export let title = '';
	export let open = false;
	const dispatch = createEventDispatcher();
	const y = spring(460, { stiffness: 0.12, damping: 0.55 });
	let lastOpen = false;

	$: if (open && !lastOpen) {
		lastOpen = true;
		y.set(0);
	} else if (!open && lastOpen) {
		lastOpen = false;
		y.set(460);
	}

	onMount(() => {
		if (open) y.set(0);
	});

	function close() {
		dispatch('close');
	}
</script>

{#if open}
	<div class="scrim" role="presentation" on:click={close}></div>
	<section class="sheet" style="transform: translateY({$y}px)" aria-label={title}>
		<header>
			<h2>{title}</h2>
			<button class="icon-btn" aria-label="Close {title}" on:click={close}><Icon name="close" /></button>
		</header>
		<div class="sheet-body"><slot /></div>
	</section>
{/if}
