<script>
	// Audio-reactive backdrop for Now Playing.  Reads the engine's AnalyserNode (after the
	// limiter, so the picture follows what is actually heard) and draws one of three presets.
	import { onMount, onDestroy } from 'svelte';
	import { engine, player, currentTrack } from '../stores/player.js';
	import { settings } from '../stores/settings.js';

	export let preset = 'tide';
	export let palette = ['#1b2333', '#27344d', '#35486a', '#4a6391'];
	export let accent = '';

	let canvas;
	let raf = 0;
	let timer = 0;
	let freq = null;
	let phase = 0;
	let last = 0;
	const bands = { bass: 0, low: 0, mid: 0, high: 0, level: 0 };
	const BARS = 48;

	$: c2 = palette[2] || '#35486a';
	$: c3 = palette[3] || '#4a6391';
	$: tint = accent || c3;
	$: reduced = $settings.reducedMotion;
	$: playing = $player.isPlaying;
	$: if (canvas && (preset || reduced || playing)) restart();

	function rgba(hex, alpha) {
		const v = String(hex).replace('#', '');
		const n = parseInt(v.length === 3 ? v.replace(/(.)/g, '$1$1') : v, 16);
		return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
	}

	function readSpectrum() {
		const an = engine.analyser;
		if (!an) return false;
		if (!freq || freq.length !== an.frequencyBinCount) freq = new Uint8Array(an.frequencyBinCount);
		an.getByteFrequencyData(freq);
		const hz = (an.context.sampleRate || 44100) / (an.frequencyBinCount * 2);
		const avg = (from, to) => {
			const a = Math.max(1, Math.round(from / hz));
			const b = Math.min(freq.length - 1, Math.round(to / hz));
			let sum = 0;
			for (let i = a; i <= b; i++) sum += freq[i];
			return sum / Math.max(1, b - a + 1) / 255;
		};
		bands.bass = avg(30, 150);
		bands.low = avg(150, 500);
		bands.mid = avg(500, 2000);
		bands.high = avg(2000, 8000);
		bands.level = (bands.bass + bands.low + bands.mid + bands.high) / 4;
		return true;
	}

	function tide(w, h) {
		const lines = [
			{ y: 0.71, amp: 0.022 + bands.bass * 0.06, k: 1.2, v: 0.5, color: c2, a: 0.26 },
			{ y: 0.78, amp: 0.02 + bands.low * 0.055, k: 1.8, v: -0.75, color: c3, a: 0.3 },
			{ y: 0.85, amp: 0.016 + bands.mid * 0.05, k: 2.5, v: 1.05, color: tint, a: 0.36 },
			{ y: 0.92, amp: 0.012 + bands.high * 0.045, k: 3.3, v: -1.35, color: tint, a: 0.46 }
		];
		for (const ln of lines) {
			ctx.beginPath();
			ctx.moveTo(0, h);
			for (let x = 0; x <= w; x += 5) {
				const u = x / w;
				const y = h * ln.y + Math.sin(u * Math.PI * 2 * ln.k + phase * ln.v) * h * ln.amp + Math.sin(u * Math.PI * 2 * ln.k * 2.3 - phase * ln.v * 1.6) * h * ln.amp * 0.35;
				ctx.lineTo(x, y);
			}
			ctx.lineTo(w, h);
			ctx.closePath();
			const g = ctx.createLinearGradient(0, h * (ln.y - ln.amp), 0, h);
			g.addColorStop(0, rgba(ln.color, ln.a));
			g.addColorStop(1, rgba(ln.color, 0));
			ctx.fillStyle = g;
			ctx.fill();
		}
	}

	function bars(w, h) {
		const an = engine.analyser;
		const hz = an ? (an.context.sampleRate || 44100) / (an.frequencyBinCount * 2) : 21.5;
		const gap = 3;
		const bw = (w - gap * (BARS - 1)) / BARS;
		const base = h * 0.92;
		const top = h * 0.56;
		const g = ctx.createLinearGradient(0, base, 0, top);
		g.addColorStop(0, rgba(c2, 0.25));
		g.addColorStop(1, rgba(tint, 0.85));
		ctx.fillStyle = g;
		for (let i = 0; i < BARS; i++) {
			const f0 = 40 * Math.pow(300, i / BARS);
			const f1 = 40 * Math.pow(300, (i + 1) / BARS);
			let v = 0;
			if (freq) {
				const a = Math.max(1, Math.round(f0 / hz));
				const b = Math.min(freq.length - 1, Math.max(a, Math.round(f1 / hz)));
				for (let j = a; j <= b; j++) v = Math.max(v, freq[j]);
			}
			const bh = Math.max(3, (v / 255) * (base - top));
			const x = i * (bw + gap);
			ctx.beginPath();
			ctx.roundRect(x, base - bh, bw, bh, [bw / 2, bw / 2, 0, 0]);
			ctx.fill();
		}
	}

	function orb(w, h) {
		// The ring hugs the artwork (or the lyrics card) so the art stays the centre of the picture.
		let cx = w / 2;
		let cy = h * 0.3;
		let r = Math.min(w, h) * 0.42;
		const art = canvas.parentElement && canvas.parentElement.querySelector('.art');
		if (art) {
			const b = art.getBoundingClientRect();
			const c = canvas.getBoundingClientRect();
			cx = b.left - c.left + b.width / 2;
			cy = b.top - c.top + b.height / 2;
			r = b.width / 2 + 10;
		}
		const an = engine.analyser;
		const hz = an ? (an.context.sampleRate || 44100) / (an.frequencyBinCount * 2) : 21.5;
		ctx.lineCap = 'round';
		for (let i = 0; i < BARS * 2; i++) {
			const mirrored = i < BARS ? i : BARS * 2 - 1 - i;
			const f0 = 40 * Math.pow(250, mirrored / BARS);
			let v = 0;
			if (freq) {
				const a = Math.max(1, Math.round(f0 / hz));
				const b = Math.min(freq.length - 1, Math.max(a, Math.round((f0 * 1.12) / hz)));
				for (let j = a; j <= b; j++) v = Math.max(v, freq[j]);
			}
			const angle = (i / (BARS * 2)) * Math.PI * 2 - Math.PI / 2;
			// Keep the bars inside the screen and below the header, whatever the art size.
			const cos = Math.cos(angle);
			const sin = Math.sin(angle);
			const tx = cos > 0 ? (w - 8 - cx) / cos : cos < 0 ? (8 - cx) / cos : Infinity;
			const ty = sin > 0 ? (h - 8 - cy) / sin : sin < 0 ? (56 - cy) / sin : Infinity;
			const len = Math.min(Math.max(2, Math.min(tx, ty) - r), 4 + (v / 255) * r * 0.34);
			ctx.strokeStyle = rgba(i % 2 ? tint : c3, 0.25 + (v / 255) * 0.6);
			ctx.lineWidth = Math.max(1.5, (Math.PI * r) / BARS);
			ctx.beginPath();
			ctx.moveTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
			ctx.lineTo(cx + Math.cos(angle) * (r + len), cy + Math.sin(angle) * (r + len));
			ctx.stroke();
		}
	}

	let ctx = null;
	function draw(ts) {
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const w = canvas.clientWidth;
		const h = canvas.clientHeight;
		if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round(h * dpr);
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);
		if (!readSpectrum()) {
			bands.bass = bands.low = bands.mid = bands.high = bands.level = 0;
		}
		const dt = Math.min(0.05, (ts - last) / 1000 || 0.016);
		last = ts;
		if (!reduced) phase += dt * (0.9 + bands.level * 2.2);
		if (preset === 'bars') bars(w, h);
		else if (preset === 'orb') orb(w, h);
		else tide(w, h);
	}

	let idleFrames = 0;
	function loop(ts) {
		draw(ts);
		idleFrames = playing ? 0 : idleFrames + 1;
		if (!playing && idleFrames > 120) {
			raf = 0; // paused: keep the last frame on screen instead of redrawing it
			return;
		}
		raf = requestAnimationFrame(loop);
	}

	function restart() {
		if (!canvas) return;
		ctx = canvas.getContext('2d');
		cancelAnimationFrame(raf);
		clearInterval(timer);
		if (reduced) {
			draw(performance.now()); // one still frame, refreshed slowly
			timer = setInterval(() => draw(performance.now()), 1000);
		} else {
			last = performance.now();
			raf = requestAnimationFrame(loop);
		}
	}

	/** Test hook: average band level the last frame saw. */
	export function levels() {
		return { ...bands };
	}

	onMount(restart);
	onDestroy(() => {
		cancelAnimationFrame(raf);
		clearInterval(timer);
	});
</script>

<canvas bind:this={canvas} class="viz" class:paused={!$player.isPlaying} aria-hidden="true"></canvas>

<style>
	.viz {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		z-index: 0;
		opacity: 0.9;
		transition: opacity 0.4s ease;
	}
	.viz.paused {
		opacity: 0.45;
	}
</style>
