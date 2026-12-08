<script>
	// 10-band parametric EQ with per-device profiles.
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import { settings, activeEq, setEqBand, setEqQ, setEqPreamp, setEqEnabled, applyEqPreset, setEqDevice, addEqDevice, removeEqDevice } from '../stores/settings.js';
	import { EQ_FREQUENCIES, EQ_LABELS, EQ_PRESETS, EQ_MAX_GAIN_DB, EQ_MIN_Q, EQ_MAX_Q, eqCurve } from '../engines/equalizer.js';
	import { profile, can, setRole } from '../stores/profile.js';

	export let open = false;
	let preset = 'flat';
	$: eq = activeEq();
	$: devices = Object.entries($settings.eqDevices);
	$: curve = eqCurve(eq, 96);
	$: path = curve
		.map((p, i) => {
			const x = (i / (curve.length - 1)) * 340;
			const y = 60 - (Math.max(-12, Math.min(12, p.db)) / 12) * 54;
			return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
		})
		.join(' ');
	$: profilesAllowed = can('eq.device-profiles', $profile.role);

	function newDevice() {
		const name = window.prompt('Device name', 'Studio monitors');
		if (name) addEqDevice(name);
	}
</script>

<Sheet title="Equalizer" {open} on:close>
	<div class="row">
		<span>EQ enabled</span>
		<button class="chip" aria-pressed={eq.enabled} on:click={() => setEqEnabled(!eq.enabled)}>{eq.enabled ? 'On' : 'Off'}</button>
	</div>
	<div class="row">
		<label for="eq-device">Device profile</label>
		<select id="eq-device" value={$settings.eqDevice} on:change={(e) => setEqDevice(e.currentTarget.value)}>
			{#each devices as [id, d] (id)}<option value={id}>{d.name}</option>{/each}
		</select>
	</div>
	{#if profilesAllowed}
		<div class="row">
			<span class="muted">Each device keeps its own curve, Q and preamp.</span>
			<span class="dev">
				<button class="chip" on:click={newDevice}><Icon name="plus" size={14} /> Add</button>
				<button class="chip" disabled={devices.length < 2} on:click={() => removeEqDevice($settings.eqDevice)}><Icon name="trash" size={14} /> Remove</button>
			</span>
		</div>
	{:else}
		<div class="row">
			<span class="muted">Per-device profiles are a Pro feature (free to switch).</span>
			<button class="chip" on:click={() => setRole('Pro')}>Switch to Pro</button>
		</div>
	{/if}
	<div class="row">
		<label for="eq-preset">Preset</label>
		<select id="eq-preset" bind:value={preset} on:change={() => applyEqPreset(preset)}>
			{#each Object.keys(EQ_PRESETS) as name}<option value={name}>{name}</option>{/each}
		</select>
	</div>

	<svg class="curve" viewBox="0 0 340 120" aria-hidden="true">
		<line x1="0" y1="60" x2="340" y2="60" />
		<path d={path} />
	</svg>

	<div class="bands" role="group" aria-label="EQ bands">
		{#each EQ_FREQUENCIES as freq, i}
			<div class="band">
				<span class="val">{eq.bands[i] > 0 ? '+' : ''}{eq.bands[i].toFixed(1)}</span>
				<input
					class="vslider"
					type="range"
					min={-EQ_MAX_GAIN_DB}
					max={EQ_MAX_GAIN_DB}
					step="0.5"
					value={eq.bands[i]}
					aria-label="{EQ_LABELS[i]} Hz gain"
					on:input={(e) => setEqBand(i, Number(e.currentTarget.value))}
				/>
				<span class="hz">{EQ_LABELS[i]}</span>
			</div>
		{/each}
	</div>

	<div class="row">
		<label for="eq-q">Q · {eq.q.toFixed(2)}</label>
		<input id="eq-q" type="range" min={EQ_MIN_Q} max={EQ_MAX_Q} step="0.05" value={eq.q} style="--fill:{(eq.q / EQ_MAX_Q) * 100}%" on:input={(e) => setEqQ(Number(e.currentTarget.value))} />
	</div>
	<div class="row">
		<label for="eq-pre">Preamp · {eq.preampDb > 0 ? '+' : ''}{eq.preampDb.toFixed(1)} dB</label>
		<input id="eq-pre" type="range" min={-EQ_MAX_GAIN_DB} max={EQ_MAX_GAIN_DB} step="0.5" value={eq.preampDb} style="--fill:{((eq.preampDb + EQ_MAX_GAIN_DB) / (2 * EQ_MAX_GAIN_DB)) * 100}%" on:input={(e) => setEqPreamp(Number(e.currentTarget.value))} />
	</div>
	<p class="muted note">10 peaking biquads at 31 Hz – 16 kHz (±12 dB) followed by a tanh soft-clip limiter. The response above is computed with the same RBJ coefficients the live filters use.</p>
</Sheet>

<style>
	.curve {
		width: 100%;
		height: 110px;
		margin: 10px 0 2px;
		border-radius: 12px;
		background: var(--surface);
	}
	.curve line {
		stroke: var(--border);
		stroke-width: 1;
	}
	.curve path {
		fill: none;
		stroke: var(--accent);
		stroke-width: 2;
		stroke-linejoin: round;
	}
	.bands {
		display: flex;
		justify-content: space-between;
		gap: 2px;
		padding: 4px 0 8px;
	}
	.band {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 4px;
		flex: 1;
		min-width: 0;
	}
	.vslider {
		writing-mode: vertical-lr;
		direction: rtl;
		width: 26px;
		height: 132px;
	}
	.val,
	.hz {
		font-size: 10px;
		font-variant-numeric: tabular-nums;
		color: var(--text-dim);
	}
	.dev {
		display: flex;
		gap: 6px;
	}
	.note {
		font-size: 12px;
		margin: 12px 0 0;
	}
	select {
		max-width: 180px;
	}
</style>
