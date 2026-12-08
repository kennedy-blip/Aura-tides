<script>
	// Live RBAC role chip: shows the current tier and cycles Standard → Pro → Admin.
	import { createEventDispatcher } from 'svelte';
	import { profile, ROLES, setRole } from '../stores/profile.js';
	import Icon from './Icon.svelte';

	const dispatch = createEventDispatcher();
	function cycle() {
		const next = ROLES[(ROLES.indexOf($profile.role) + 1) % ROLES.length];
		setRole(next);
		dispatch('change', next);
	}
</script>

<button class="chip role" data-role={$profile.role} title="Local role (switch freely)" on:click={cycle} aria-label="Role: {$profile.role}. Activate to switch tier.">
	<Icon name={$profile.role === 'Admin' ? 'lock' : $profile.role === 'Pro' ? 'sparkles' : 'info'} size={14} />
	{$profile.role}
</button>

<style>
	.role {
		height: 26px;
		padding: 0 9px;
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.06em;
	}
	.role[data-role='Pro'] {
		color: var(--accent);
	}
	.role[data-role='Admin'] {
		color: var(--danger);
	}
</style>
