<script>
	// Gooey dock: the active bubble springs between items (svelte/motion spring).
	import { spring } from 'svelte/motion';
	import { page } from '$app/stores';
	import Icon from './Icon.svelte';

	export let items = [];
	const SLOT = 64;
	const x = spring(0, { stiffness: 0.12, damping: 0.55 });
	let lastIndex = -1;
	$: index = Math.max(0, items.findIndex((i) => $page.url.pathname === i.href || (i.href !== '/' && $page.url.pathname.startsWith(i.href))));
	$: if (index !== lastIndex) {
		lastIndex = index;
		x.set(index * SLOT);
	}
</script>

<nav class="dock-wrap" aria-label="Primary">
	<svg width="0" height="0" aria-hidden="true">
		<defs>
			<filter id="aura-goo">
				<feGaussianBlur in="SourceGraphic" stdDeviation="7" result="blur" />
				<feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="goo" />
				<feComposite in="SourceGraphic" in2="goo" operator="atop" />
			</filter>
		</defs>
	</svg>
	<div class="dock glass" style="--n:{items.length}">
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
		width: 64px;
		height: 44px;
		border-radius: 22px;
		background: var(--accent);
		will-change: transform;
	}
	.item {
		position: relative;
		width: 64px;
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
