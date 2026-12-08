<script>
	// Gooey dock: the active bubble springs between items (svelte/motion spring).
	import { spring } from 'svelte/motion';
	import { page } from '$app/stores';
	import { onMount } from 'svelte';
	import Icon from './Icon.svelte';

	export let items = [];
	const x = spring(0, { stiffness: 0.12, damping: 0.55 });
	let lastIndex = -1;
	let width = 390;
	onMount(() => {
		const measure = () => (width = window.innerWidth);
		measure();
		window.addEventListener('resize', measure);
		return () => window.removeEventListener('resize', measure);
	});
	// Six destinations share the bar: the slots shrink so the dock still fits a narrow phone.
	$: slot = Math.max(40, Math.min(items.length > 5 ? 58 : 64, Math.floor((width - 16) / Math.max(1, items.length))));
	$: index = Math.max(0, items.findIndex((i) => $page.url.pathname === i.href || (i.href !== '/' && $page.url.pathname.startsWith(i.href))));
	$: if (index !== lastIndex || slot) {
		lastIndex = index;
		x.set(index * slot);
	}
</script>

<nav class="dock-wrap" aria-label="Primary" bind:clientWidth={width}>
	<svg width="0" height="0" aria-hidden="true">
		<defs>
			<filter id="aura-goo">
				<feGaussianBlur in="SourceGraphic" stdDeviation="7" result="blur" />
				<feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="goo" />
				<feComposite in="SourceGraphic" in2="goo" operator="atop" />
			</filter>
		</defs>
	</svg>
	<div class="dock glass" style="--n:{items.length};--slot:{slot}px">
		<div class="goo" aria-hidden="true">
			<span class="bubble" style="transform: translateX({$x}px)"></span>
		</div>
		{#each items as item, i (item.href)}
			<a class="item" class:on={i === index} href={item.href} aria-current={i === index ? 'page' : undefined} aria-label={item.label}>
				<Icon name={item.icon} size={22} />
				<span class="label">{item.label}</span>
			</a>
		{/each}
	</div>
</nav>

<style>
	.dock-wrap {
		position: absolute;
		left: 0;
		right: 0;
		bottom: 14px;
		z-index: 20;
		display: flex;
		justify-content: center;
		pointer-events: none;
	}
	.dock {
		position: relative;
		display: flex;
		height: 56px;
		padding: 0 4px;
		border-radius: 28px;
		pointer-events: auto;
	}
	.goo {
		position: absolute;
		inset: 0;
		filter: url(#aura-goo);
		pointer-events: none;
	}
	.bubble {
		position: absolute;
		left: 4px;
		top: 6px;
		width: var(--slot, 64px);
		height: 44px;
		border-radius: 22px;
		background: var(--accent);
		will-change: transform;
	}
	.item {
		position: relative;
		width: var(--slot, 64px);
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 1px;
		color: var(--text-dim);
		font-size: 9.5px;
		font-weight: 600;
	}
	.item.on {
		color: var(--accent-ink);
	}
	.label {
		line-height: 1;
	}
</style>
