"""AURA-TIDES · audio feature analysis + catalog builder  (Python 3.12, stdlib-only core)

Two halves live in this module:

1. **Reference analyzers** — pure-stdlib DSP estimators (spectral-flux onsets, tempo by
   onset autocorrelation, beat phase, K-weighted loudness, chroma/key, and the
   energy / danceability / valence / acousticness / instrumentalness feature vector).
   Every function here is mirrored 1:1 by ``src/lib/engines/featureMirror.js`` and
   ``src/lib/engines/beatDetect.js``; the Inspector checks them against the golden
   vectors emitted by ``--emit-golden``.

2. **Catalog builder** — ``--build-catalog`` procedurally synthesises the bundled
   open-licensed library (real audio, artwork, synced lyrics, metadata).  The builder
   needs numpy / scipy / soundfile / lameenc / pillow (see requirements-dev.txt); they
   are imported lazily so the API and the mirrors stay dependency-free.

The bundled library is *generated* music (CC0-1.0).  It is not a commercial catalog.

CLI
---
    python3 python_tides/audio_feature_analysis.py --build-catalog public/catalog
    python3 python_tides/audio_feature_analysis.py --emit-golden public/catalog/golden_vectors.json
    python3 python_tides/audio_feature_analysis.py --analyze path/to/file.flac
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import time
from array import array

# --------------------------------------------------------------------------- constants (mirrored in JS)
ANALYSIS_RATE = 11025          # Hz — mono analysis rate (44.1 kHz / 4)
FLUX_N = 1024                  # spectral-flux frame (93 ms — resolves bass onsets)
FLUX_HOP = 256                 # 43.07 frames / s, 75 % overlap
CHROMA_N = 2048                # chroma frame (186 ms)
CHROMA_HOP = 2048
CHROMA_SECONDS = 48.0          # the middle of the track is used for key detection (capped)
CHROMA_MIN_HZ = 60.0
CHROMA_MAX_HZ = 1400.0
BASS_DECIM = 8                 # bass chroma runs at ANALYSIS_RATE / 8
BASS_N = 4096                  # 2.97 s window: resolves semitones down to A1 (roots are 65–124 Hz)
BASS_HOP = 2048
BASS_SECONDS = 48.0
BASS_MIN_HZ = 55.0
BASS_MAX_HZ = 135.0
BASS_WEIGHT = 1.0              # how much the bass chroma adds to the key chroma
ENDING_SECONDS = 2.0           # the last chord of a piece is normally its tonic
ENDING_WEIGHT = 1.5
TEMPO_MIN_BPM = 60.0
TEMPO_MAX_BPM = 200.0
TEMPO_PRIOR_CENTER = 120.0
TEMPO_PRIOR_WIDTH = 70.0
OCTAVE_PRIOR_CENTER = 132.0    # preferred tactus when the low band cannot decide the metrical level
OCTAVE_PRIOR_WIDTH = 60.0
OCTAVE_KICK_WEIGHT = 0.20      # low-band pulse at the beat
OCTAVE_PRIOR_WEIGHT = 0.15     # tempo prior
BEAT_WINDOW_BIAS = 0.68        # flux peaks ~0.68 window before the onset (calibrated on the golden signal)
VOCAL_BAND_LO = 300.0          # vocal formant band used by the voice-likeness heuristic
VOCAL_BAND_HI = 3400.0
LOW_BAND_HZ = 140.0            # kick / bass band used by the danceability pulse
VOCAL_CV_LO = 0.42             # band-envelope coefficient of variation where the score starts rising
VOCAL_CV_SPAN = 0.12
VOCAL_SKEW_LO = 0.80           # sparse, loud syllables give the envelope a positive skew
VOCAL_SKEW_SPAN = 0.25
K_SR = 48000                   # BS.1770 K-weighting is defined at 48 kHz
TARGET_LUFS = -14.0

KS_MAJOR = (6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88)
KS_MINOR = (6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17)
NOTE_NAMES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")

FEATURE_KEYS = ("energy", "danceability", "valence", "acousticness", "instrumentalness",
                "tempo", "loudness", "mode")


def clamp01(x: float) -> float:
    return 0.0 if x < 0.0 else (1.0 if x > 1.0 else x)


def round_half_up(x: float, digits: int) -> float:
    """Deterministic rounding shared with the JS mirror (Math.round is not banker's rounding)."""
    p = 10.0 ** digits
    return math.floor(x * p + 0.5) / p


# --------------------------------------------------------------------------- FFT (radix-2, real input)
_FFT_CACHE: dict[int, tuple] = {}


def _fft_tables(n: int):
    t = _FFT_CACHE.get(n)
    if t is None:
        stages = []
        length = 2
        while length <= n:
            half = length >> 1
            ang = -2.0 * math.pi / length
            wr = [math.cos(ang * k) for k in range(half)]
            wi = [math.sin(ang * k) for k in range(half)]
            stages.append((length, half, wr, wi))
            length <<= 1
        rev = [0] * n
        j = 0
        for i in range(1, n):
            bit = n >> 1
            while j & bit:
                j ^= bit
                bit >>= 1
            j |= bit
            rev[i] = j
        t = (rev, stages)
        _FFT_CACHE[n] = t
    return t


def fft_magnitude(x, n: int) -> list[float]:
    """Magnitude spectrum (n//2 + 1 bins) of a real frame, zero-padded to n."""
    rev, stages = _fft_tables(n)
    re = [0.0] * n
    im = [0.0] * n
    ln = len(x)
    for i in range(n):
        re[rev[i]] = x[i] if i < ln else 0.0
    for length, half, wr, wi in stages:
        for i in range(0, n, length):
            for k in range(half):
                a = i + k
                b = a + half
                tr = re[b] * wr[k] - im[b] * wi[k]
                ti = re[b] * wi[k] + im[b] * wr[k]
                re[b] = re[a] - tr
                im[b] = im[a] - ti
                re[a] = re[a] + tr
                im[a] = im[a] + ti
    half_n = n >> 1
    return [math.sqrt(re[k] * re[k] + im[k] * im[k]) for k in range(half_n + 1)]


def hann(n: int) -> list[float]:
    return [0.5 - 0.5 * math.cos(2.0 * math.pi * i / (n - 1)) for i in range(n)]


# --------------------------------------------------------------------------- onsets / tempo / beats
def spectral_flux(pcm: list[float], n: int = FLUX_N, hop: int = FLUX_HOP):
    """Half-wave rectified spectral flux of sqrt-magnitudes.

    Returns (flux, avg_power, band_env, low_flux): the mean power spectrum over all frames,
    the per-frame RMS of the vocal formant band and the flux of the kick / bass band.
    """
    frames = 1 + (len(pcm) - n) // hop if len(pcm) >= n else 0
    window = hann(n)
    k_lo = int(math.ceil(VOCAL_BAND_LO * n / ANALYSIS_RATE))
    k_hi = int(math.floor(VOCAL_BAND_HI * n / ANALYSIS_RATE))
    k_low = int(math.floor(LOW_BAND_HZ * n / ANALYSIS_RATE))
    flux = [0.0] * frames
    low_flux = [0.0] * frames
    avg_power = [0.0] * (n // 2 + 1)
    band_env = [0.0] * frames
    prev = None
    for f in range(frames):
        base = f * hop
        mags = fft_magnitude([pcm[base + i] * window[i] for i in range(n)], n)
        cur = [math.sqrt(m) for m in mags]
        band = 0.0
        for k in range(1, n // 2):
            avg_power[k] += mags[k] * mags[k]
        for k in range(k_lo, k_hi + 1):
            band += mags[k] * mags[k]
        band_env[f] = math.sqrt(band)
        if prev is not None:
            s = 0.0
            for k in range(1, n // 2):
                d = cur[k] - prev[k]
                if d > 0.0:
                    s += d
            flux[f] = s
            s = 0.0
            for k in range(1, k_low + 1):
                d = cur[k] - prev[k]
                if d > 0.0:
                    s += d
            low_flux[f] = s
        prev = cur
    if frames > 0:
        avg_power = [p / frames for p in avg_power]
    return flux, avg_power, band_env, low_flux


def normalize_envelope(flux: list[float]) -> list[float]:
    mx = 0.0
    for v in flux:
        if v > mx:
            mx = v
    mx = mx + 1e-9
    return [v / mx for v in flux]


def autocorrelation(env: list[float], max_lag: int) -> list[float]:
    """Normalised autocorrelation of the mean-removed envelope, lags 0..max_lag."""
    n = len(env)
    mean = sum(env) / n if n else 0.0
    e = [v - mean for v in env]
    ac0 = 0.0
    for v in e:
        ac0 += v * v
    ac0 = ac0 + 1e-12
    ac = [1.0]
    top = min(max_lag, n - 2)
    for lag in range(1, top + 1):
        s = 0.0
        for i in range(n - lag):
            s += e[i] * e[i + lag]
        ac.append(s * n / ((n - lag) * ac0))  # unbiased lag, normalised by the mean square
    return ac


def _interp(ac: list[float], x: float) -> float:
    i = int(math.floor(x))
    frac = x - i
    if i < 0:
        return ac[0]
    if i + 1 >= len(ac):
        return ac[len(ac) - 1]
    return ac[i] * (1.0 - frac) + ac[i + 1] * frac


def _peak_near(ac: list[float], x: float, span: float = 0.015) -> float:
    """Largest autocorrelation value within +-span (relative) of the lag x."""
    best = _interp(ac, x)
    for i in range(-3, 4):
        if i == 0:
            continue
        v = _interp(ac, x * (1.0 + span * i / 3.0))
        if v > best:
            best = v
    return best


def estimate_tempo(env: list[float], fps: float, low_env: list[float]):
    """Tempo from the onset autocorrelation.

    1. Pulse tempo: autocorrelation of the full-band onset envelope, weighted by a tempo prior
       and refined with a 4-tap comb.
    2. Metrical level: a pulse is ambiguous by a factor of two, so the octave is chosen with the
       kick / bass band (<= 140 Hz).  Its periodicity at the bar (4 beats) is the harmonic
       rhythm - chord roots move once per bar - and at the beat it is the kick pulse; a tempo
       prior centred on 130 BPM settles the cases where the low band has no clear preference.
    """
    lag_min = int(math.floor(fps * 60.0 / TEMPO_MAX_BPM))
    lag_max = int(math.ceil(fps * 60.0 / TEMPO_MIN_BPM))
    ac = autocorrelation(env, lag_max + 4)
    best_lag = lag_min
    best = -1.0
    for lag in range(lag_min, min(lag_max, len(ac) - 1) + 1):
        bpm = 60.0 * fps / lag
        d = (bpm - TEMPO_PRIOR_CENTER) / TEMPO_PRIOR_WIDTH
        score = ac[lag] / (1.0 + d * d)
        if score > best:
            best = score
            best_lag = lag
    coarse = 60.0 * fps / best_lag
    best_i = 60
    best_score = -1.0
    for i in range(0, 121):  # coarse ±3 BPM in 0.05 steps
        b = coarse + 0.05 * (i - 60)
        lag = fps * 60.0 / b
        score = _interp(ac, lag) + _interp(ac, lag * 2.0) + _interp(ac, lag * 3.0) + _interp(ac, lag * 4.0)
        if score > best_score:
            best_score = score
            best_i = i
    bpm = coarse + 0.05 * (best_i - 60)

    low_ac = autocorrelation(low_env, 4 * lag_max + 4)
    best_c = bpm
    best_s = -1e9
    for c in (bpm * 0.5, bpm, bpm * 2.0):
        if c < TEMPO_MIN_BPM or c > TEMPO_MAX_BPM:
            continue
        lag = fps * 60.0 / c
        d = (c - OCTAVE_PRIOR_CENTER) / OCTAVE_PRIOR_WIDTH
        score = (_peak_near(low_ac, lag * 4.0) + OCTAVE_KICK_WEIGHT * _peak_near(low_ac, lag)
                 + OCTAVE_PRIOR_WEIGHT / (1.0 + d * d))
        if score > best_s:
            best_s = score
            best_c = c
    bpm = best_c
    clarity = clamp01(_interp(ac, fps * 60.0 / bpm))
    return round_half_up(bpm, 2), clarity


def _grid_score(env: list[float], phi: float, period: float) -> float:
    n = len(env)
    s = 0.0
    k = 0
    while True:
        x = phi + k * period
        if x >= n - 1:
            break
        s += _interp(env, x)
        k += 1
    return s / k if k > 0 else 0.0


def fit_beat_grid(env: list[float], fps: float, bpm: float, window_s: float):
    """Least-squares pulse train over the onset envelope: (refined bpm, first beat in seconds).

    Two passes: +-3 BPM in 0.05 steps, then +-0.05 BPM in 0.01 steps.
    """
    best_b = bpm
    best_score = -1.0
    best_phi = 0.0
    for b in (bpm + 0.05 * (i - 60) for i in range(0, 121)):
        period = fps * 60.0 / b
        for s in range(16):
            phi = period * s / 16.0
            score = _grid_score(env, phi, period)
            if score > best_score:
                best_score = score
                best_b = b
                best_phi = phi
    for b in (best_b + 0.01 * (i - 5) for i in range(0, 11)):
        period = fps * 60.0 / b
        c_score = -1.0
        c_phi = 0.0
        for s in range(16):
            phi = period * s / 16.0
            score = _grid_score(env, phi, period)
            if score > c_score:
                c_score = score
                c_phi = phi
        fine = period / 128.0
        for s in range(-4, 5):
            phi = c_phi + s * fine
            if phi < 0.0:
                phi += period
            if phi >= period:
                phi -= period
            score = _grid_score(env, phi, period)
            if score > c_score:
                c_score = score
                c_phi = phi
        if c_score > best_score:
            best_score = c_score
            best_b = b
            best_phi = c_phi
    bpm_out = round_half_up(best_b, 2)
    first_beat = best_phi / fps + BEAT_WINDOW_BIAS * window_s
    return bpm_out, first_beat


def pick_onsets(env: list[float], fps: float) -> list[int]:
    """Adaptive-threshold peak picking (local mean * 1.5 + 0.02, 60 ms refractory)."""
    n = len(env)
    w = int(fps * 0.4)
    ps = [0.0] * (n + 1)
    for i in range(n):
        ps[i + 1] = ps[i] + env[i]
    min_gap = int(fps * 0.06)
    onsets: list[int] = []
    last = -10 ** 9
    for f in range(1, n - 1):
        lo = f - w if f - w > 0 else 0
        hi = f + w if f + w < n - 1 else n - 1
        local = (ps[hi + 1] - ps[lo]) / (hi - lo + 1)
        v = env[f]
        if v > local * 1.5 + 0.02 and v >= env[f - 1] and v >= env[f + 1] and f - last >= min_gap:
            onsets.append(f)
            last = f
    return onsets


def beats_from_grid(first_beat: float, bpm: float, duration: float) -> list[float]:
    period = 60.0 / bpm
    out = []
    t = first_beat
    while t < duration:
        if t >= 0.0:
            out.append(round_half_up(t, 4))
        t += period
    return out


# --------------------------------------------------------------------------- chroma / key
def _add_bins(chroma: list[float], mags: list[float], k_lo: int, k_hi: int, rate: float, n: int):
    for k in range(k_lo, min(k_hi, len(mags) - 1) + 1):
        fk = k * rate / n
        midi = 69.0 + 12.0 * math.log2(fk / 440.0)
        pc = int(math.floor(midi + 0.5)) % 12
        chroma[pc] += mags[k] * mags[k]


def _chroma_segment(mono: list[float], sr: int, start: int, seg_len: int) -> list[float]:
    n = CHROMA_N
    hop = CHROMA_HOP
    window = hann(n)
    chroma = [0.0] * 12
    frames = 1 + (seg_len - n) // hop if seg_len >= n else 0
    k_lo = int(math.ceil(CHROMA_MIN_HZ * n / sr))
    k_hi = int(math.floor(CHROMA_MAX_HZ * n / sr))
    for f in range(frames):
        base = start + f * hop
        mags = fft_magnitude([mono[base + i] * window[i] for i in range(n)], n)
        _add_bins(chroma, mags, k_lo, k_hi, sr, n)
    s = sum(chroma) + 1e-12
    return [c / s for c in chroma]


def chroma_vector(mono: list[float], sr: int = ANALYSIS_RATE) -> list[float]:
    """Full-band chroma (60–1400 Hz) over the middle of the track (up to CHROMA_SECONDS)."""
    total = len(mono)
    seg_len = min(total, int(CHROMA_SECONDS * sr))
    return _chroma_segment(mono, sr, (total - seg_len) // 2, seg_len)


def ending_chroma_vector(mono: list[float], sr: int = ANALYSIS_RATE) -> list[float]:
    """Chroma of the final seconds - the last chord of a piece is normally its tonic."""
    total = len(mono)
    seg_len = min(total, int(ENDING_SECONDS * sr))
    return _chroma_segment(mono, sr, total - seg_len, seg_len)


def decimate(x: list[float], factor: int = BASS_DECIM) -> list[float]:
    """Boxcar decimation followed by a 2-tap smoother (deterministic, mirrored in JS)."""
    n = len(x) // factor
    y = [0.0] * n
    for i in range(n):
        s = 0.0
        base = i * factor
        for k in range(factor):
            s += x[base + k]
        y[i] = s / factor
    z = [0.0] * n
    for i in range(n):
        z[i] = 0.5 * (y[i] + (y[i + 1] if i + 1 < n else y[i]))
    return z


def bass_chroma_vector(mono: list[float], sr: int = ANALYSIS_RATE) -> list[float]:
    """Chroma of the bass register (55–135 Hz) - chord roots carry the key."""
    total = len(mono)
    seg_len = min(total, int(BASS_SECONDS * sr))
    start = (total - seg_len) // 2
    x = decimate(mono[start:start + seg_len], BASS_DECIM)
    rate = sr / BASS_DECIM
    n = BASS_N
    hop = BASS_HOP
    window = hann(n)
    chroma = [0.0] * 12
    frames = 1 + (len(x) - n) // hop if len(x) >= n else 0
    k_lo = int(math.ceil(BASS_MIN_HZ * n / rate))
    k_hi = int(math.floor(BASS_MAX_HZ * n / rate))
    for f in range(frames):
        base = f * hop
        mags = fft_magnitude([x[base + i] * window[i] for i in range(n)], n)
        _add_bins(chroma, mags, k_lo, k_hi, rate, n)
    s = sum(chroma) + 1e-12
    return [c / s for c in chroma]


def _pearson(a, b) -> float:
    n = len(a)
    ma = sum(a) / n
    mb = sum(b) / n
    num = 0.0
    da = 0.0
    db = 0.0
    for i in range(n):
        x = a[i] - ma
        y = b[i] - mb
        num += x * y
        da += x * x
        db += y * y
    den = math.sqrt(da * db) + 1e-12
    return num / den


def estimate_key(chroma: list[float], bass=None, ending=None):
    """Krumhansl-Schmuckler key/mode on the chroma weighted by bass roots and the final chord.

    Returns (key 0..11, mode 0=minor/1=major, confidence).
    """
    combined = list(chroma)
    if bass:
        combined = [combined[i] + BASS_WEIGHT * bass[i] for i in range(12)]
    if ending:
        combined = [combined[i] + ENDING_WEIGHT * ending[i] for i in range(12)]
    best = (-2.0, 0, 0)
    for mode in (0, 1):
        prof = KS_MINOR if mode == 0 else KS_MAJOR
        for key in range(12):
            r = _pearson(combined, [prof[(i - key) % 12] for i in range(12)])
            if r > best[0]:
                best = (r, key, mode)
    return best[1], best[2], clamp01(best[0])


# --------------------------------------------------------------------------- K-weighted loudness (BS.1770)
def k_coefficients(sr: float):
    """Stage 1 (high shelf) and stage 2 (RLB high-pass) biquads, ITU-R BS.1770."""
    if abs(sr - 48000.0) < 1e-6:
        return ((1.53512485958697, -2.69169618940638, 1.19839281085285), (-1.69065929318241, 0.73248077421585),
                (1.0, -2.0, 1.0), (-1.99004745483398, 0.99007225036621))
    f0 = 1681.974450955533
    g = 3.999843853973347
    q = 0.7071752369554196
    k = math.tan(math.pi * f0 / sr)
    vh = 10.0 ** (g / 20.0)
    vb = vh ** 0.4996667741545416
    a0 = 1.0 + k / q + k * k
    b1 = ((vh + vb * k / q + k * k) / a0, 2.0 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0)
    a1 = (2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0)
    f0 = 38.13547087602444
    q = 0.5003270373238773
    k = math.tan(math.pi * f0 / sr)
    a0 = 1.0 + k / q + k * k
    b2 = (1.0, -2.0, 1.0)
    a2 = (2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0)
    return b1, a1, b2, a2


def biquad(x, b, a):
    b0, b1, b2 = b
    a1, a2 = a
    y = array("d", [0.0]) * len(x)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(len(x)):
        xi = x[i]
        yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2 = x1
        x1 = xi
        y2 = y1
        y1 = yi
        y[i] = yi
    return y


def k_weight(x, sr: float = K_SR):
    b1, a1, b2, a2 = k_coefficients(sr)
    return biquad(biquad(x, b1, a1), b2, a2)


def integrated_lufs(channels, sr: float = K_SR) -> float:
    """Gated integrated loudness (LUFS) of one or more channels sampled at ``sr``."""
    block = int(0.4 * sr)
    step = int(0.1 * sr)
    filtered = [k_weight(array("d", ch), sr) for ch in channels]
    n = min(len(ch) for ch in filtered)
    z: list[float] = []
    start = 0
    while start + block <= n:
        s = 0.0
        for ch in filtered:
            acc = 0.0
            for i in range(start, start + block):
                v = ch[i]
                acc += v * v
            s += acc / block
        z.append(s)
        start += step
    if not z:
        return -70.0
    lk = [-0.691 + 10.0 * math.log10(v + 1e-12) for v in z]
    z1 = [v for v, l in zip(z, lk) if l > -70.0]
    if not z1:
        return -70.0
    rel = -0.691 + 10.0 * math.log10(sum(z1) / len(z1)) - 10.0
    z2 = [v for v, l in zip(z, lk) if l > -70.0 and l > rel]
    if not z2:
        return -70.0
    return -0.691 + 10.0 * math.log10(sum(z2) / len(z2))


def normalization_gain_db(measured_lufs: float, target: float = TARGET_LUFS, max_gain: float = 12.0) -> float:
    g = target - measured_lufs
    if g > max_gain:
        g = max_gain
    if g < -max_gain:
        g = -max_gain
    return g


# --------------------------------------------------------------------------- feature vector
def analyze_features(mono, sr: int = ANALYSIS_RATE) -> dict:
    """Full feature vector from mono PCM at ``sr`` (11025 Hz)."""
    mono = [float(v) for v in mono]
    n_samples = len(mono)
    duration = n_samples / sr
    fps = sr / FLUX_HOP
    window_s = FLUX_N / sr
    flux, avg_power, band_env, low_flux = spectral_flux(mono, FLUX_N, FLUX_HOP)
    env = normalize_envelope(flux)
    low_env = normalize_envelope(low_flux)
    bpm0, clarity = estimate_tempo(env, fps, low_env)
    bpm, first_beat = fit_beat_grid(env, fps, bpm0, window_s)
    onsets = pick_onsets(env, fps)

    total_power = 0.0
    hf_power = 0.0
    low_power = 0.0
    cen_num = 0.0
    half = FLUX_N // 2
    for k in range(1, half):
        p = avg_power[k]
        fk = k * sr / FLUX_N
        total_power += p
        cen_num += p * fk
        if fk >= 4000.0:
            hf_power += p
        if fk <= 130.0:
            low_power += p
    total_power = total_power + 1e-12
    centroid_norm = clamp01((cen_num / total_power) / 1500.0)
    hf_ratio = hf_power / total_power
    low_ratio = low_power / total_power

    sq = 0.0
    for v in mono:
        sq += v * v
    rms = math.sqrt(sq / max(1, n_samples))
    rms_norm = clamp01(rms / 0.25)
    flux_mean = sum(env) / len(env) if env else 0.0
    flux_level = clamp01(flux_mean * 8.0)
    onset_density = len(onsets) / duration if duration > 0 else 0.0
    onset_norm = clamp01(onset_density / 8.0)

    chroma = chroma_vector(mono, sr)
    bass = bass_chroma_vector(mono, sr)
    ending = ending_chroma_vector(mono, sr)
    key, mode, key_conf = estimate_key(chroma, bass, ending)

    # Voice-likeness: the vocal formant band envelope must be syllabically variable (coefficient
    # of variation) and spiky (positive skew: loud syllables over a quieter bed).
    nb = len(band_env)
    band_mean = sum(band_env) / nb if nb else 0.0
    band_var = 0.0
    for v in band_env:
        d = v - band_mean
        band_var += d * d
    band_cv = math.sqrt(band_var / nb) / (band_mean + 1e-12) if nb else 0.0
    band_m3 = 0.0
    for v in band_env:
        d = v - band_mean
        band_m3 += d * d * d
    band_skew = (band_m3 / nb) / (band_var / nb) ** 1.5 if nb and band_var > 0.0 else 0.0
    vs = (clamp01((band_skew - VOCAL_SKEW_LO) / VOCAL_SKEW_SPAN)
          * clamp01((band_cv - VOCAL_CV_LO) / VOCAL_CV_SPAN))

    # Danceability: a steady kick / bass pulse (low-band clarity at the beat, half-note or bar
    # level, gated by how much low end the track actually has), a tempo near the dance range
    # and a healthy onset density.
    low_ac = autocorrelation(low_env, 4 * int(math.ceil(fps * 60.0 / TEMPO_MIN_BPM)) + 4)
    beat_lag = fps * 60.0 / bpm
    low_clarity = max(_peak_near(low_ac, beat_lag), _peak_near(low_ac, beat_lag * 2.0),
                      _peak_near(low_ac, beat_lag * 4.0))
    tempo_fit = clamp01(1.0 - abs(bpm - 118.0) / 60.0)
    density_fit = clamp01(onset_density / 3.0)
    low_share = clamp01(3.0 * low_ratio)

    energy = clamp01(0.40 * rms_norm + 0.30 * onset_norm + 0.30 * clamp01(low_ratio * 1.2))
    danceability = clamp01(0.45 * clamp01(1.15 * low_clarity) * low_share + 0.30 * tempo_fit + 0.25 * density_fit)
    mode_sign = 1.0 if mode == 1 else -1.0
    valence = clamp01(0.5 + 0.25 * mode_sign * key_conf + 0.20 * (centroid_norm - 0.5) + 0.10 * (bpm - 120.0) / 80.0)
    acousticness = clamp01(1.05 - 1.2 * hf_ratio - 0.5 * onset_norm - 0.35 * clamp01(low_ratio * 4.0))

    return {
        "bpm": bpm,
        "tempoConfidence": round_half_up(clarity, 4),
        "firstBeat": round_half_up(first_beat, 4),
        "onsetCount": len(onsets),
        "key": key,
        "mode": mode,
        "keyConfidence": round_half_up(key_conf, 4),
        "chroma": [round_half_up(c, 5) for c in chroma],
        "bassChroma": [round_half_up(c, 5) for c in bass],
        "endingChroma": [round_half_up(c, 5) for c in ending],
        "vocalScore": round_half_up(vs, 4),
        "bandCv": round_half_up(band_cv, 4),
        "bandSkew": round_half_up(band_skew, 4),
        "lowClarity": round_half_up(low_clarity, 4),
        "duration": round_half_up(duration, 4),
        "features": {
            "energy": round_half_up(energy, 4),
            "danceability": round_half_up(danceability, 4),
            "valence": round_half_up(valence, 4),
            "acousticness": round_half_up(acousticness, 4),
            "instrumentalness": round_half_up(1.0 - vs, 4),
        },
    }


def feature_vector(feat: dict, lufs: float) -> dict:
    """The 8-D recommender vector (all 0..1) stored in catalog metadata."""
    f = feat["features"]
    return {
        "energy": f["energy"],
        "danceability": f["danceability"],
        "valence": f["valence"],
        "acousticness": f["acousticness"],
        "instrumentalness": f["instrumentalness"],
        "tempo": round_half_up(clamp01(feat["bpm"] / 200.0), 4),
        "loudness": round_half_up(clamp01((lufs + 30.0) / 30.0), 4),
        "mode": float(feat["mode"]),
    }


# --------------------------------------------------------------------------- EQ reference (parity with JS)
def peaking_biquad(f0: float, gain_db: float, q: float, sr: float = K_SR):
    """RBJ cookbook peaking EQ.  Returns (b0, b1, b2, a1, a2) with a0 normalised to 1."""
    a = 10.0 ** (gain_db / 40.0)
    w0 = 2.0 * math.pi * f0 / sr
    alpha = math.sin(w0) / (2.0 * q)
    a0 = 1.0 + alpha / a
    return ((1.0 + alpha * a) / a0, (-2.0 * math.cos(w0)) / a0, (1.0 - alpha * a) / a0,
            (-2.0 * math.cos(w0)) / a0, (1.0 - alpha / a) / a0)


def biquad_gain_db(b, a, freq: float, sr: float = K_SR) -> float:
    """Magnitude response of a biquad (b = b0..b2, a = a1..a2) at ``freq`` in dB."""
    w = 2.0 * math.pi * freq / sr
    z1 = complex(math.cos(w), -math.sin(w))
    z2 = z1 * z1
    num = b[0] + b[1] * z1 + b[2] * z2
    den = 1.0 + a[0] * z1 + a[1] * z2
    return 20.0 * math.log10(abs(num / den) + 1e-12)


# --------------------------------------------------------------------------- golden vectors (parity with JS)
def golden_pcm():
    """Deterministic 4 s test signal (120 BPM pulses + A-major triad) and its stereo pair."""
    sr = ANALYSIS_RATE
    n = int(4.0 * sr)
    mono: list[float] = []
    for i in range(n):
        t = i / sr
        beat_pos = (t * 2.0) % 1.0
        env = math.exp(-beat_pos * 8.0)
        body = 0.6 * math.sin(2.0 * math.pi * 55.0 * t) * env
        tone = (0.25 * math.sin(2.0 * math.pi * 220.0 * t)
                + 0.10 * math.sin(2.0 * math.pi * 277.18 * t)
                + 0.08 * math.sin(2.0 * math.pi * 329.63 * t))
        mono.append(body + tone)
    return mono


def golden_loudness_pcm():
    """1.2 s stereo 1 kHz sine at 48 kHz whose K-weighted loudness is -20.0 LUFS."""
    n = int(1.2 * K_SR)
    amp = 0.1
    ch = [amp * math.sin(2.0 * math.pi * 1000.0 * i / K_SR) for i in range(n)]
    measured = integrated_lufs([ch, ch], K_SR)
    amp = amp * 10.0 ** ((-20.0 - measured) / 20.0)
    ch = [amp * math.sin(2.0 * math.pi * 1000.0 * i / K_SR) for i in range(n)]
    return amp, ch


def build_golden() -> dict:
    mono = golden_pcm()
    feat = analyze_features(mono, ANALYSIS_RATE)
    amp, ch = golden_loudness_pcm()
    lufs = integrated_lufs([ch, ch], K_SR)
    gain = normalization_gain_db(lufs)
    eq_b = peaking_biquad(1000.0, 6.0, 1.0, K_SR)
    eq_a = (eq_b[3], eq_b[4])
    return {
        "features": {
            "sampleRate": ANALYSIS_RATE,
            "formula": "golden_pcm() — 4 s, 120 BPM pulses + A-major triad (mono)",
            "expected": feat,
            "tolerance": 1e-4,
        },
        "loudness": {
            "sampleRate": K_SR,
            "formula": "golden_loudness_pcm() — 1.2 s stereo 1 kHz sine",
            "amplitude": amp,
            "expected": {"lufs": round(lufs, 6), "gainDb": round(gain, 6), "target": TARGET_LUFS},
            "tolerance": 1e-4,
        },
        "crossfade": {"midpoint": [math.sqrt(0.5), math.sqrt(0.5)], "tolerance": 1e-3},
        "eq": {"freq": 1000.0, "gainDb": 6.0, "q": 1.0, "sampleRate": K_SR,
               "coefficients": [round(v, 12) for v in eq_b],
               "expectedGainDb": round(biquad_gain_db(eq_b, eq_a, 1000.0, K_SR), 6),
               "farBands": [{"freq": f, "gainDb": round(biquad_gain_db(eq_b, eq_a, f, K_SR), 6)} for f in (31.0, 16000.0)],
               "tolerance": 0.3},
    }


# =========================================================================== catalog builder (numpy)
try:  # pragma: no cover - optional build-time dependency
    import numpy as np
    from scipy import signal as _sig
    HAVE_NUMPY = True
except Exception:  # pragma: no cover
    np = None
    _sig = None
    HAVE_NUMPY = False

SR = 44100


def hz(midi: float) -> float:
    return 440.0 * 2.0 ** ((midi - 69.0) / 12.0)


_WT: dict = {}


def _table(kind: str, harmonics: int, size: int = 4096):
    key = (kind, harmonics)
    if key in _WT:
        return _WT[key]
    spec = np.zeros(size // 2 + 1, dtype=complex)
    for k in range(1, harmonics + 1):
        if kind == "saw":
            spec[k] = 1.0 / k
        elif kind == "square":
            spec[k] = (1.0 / k) if k % 2 else 0.0
        elif kind == "tri":
            spec[k] = ((-1.0) ** ((k - 1) // 2)) / (k * k) if k % 2 else 0.0
    t = np.fft.irfft(spec, size)
    t = t / (np.max(np.abs(t)) + 1e-12)
    _WT[key] = t
    return t


def osc(kind: str, freq, n: int, phase0: float = 0.0):
    f = np.broadcast_to(np.asarray(freq, dtype=np.float64), (n,))
    fmax = float(np.max(f))
    harm = int(min(48, max(1, int((SR * 0.42) // max(fmax, 1.0)))))
    tb = _table(kind, harm)
    ph = (phase0 + np.cumsum(f) / SR) % 1.0
    grid = np.arange(len(tb)) / len(tb)
    return np.interp(ph, grid, tb, period=1.0)


def lp(x, fc: float, order: int = 2):
    sos = _sig.butter(order, min(fc, SR * 0.45) / (SR / 2), btype="low", output="sos")
    return _sig.sosfilt(sos, x, axis=0)


def hp(x, fc: float, order: int = 2):
    sos = _sig.butter(order, fc / (SR / 2), btype="high", output="sos")
    return _sig.sosfilt(sos, x, axis=0)


def bp(x, f1: float, f2: float, order: int = 2):
    sos = _sig.butter(order, [f1 / (SR / 2), min(f2, SR * 0.45) / (SR / 2)], btype="band", output="sos")
    return _sig.sosfilt(sos, x, axis=0)


def sweep_lp(x, f0: float, f1: float, order: int = 2, block: int = 512):
    """Low-pass with a cutoff gliding f0 → f1 (block-wise, state carried)."""
    n = len(x)
    out = np.zeros_like(x)
    zi = np.zeros((order // 2, 2) if x.ndim == 1 else (order // 2, 2, x.shape[1]))
    for i in range(0, n, block):
        frac = i / max(1, n - 1)
        fc = f0 * (f1 / f0) ** frac
        sos = _sig.butter(order, min(fc, SR * 0.45) / (SR / 2), btype="low", output="sos")
        if x.ndim == 1:
            out[i:i + block], zi = _sig.sosfilt(sos, x[i:i + block], zi=zi)
        else:
            for c in range(x.shape[1]):
                out[i:i + block, c], zi[:, :, c] = _sig.sosfilt(sos, x[i:i + block, c], zi=zi[:, :, c])
    return out


def adsr(n: int, a: float, d: float, s: float, r: float):
    e = np.full(n, s, dtype=np.float64)
    an = max(1, min(n, int(a * SR)))
    dn = max(1, min(n - an, int(d * SR)))
    rn = max(1, min(n, int(r * SR)))
    e[:an] = np.linspace(0.0, 1.0, an, endpoint=False)
    e[an:an + dn] = 1.0 + (s - 1.0) * (1.0 - np.exp(-np.linspace(0.0, 4.0, dn))) / (1.0 - math.exp(-4.0))
    e[n - rn:] *= np.linspace(1.0, 0.0, rn)
    return e


def place(bus, x, t0: float, gain: float = 1.0, pan: float = 0.0):
    i0 = int(round(t0 * SR))
    if i0 >= len(bus):
        return
    if i0 < 0:
        x = x[-i0:]
        i0 = 0
    m = min(len(x), len(bus) - i0)
    if m <= 0:
        return
    if x.ndim == 1:
        ang = (pan + 1.0) * math.pi / 4.0
        bus[i0:i0 + m, 0] += x[:m] * gain * math.cos(ang) * 1.41421356
        bus[i0:i0 + m, 1] += x[:m] * gain * math.sin(ang) * 1.41421356
    else:
        bus[i0:i0 + m] += x[:m] * gain


def reverb(x, rng, decay: float = 2.2, wet: float = 0.3, predelay: float = 0.02, damp: float = 5000.0):
    n = int(decay * 1.25 * SR)
    t = np.arange(n) / SR
    ir = rng.standard_normal((n, 2)) * np.exp(-6.9 * t / decay)[:, None]
    ir = lp(ir, damp)
    ir = np.vstack([np.zeros((int(predelay * SR), 2)), ir])
    ir /= np.sqrt(np.sum(ir ** 2, axis=0, keepdims=True)) + 1e-12
    out = np.stack([_sig.fftconvolve(x[:, c], ir[:, c])[:len(x)] for c in (0, 1)], axis=1)
    return out * wet


def feedback_delay(x, time_s: float, fb: float = 0.4, wet: float = 0.35, taps: int = 6):
    d = int(time_s * SR)
    out = np.zeros_like(x)
    for k in range(1, taps + 1):
        g = wet * fb ** (k - 1)
        if k * d >= len(x):
            break
        out[k * d:] += x[:len(x) - k * d] * g
    return out


# ---- drums ------------------------------------------------------------------------
def kick(rng, f0: float = 150.0, f1: float = 46.0, tau_p: float = 0.035, tau_a: float = 0.22, click: float = 0.4,
         dur: float = 0.55):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = f1 + (f0 - f1) * np.exp(-t / tau_p)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / tau_a)
    cl = hp(rng.standard_normal(n), 3000.0) * np.exp(-t / 0.004) * click
    return np.tanh((body + cl) * 1.5) / math.tanh(1.5)


def snare(rng, tone: float = 190.0, dur: float = 0.36, decay: float = 0.09):
    n = int(dur * SR)
    t = np.arange(n) / SR
    nz = bp(rng.standard_normal(n), 1200.0, 9000.0) * np.exp(-t / decay)
    tn = np.sin(2 * np.pi * tone * t) * np.exp(-t / 0.05) * 0.6 + np.sin(2 * np.pi * tone * 1.5 * t) * np.exp(-t / 0.03) * 0.3
    return nz * 0.9 + tn


def clap(rng, dur: float = 0.3):
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.zeros(n)
    for off in (0.0, 0.011, 0.023):
        i = int(off * SR)
        env[i:] = np.maximum(env[i:], np.exp(-(t[:n - i]) / 0.012))
    i = int(0.034 * SR)
    env[i:] = np.maximum(env[i:], np.exp(-(t[:n - i]) / 0.11))
    return bp(rng.standard_normal(n), 900.0, 3800.0) * env * 1.4


def hat(rng, decay: float = 0.025, fc: float = 7000.0, dur: float = 0.3):
    n = int(dur * SR)
    t = np.arange(n) / SR
    return hp(rng.standard_normal(n), fc) * np.exp(-t / decay)


def rim(rng):
    n = int(0.09 * SR)
    t = np.arange(n) / SR
    return np.sin(2 * np.pi * 1750.0 * t) * np.exp(-t / 0.012) + hp(rng.standard_normal(n), 4000.0) * np.exp(-t / 0.004) * 0.5


def shaker(rng, dur: float = 0.09):
    n = int(dur * SR)
    t = np.arange(n) / SR
    return bp(rng.standard_normal(n), 5000.0, 11000.0) * np.sin(np.pi * t / dur) ** 2


# ---- tonal ------------------------------------------------------------------------
def bass_note(midi: float, dur: float, kind: str = "saw", cutoff: float = 420.0, bright: float = 0.6, sub: float = 0.5,
              decay: float = 0.25):
    n = int(dur * SR)
    f = hz(midi)
    x = osc(kind, f, n)
    e = np.exp(-np.arange(n) / SR / decay)
    xa = lp(x, cutoff)
    xb = lp(x, min(cutoff * (1.0 + bright * 5.0), 9000.0))
    y = xa * (1.0 - e * bright) + xb * (e * bright)
    s = np.sin(2 * np.pi * f * np.arange(n) / SR) * sub
    return (y + s) * adsr(n, 0.004, 0.06, 0.75, 0.03)


def pad_chord(midis, dur: float, rng, cutoff: float = 1800.0, attack: float = 0.8, release: float = 1.2,
              detune: float = 0.12, voices: int = 3, kind: str = "saw"):
    n = int(dur * SR)
    out = np.zeros((n, 2))
    for m in midis:
        for v in range(voices):
            d = (v - (voices - 1) / 2.0) * detune
            x = osc(kind, hz(m + d), n, phase0=rng.random())
            pan = 0.0 if voices == 1 else (v / (voices - 1)) * 1.4 - 0.7
            place(out, x, 0.0, 1.0 / voices, pan)
    out = lp(out, cutoff)
    return out * adsr(n, attack, 0.3, 0.85, release)[:, None]


def pluck(midi: float, dur: float, kind: str = "saw", cutoff: float = 2600.0, decay: float = 0.18):
    n = int(dur * SR)
    x = osc(kind, hz(midi), n)
    return lp(x, cutoff) * np.exp(-np.arange(n) / SR / decay) * adsr(n, 0.002, 0.02, 1.0, 0.02)


def keys(midi: float, dur: float, bright: float = 1.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(midi)
    mod = np.sin(2 * np.pi * f * t) * (1.2 * bright) * np.exp(-t / 0.35)
    car = np.sin(2 * np.pi * f * t + mod)
    tine = np.sin(2 * np.pi * f * 14.0 * t) * np.exp(-t / 0.03) * 0.15 * bright
    return (car + tine) * np.exp(-t / 1.1) * adsr(n, 0.003, 0.05, 1.0, 0.05)


def piano(midi: float, dur: float, rng, damp: float = 0.996):
    n = int(dur * SR)
    period = max(2, int(round(SR / hz(midi))))
    x = np.zeros(n)
    x[:period] = lp(rng.uniform(-1.0, 1.0, period), 5000.0)
    a = np.zeros(period + 2)
    a[0] = 1.0
    a[period] = -0.5 * damp
    a[period + 1] = -0.5 * damp
    y = _sig.lfilter([1.0], a, x)
    return y * adsr(n, 0.001, 0.05, 1.0, 0.08)


def bell(midi: float, dur: float, ratio: float = 3.5, index: float = 2.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(midi)
    mod = np.sin(2 * np.pi * f * ratio * t) * index * np.exp(-t / 0.25)
    return np.sin(2 * np.pi * f * t + mod) * np.exp(-t / 0.7) * adsr(n, 0.002, 0.05, 1.0, 0.05)


def lead_note(midi: float, dur: float, kind: str = "tri", vib: float = 0.25, glide: float = 0.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(midi) * (1.0 + 0.006 * np.sin(2 * np.pi * 5.4 * t) * np.minimum(1.0, t / 0.3) * vib / 0.25)
    if glide > 0.0:
        f = f * (1.0 - 0.12 * np.exp(-t / glide))
    x = osc(kind, f, n)
    return x * adsr(n, 0.02, 0.1, 0.8, 0.12)


# ---- formant voice ----------------------------------------------------------------
VOWELS = {
    "a": ((800.0, 1150.0, 2900.0), (1.0, 0.6, 0.3)),
    "e": ((400.0, 1600.0, 2700.0), (1.0, 0.55, 0.3)),
    "i": ((350.0, 1700.0, 2700.0), (1.0, 0.5, 0.3)),
    "o": ((450.0, 800.0, 2830.0), (1.0, 0.6, 0.25)),
    "u": ((325.0, 700.0, 2530.0), (1.0, 0.55, 0.2)),
}
VOWEL_MAP = {"a": "a", "e": "e", "i": "i", "o": "o", "u": "u", "y": "i"}


def _formants(src, vowel: str):
    (f1, f2, f3), (g1, g2, g3) = VOWELS[vowel]
    out = np.zeros_like(src)
    for fc, g, q in ((f1, g1, 6.0), (f2, g2, 9.0), (f3, g3, 10.0)):
        b, a = _sig.iirpeak(fc / (SR / 2.0), q)
        out += _sig.lfilter(b, a, src) * g
    return out


def vocal_syllable(midi: float, dur: float, vowels, rng, onset: str = "soft", coda: str = "", breath: float = 0.04):
    """One sung syllable: glottal saw → parallel formant resonators (time-varying vowel)."""
    n = int((dur + 0.12) * SR)
    t = np.arange(n) / SR
    f = hz(midi) * (1.0 + 0.006 * np.sin(2 * np.pi * 5.3 * t + rng.random() * 6.28) * np.minimum(1.0, t / 0.25))
    src = lp(osc("saw", f, n), 3600.0)
    src = src + hp(rng.standard_normal(n), 2500.0) * breath
    v0 = vowels[0]
    v1 = vowels[1] if len(vowels) > 1 else v0
    y = _formants(src, v0)
    if v1 != v0:
        w = np.clip(t / max(dur, 1e-3), 0.0, 1.0)
        y = y * (1.0 - w) + _formants(src, v1) * w
    env = adsr(n, 0.06, 0.08, 0.85, 0.14)
    y = y * env
    pre = int(0.05 * SR)
    if onset == "noise":
        m = int(0.05 * SR)
        y[:m] += hp(rng.standard_normal(m), 4500.0) * np.linspace(1.0, 0.0, m) * 0.25
    elif onset == "nasal":
        m = int(0.07 * SR)
        y[:m] += lp(src[:m], 400.0) * np.linspace(0.0, 1.0, m) * 0.5 * env[:m]
    if coda == "nasal":
        m = int(0.09 * SR)
        y[n - m:] += lp(src[n - m:], 400.0) * np.linspace(1.0, 0.0, m) * 0.4
    elif coda == "noise":
        m = int(0.08 * SR)
        y[n - m:] += hp(rng.standard_normal(m), 5000.0) * np.linspace(1.0, 0.0, m) * 0.15
    return y


def syllable_vowels(text: str):
    s = text.lower()
    groups = re.findall(r"[aeiouy]+", s)
    if not groups:
        return ["a"], "soft", ""
    first = groups[0]
    last = groups[-1]
    v0 = VOWEL_MAP.get(first[0], "a")
    v1 = VOWEL_MAP.get(last[-1], v0)
    onset = "soft"
    m = re.match(r"^[^aeiouy]*", s)
    head = m.group(0) if m else ""
    if head and head[0] in "sctkfh":
        onset = "noise"
    elif head and head[0] in "mn":
        onset = "nasal"
    coda = ""
    m2 = re.search(r"[^aeiouy]+$", s)
    tail = m2.group(0) if m2 else ""
    if tail and tail[-1] in "mn":
        coda = "nasal"
    elif tail and tail[-1] in "sxz":
        coda = "noise"
    return [v0, v1], onset, coda


# ---- harmony ----------------------------------------------------------------------
MAJOR = (0, 2, 4, 5, 7, 9, 11)
MINOR = (0, 2, 3, 5, 7, 8, 10)


def scale_of(mode: int):
    return MAJOR if mode == 1 else MINOR


def chord_pcs(key: int, mode: int, degree: int, seventh: bool = False):
    sc = scale_of(mode)
    pcs = []
    steps = (0, 2, 4, 6) if seventh else (0, 2, 4)
    for st in steps:
        d = degree + st
        pc = sc[d % 7] + 12 * (d // 7)
        if mode == 0 and degree % 7 == 4 and st == 4:
            pc += 1  # harmonic-minor dominant
        pcs.append((key + pc) % 12)
    return pcs


def voice(pcs, lo: int, count: int = 3):
    """Place pitch classes into [lo, lo+12) ascending."""
    out = []
    for pc in pcs[:count]:
        m = lo + ((pc - lo) % 12)
        out.append(m)
    return sorted(out)


def bass_note_midi(key: int, degree: int, mode: int, lo: int = 36):
    pc = chord_pcs(key, mode, degree)[0]
    return lo + ((pc - lo) % 12)


def melody_line(rng, key: int, mode: int, degree: int, lo: int, hi: int, count: int, start: int = 0):
    sc = scale_of(mode)
    tones = [m for m in range(lo, hi + 1) if (m - key) % 12 in sc]
    chord = set(chord_pcs(key, mode, degree))
    idx = min(range(len(tones)), key=lambda i: abs(tones[i] - (lo + hi) // 2))
    out = []
    for i in range(count):
        step = int(rng.integers(-2, 3))
        idx = max(0, min(len(tones) - 1, idx + step))
        m = tones[idx]
        if i == 0 or i == count - 1:
            cand = [j for j, t in enumerate(tones) if (t - key) % 12 in chord]
            if cand:
                idx = min(cand, key=lambda j: abs(j - idx))
                m = tones[idx]
        out.append(m)
    return out


# ---- arrangement ------------------------------------------------------------------
DRUM_PATTERNS = {
    "downtempo": {"kick": "x.......x.x.....", "snare": "....x.......x...", "hat": "x.x.x.x.x.x.x.x.", "open": "................"},
    "lofi": {"kick": "x.....x...x.....", "snare": "....x.......x...", "hat": "x.x.x.x.x.x.x.x.", "open": "................"},
    "synthwave": {"kick": "x...x...x...x...", "snare": "....x.......x...", "hat": "..x...x...x...x.", "open": "......x.......x."},
    "house": {"kick": "x...x...x...x...", "snare": "....x.......x...", "hat": "..x...x...x...x.", "open": "......x.......x."},
    "techno": {"kick": "x...x...x...x...", "snare": "................", "hat": "..x...x...x...x.", "open": "................"},
    "dnb": {"kick": "x.........x.x...", "snare": "....x.......x...", "hat": "x.x.x.x.x.x.x.x.", "open": "................"},
    "electronica": {"kick": "x.....x.....x.x.", "snare": "....x.......x...", "hat": "x.xx..x.x.xx..x.", "open": "................"},
    "dreampop": {"kick": "x.......x.x.....", "snare": "....x.......x...", "hat": "x.x.x.x.x.x.x.x.", "open": "................"},
}


def _steps(pattern: str):
    return [i for i, c in enumerate(pattern) if c == "x"]


STEM_NAMES = ("drums", "bass", "pad", "arp", "lead", "vocal", "fx")
# Active-RMS targets in dBFS per stem (None = stem not used by the style).
STEM_LEVELS = {
    "ambient":      (None, -24.0, -17.0, -21.0, -23.0, -17.0, None),
    "choir":        (None, -24.0, -19.0, -22.0, -23.0, -16.0, None),
    "downtempo":    (-17.0, -20.0, -19.0, -20.0, -21.0, -17.0, None),
    "lofi":         (-17.0, -19.0, -22.0, -18.0, -22.0, -17.0, -30.0),
    "synthwave":    (-14.0, -18.0, -19.0, -21.0, -20.0, -17.0, -36.0),
    "house":        (-14.0, -17.0, -20.0, -20.0, -21.0, -17.0, -36.0),
    "techno":       (-13.0, -17.0, -21.0, -20.0, -22.0, -17.0, -36.0),
    "dnb":          (-14.0, -17.0, -19.0, -21.0, -21.0, -17.0, -36.0),
    "neoclassical": (None, -26.0, -20.0, -18.0, -22.0, -17.0, None),
    "electronica":  (-15.0, -19.0, -19.0, -19.0, -20.0, -17.0, None),
    "dreampop":     (-17.0, -19.0, -19.0, -20.0, -21.0, -17.0, None),
}


def active_rms(x) -> float:
    """RMS over the frames that actually carry signal (ignores silent intros / breaks)."""
    m = x if x.ndim == 1 else np.sqrt(np.mean(x * x, axis=1))
    hop = 2048
    frames = len(m) // hop
    if frames == 0:
        return 0.0
    e = np.array([float(np.mean(m[i * hop:(i + 1) * hop] ** 2)) for i in range(frames)])
    act = e[e > e.max() * 0.01]
    return float(np.sqrt(np.mean(act))) if len(act) else 0.0


def render_track(spec: dict, return_stems: bool = False):
    """Synthesise one track.  Returns (stereo float array, lyric events[, stems])."""
    rng = np.random.default_rng(spec["seed"])
    bpm = float(spec["bpm"])
    beat = 60.0 / bpm
    bar = 4.0 * beat
    step = beat / 4.0
    bars = int(spec["bars"])
    key = int(spec["key"])
    mode = int(spec["mode"])
    style = spec["style"]
    prog = spec["prog"]
    swing = float(spec.get("swing", 0.0))
    n = int(round((bars * bar + 2.0) * SR))
    stem = {k: np.zeros((n, 2)) for k in STEM_NAMES}
    send_rev = {k: np.zeros((n, 2)) for k in STEM_NAMES}
    send_dly = {k: np.zeros((n, 2)) for k in STEM_NAMES}
    kick_times: list[float] = []

    def T(bar_i: float, step_i: float = 0.0) -> float:
        t = bar_i * bar + step_i * step
        if swing > 0.0 and int(step_i) % 2 == 1:
            t += swing * step
        return t

    def chord_at(bar_i: int):
        if bar_i >= bars - 1:
            return 0                      # the piece resolves to the tonic in its last bar
        return prog[(bar_i // spec.get("chord_bars", 1)) % len(prog)]

    def phrase(bar_i: int) -> int:
        return (bar_i // 4) % 4

    drums, bass, pad, arp, lead, voc, fx = (stem[k] for k in STEM_NAMES)

    # ---------------- drums
    if style in DRUM_PATTERNS:
        pat = DRUM_PATTERNS[style]
        k_s, s_s, h_s, o_s = (_steps(pat[k]) for k in ("kick", "snare", "hat", "open"))
        drums_on = {"lofi": 0, "dnb": 0, "electronica": 2}.get(style, 4)
        k_smp = kick(rng, f1=44.0 if style in ("techno", "house", "dnb") else 48.0,
                     tau_a=0.30 if style == "techno" else 0.22)
        s_smp = clap(rng) if style in ("house", "techno") else snare(rng, decay=0.07 if style == "lofi" else 0.09)
        h_smp = hat(rng, decay=0.018 if style in ("house", "techno", "dnb") else 0.028)
        o_smp = hat(rng, decay=0.16)
        sh = shaker(rng)
        for b in range(bars):
            if b < drums_on:
                continue
            break_bar = (style in ("house", "techno") and b % 16 in (12, 13))
            fill = (b % 4 == 3 and b != bars - 1)
            for s in k_s:
                if break_bar:
                    continue
                place(drums, k_smp, T(b, s), 0.9 if style != "lofi" else 0.7)
                kick_times.append(T(b, s))
            if s_s and not (break_bar and style == "techno"):
                for s in s_s:
                    if style == "techno" and phrase(b) < 2:
                        continue
                    place(drums, s_smp, T(b, s), 0.5 if style in ("lofi", "downtempo") else 0.62)
                    place(send_rev["drums"], s_smp, T(b, s), 0.10)
            for s in h_s:
                g = 0.20 if style in ("lofi", "downtempo", "dreampop") else 0.26
                if style == "electronica" and rng.random() < 0.25:
                    continue
                place(drums, h_smp, T(b, s), g * (0.7 + 0.5 * rng.random()), 0.25)
            for s in o_s:
                place(drums, o_smp, T(b, s), 0.18, -0.2)
            if style in ("house", "techno") and phrase(b) >= 1:
                for s in range(16):
                    place(drums, sh, T(b, s), 0.10, 0.4)
            if fill:
                for j, s in enumerate((13, 14, 15)):
                    place(drums, s_smp, T(b, s), 0.25 + 0.08 * j, -0.3 + 0.3 * j)

    # ---------------- bass (chord roots — the bass-weighted chroma keys off these)
    bass_on = {"ambient": 4, "choir": 4, "electronica": 4}.get(style, 2 if style in ("neoclassical", "downtempo") else 0)
    for b in range(bass_on, bars):
        deg = chord_at(b)
        root = bass_note_midi(key, deg, mode)
        if style == "synthwave":
            for s in range(0, 16, 2):
                m = root + (12 if s % 8 == 6 else 0)
                place(bass, bass_note(m, step * 1.7, "saw", 520.0, 0.7), T(b, s), 0.55)
        elif style == "house":
            for s in (2, 6, 10, 14):
                place(bass, bass_note(root, step * 1.8, "square", 380.0, 0.5), T(b, s), 0.55)
        elif style == "techno":
            for s in range(1, 16, 2):
                place(bass, bass_note(root, step * 0.95, "saw", 190.0, 0.35, 0.8), T(b, s), 0.6)
        elif style == "dnb":
            m = root + (12 if b % 4 == 3 else 0)
            x = (bass_note(m, bar * 0.96, "saw", 700.0, 0.5, 0.7, 0.8)
                 + bass_note(m + 0.22, bar * 0.96, "saw", 700.0, 0.5, 0.0, 0.8))
            place(bass, x, T(b), 0.33)
        elif style == "lofi":
            for s, d in ((0, 5), (10, 3)):
                place(bass, bass_note(root, step * d * 0.95, "tri", 300.0, 0.3, 0.8), T(b, s), 0.6)
        else:
            place(bass, bass_note(root, bar * 0.97, "tri", 260.0, 0.25, 0.9, 0.9), T(b), 0.5)

    # ---------------- pads
    pad_cut = {"ambient": 1500.0, "choir": 1300.0, "downtempo": 1700.0, "synthwave": 2400.0, "house": 1500.0,
               "techno": 900.0, "dnb": 2000.0, "neoclassical": 2600.0, "electronica": 1900.0, "dreampop": 2600.0,
               "lofi": 1200.0}.get(style, 1600.0)
    cb = spec.get("chord_bars", 1)
    for b in range(0, bars, cb):
        deg = chord_at(b)
        pcs = chord_pcs(key, mode, deg, seventh=style in ("lofi", "downtempo", "house", "dreampop"))
        midis = voice(pcs, 55 if style != "techno" else 48, 4 if len(pcs) > 3 else 3)
        x = pad_chord(midis, bar * cb + 0.4, rng, cutoff=pad_cut, attack=0.5 if style != "ambient" else 1.2,
                      release=0.9, detune=0.14 if style != "neoclassical" else 0.05,
                      voices=3 if style != "neoclassical" else 2, kind="saw" if style != "neoclassical" else "tri")
        if style in ("house", "techno"):
            gate = 0.35 + 0.65 * (np.sin(2 * np.pi * (np.arange(len(x)) / SR) / (beat / 2.0)) > 0.2)
            x = x * gate[:, None]
        place(pad, x, T(b), 1.0)
    send_rev["pad"] += pad * (0.5 if style in ("ambient", "choir", "neoclassical", "dreampop") else 0.25)

    # ---------------- arps / keys
    arp_on = {"ambient": 2, "choir": 4, "neoclassical": 0, "downtempo": 4, "electronica": 2, "dreampop": 0}.get(style, 8)
    for b in range(bars):
        if b < arp_on:
            continue
        deg = chord_at(b)
        pcs = chord_pcs(key, mode, deg, seventh=style in ("lofi", "downtempo"))
        if style == "neoclassical":
            tones = voice(pcs, 60, 3) + [voice(pcs, 72, 3)[0]]
            for j, i in enumerate([0, 1, 2, 3, 2, 1, 2, 1]):
                place(arp, piano(tones[i], beat * 0.9, rng), T(b, j * 2), 0.42, -0.15 + 0.3 * (j % 2))
                place(send_rev["arp"], piano(tones[i], beat * 0.5, rng), T(b, j * 2), 0.16)
        elif style == "lofi":
            midis = voice(pcs, 57, 4 if len(pcs) > 3 else 3)
            for j, s in enumerate((0, 6, 10)):
                for m in midis:
                    place(arp, keys(m, beat * 1.4, 0.6), T(b, s + 0.35 * j), 0.16, -0.3 + 0.2 * j)
        elif style in ("ambient", "choir", "downtempo", "electronica"):
            tones = voice(pcs, 64, 3) + voice(pcs, 76, 3)
            order = [0, 2, 4, 1, 3, 5, 4, 2] if style != "electronica" else [0, 3, 1, 4, 2, 5, 3, 1]
            stepd = 2 if style != "electronica" else 1
            for j, i in enumerate(order):
                if style == "electronica" and rng.random() < 0.2:
                    continue
                if style == "downtempo" and j % 2:
                    continue
                if style in ("ambient", "choir"):
                    x = bell(tones[i], beat * 2.0, 3.5 if style == "ambient" else 2.0, 1.6)
                    place(arp, x, T(b, j * stepd), 0.20, 0.5 * math.sin(j * 1.3))
                    place(send_rev["arp"], x, T(b, j * stepd), 0.2)
                else:
                    x = pluck(tones[i], beat * 0.9, "square", 3000.0, 0.16)
                    place(arp, x, T(b, j * stepd), 0.2, 0.4 * math.sin(j * 1.7))
                    place(send_dly["arp"], x, T(b, j * stepd), 0.18, 0.0)
        elif style in ("synthwave", "dnb", "techno", "house"):
            tones = voice(pcs, 60, 3) + voice(pcs, 72, 3)
            for j in range(16):
                if style == "house" and j not in (0, 3, 6, 10, 13):
                    continue
                i = (j * 2 + (j // 4)) % 6
                x = pluck(tones[i], step * 1.6, "saw", 2200.0 if style != "techno" else 1200.0, 0.12)
                place(arp, x, T(b, j), 0.16 if style != "house" else 0.24, 0.5 * math.sin(j * 0.9))
                place(send_dly["arp"], x, T(b, j), 0.10, 0.0)
    send_rev["arp"] += arp * 0.2

    # ---------------- lead
    if style in ("synthwave", "electronica", "dreampop", "downtempo", "lofi") or spec.get("lead"):
        start = max(8, bars // 3)
        for b in range(start, bars - 2, 2):
            deg = chord_at(b)
            notes = melody_line(rng, key, mode, deg, 67, 84, 6)
            slots = (0, 3, 6, 8, 11, 14)
            for j, m in enumerate(notes):
                dur = (slots[j + 1] - slots[j]) * step * 0.95 if j + 1 < len(slots) else step * 4
                if style == "electronica":
                    x = bell(m, dur + 0.3, 2.0, 1.2)
                elif style == "lofi":
                    x = keys(m, dur + 0.2, 0.8)
                elif style == "downtempo":
                    x = lead_note(m, dur, "tri", 0.2)
                else:
                    x = lead_note(m, dur, "saw" if style == "synthwave" else "tri", 0.25, 0.04)
                x = lp(x, 4200.0)
                place(lead, x, T(b, slots[j]), 0.2, 0.1)
                place(send_rev["lead"], x, T(b, slots[j]), 0.14)
                place(send_dly["lead"], x, T(b, slots[j]), 0.12)

    # ---------------- vocals (formant synth, dead centre)
    lyric_events = []
    if spec.get("vocal"):
        v = spec["vocal"]
        lo, hi = {"soprano": (60, 76), "alto": (55, 71), "tenor": (50, 66)}[v.get("voice", "soprano")]
        b = v.get("start_bar", 2)
        for line in v["lines"]:
            if b + 2 > bars - 1:
                break
            words = line.split()
            syl = []
            for wi, w in enumerate(words):
                for p in (p for p in w.split("-") if p):
                    syl.append((wi, p))
            count = len(syl)
            slots = [int(round(i * 13.0 / max(1, count - 1))) for i in range(count)]
            for i in range(1, count):
                if slots[i] <= slots[i - 1]:
                    slots[i] = slots[i - 1] + 1
            deg = chord_at(b)
            pitches = melody_line(rng, key, mode, deg, lo, hi, count)
            word_times: dict[int, float] = {}
            for i, (wi, text) in enumerate(syl):
                s = slots[i]
                nxt = slots[i + 1] if i + 1 < count else 16
                dur = max(step * 0.8, (nxt - s) * step * 0.84)
                if i == count - 1:
                    dur = max(dur, step * 3.0)
                vowels, onset, coda = syllable_vowels(text)
                x = vocal_syllable(pitches[i], dur, vowels, rng, onset, coda)
                place(voc, x, T(b, s), 1.0)
                if wi not in word_times:
                    word_times[wi] = T(b, s)
            line_words = [{"t": round(word_times[wi], 3), "w": words[wi].replace("-", "")} for wi in range(len(words))]
            lyric_events.append({"t": round(T(b, 0), 3), "text": " ".join(w.replace("-", "") for w in words),
                                 "words": line_words})
            b += 2 + (2 if v.get("gap_every", 0) and ((b // 2) % v["gap_every"] == v["gap_every"] - 1) else 0)
        send_rev["vocal"] += voc * 0.30

    # ---------------- texture
    if style == "lofi":
        crackle = hp(rng.standard_normal(n), 1500.0) * (rng.random(n) > 0.9993) * 3.0
        hiss = lp(rng.standard_normal(n), 6000.0) * 0.012
        fx += np.stack([crackle + hiss, np.roll(crackle, 37) + hiss], axis=1)
    if style in ("synthwave", "house", "techno", "dnb"):
        riser = hp(rng.standard_normal(n), 2000.0) * np.clip((np.arange(n) / SR - (bars - 2) * bar) / (2 * bar), 0, 1) ** 2
        fx += np.stack([riser, riser], axis=1)

    # ---------------- balance stems to their target levels (sends scale with the stem)
    levels = list(STEM_LEVELS[style])
    if spec.get("vocal"):  # the voice leads: pull the accompaniment down under it
        levels[STEM_NAMES.index("pad")] -= 3.0
        levels[STEM_NAMES.index("arp")] -= 3.0
        levels[STEM_NAMES.index("lead")] -= 5.0
        levels[STEM_NAMES.index("vocal")] = -15.0
    for name, target in zip(STEM_NAMES, levels):
        if target is None:
            continue
        r = active_rms(stem[name])
        if r <= 1e-9:
            continue
        g = 10.0 ** ((target - 20.0 * math.log10(r)) / 20.0)
        stem[name] *= g
        send_rev[name] *= g
        send_dly[name] *= g

    # ---------------- sidechain
    if kick_times and style in ("house", "techno", "synthwave", "dnb", "downtempo", "electronica", "dreampop"):
        duck = np.ones(n)
        depth = 0.65 if style in ("house", "techno") else 0.4
        rel = 0.16 if style != "techno" else 0.12
        for tk in kick_times:
            i0 = int(tk * SR)
            m = min(int(0.45 * SR), n - i0)
            if m <= 0:
                continue
            duck[i0:i0 + m] = np.minimum(duck[i0:i0 + m], 1.0 - depth * np.exp(-np.arange(m) / SR / rel))
        for k in ("bass", "pad", "arp", "lead", "vocal"):
            stem[k] *= duck[:, None]

    # ---------------- mix
    dly = sum(send_dly.values())
    dly_out = feedback_delay(dly, beat * 0.75, 0.42, 0.5, 5)
    bus = sum(stem.values())
    rev_in = sum(send_rev.values()) + dly_out * 0.3
    if style == "synthwave":
        rev_in = rev_in + bus * 0.06
    wet = reverb(rev_in, rng, decay={"ambient": 3.2, "choir": 3.4, "neoclassical": 2.6, "dreampop": 2.6,
                                     "techno": 1.4, "dnb": 1.6, "house": 1.5}.get(style, 2.0),
                 wet=0.5, damp=4500.0 if style != "lofi" else 2500.0)
    mix = hp(bus + dly_out + wet, 28.0)
    fade = int(0.6 * SR)
    mix[:fade] *= np.linspace(0.0, 1.0, fade)[:, None]
    end = int(bars * bar * SR)
    mix = mix[:end + int(0.4 * SR)]
    mix[end:] *= np.linspace(1.0, 0.0, len(mix) - end)[:, None]
    out = master(mix, spec)
    if return_stems:
        return out, lyric_events, {k: v[:len(out)] for k, v in stem.items()}
    return out, lyric_events


def fast_lufs(x) -> float:
    """Builder-side loudness (numpy K-weighting; the stdlib reference gates identically)."""
    y = _sig.resample_poly(x, 160, 147, axis=0)
    b1, a1, b2, a2 = k_coefficients(K_SR)
    y = _sig.lfilter(b2, [1.0, a2[0], a2[1]], _sig.lfilter(b1, [1.0, a1[0], a1[1]], y, axis=0), axis=0)
    block = int(0.4 * K_SR)
    step = int(0.1 * K_SR)
    p = np.sum(y * y, axis=1)
    cs = np.concatenate([[0.0], np.cumsum(p)])
    starts = np.arange(0, len(p) - block + 1, step)
    z = (cs[starts + block] - cs[starts]) / block
    lk = -0.691 + 10.0 * np.log10(z + 1e-12)
    z1 = z[lk > -70.0]
    if len(z1) == 0:
        return -70.0
    rel = -0.691 + 10.0 * math.log10(float(np.mean(z1))) - 10.0
    z2 = z[(lk > -70.0) & (lk > rel)]
    if len(z2) == 0:
        return -70.0
    return -0.691 + 10.0 * math.log10(float(np.mean(z2)))


def master(x, spec: dict):
    peak = float(np.max(np.abs(x))) + 1e-9
    x = x / peak * 0.9
    x = np.tanh(x * 1.2) / math.tanh(1.2)
    thr, ceil = 0.60, 0.84          # soft knee from -4.4 dBFS, ceiling -1.5 dBFS
    for _ in range(8):
        l = fast_lufs(x)
        if abs(TARGET_LUFS - l) < 0.02:
            break
        x = x * 10.0 ** ((TARGET_LUFS - l) / 20.0)
        a = np.abs(x)
        over = a > thr
        x[over] = np.sign(x[over]) * (thr + (ceil - thr) * np.tanh((a[over] - thr) / (ceil - thr)))
    return x


# ---- artwork ----------------------------------------------------------------------
def _hex(c: str):
    c = c.lstrip("#")
    return np.array([int(c[i:i + 2], 16) / 255.0 for i in (0, 2, 4)])


def _fbm(rng, size: int, octaves: int = 5):
    out = np.zeros((size, size))
    amp = 1.0
    for o in range(octaves):
        g = 2 ** (o + 2)
        small = rng.random((g + 1, g + 1))
        ys = np.linspace(0, g, size)
        xs = np.linspace(0, g, size)
        yi = np.clip(ys.astype(int), 0, g - 1)
        xi = np.clip(xs.astype(int), 0, g - 1)
        fy = (ys - yi)[:, None]
        fx = (xs - xi)[None, :]
        fy = fy * fy * (3 - 2 * fy)
        fx = fx * fx * (3 - 2 * fx)
        v = (small[yi][:, xi] * (1 - fy) * (1 - fx) + small[yi + 1][:, xi] * fy * (1 - fx)
             + small[yi][:, xi + 1] * (1 - fy) * fx + small[yi + 1][:, xi + 1] * fy * fx)
        out += v * amp
        amp *= 0.5
    out = (out - out.min()) / (out.max() - out.min() + 1e-9)
    return out


def render_artwork(palette, style: int, seed: int, size: int = 480):
    from PIL import Image
    rng = np.random.default_rng(seed)
    cols = [_hex(c) for c in palette]
    yy, xx = np.mgrid[0:size, 0:size] / (size - 1.0)
    img = np.zeros((size, size, 3))
    bg = cols[0][None, None, :] * (1.0 - 0.5 * yy[..., None]) + cols[1][None, None, :] * (0.5 * yy[..., None])
    img[:] = bg
    if style == 0:  # aurora bands
        for i in range(5):
            ph = rng.random() * 6.28
            f = 1.5 + rng.random() * 2.5
            band = np.exp(-((yy - (0.25 + 0.12 * i) - 0.07 * np.sin(xx * f * 6.28 + ph)) / (0.05 + 0.02 * i)) ** 2)
            c = cols[1 + i % 3]
            img += band[..., None] * c[None, None, :] * (0.55 - 0.07 * i)
    elif style == 1:  # tide rings
        cx, cy = 0.5 + 0.1 * (rng.random() - 0.5), 0.5 + 0.1 * (rng.random() - 0.5)
        r = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
        for i in range(9):
            ring = np.exp(-((r - 0.05 - 0.055 * i) / 0.012) ** 2)
            c = cols[1 + i % 3]
            img += ring[..., None] * c[None, None, :] * (0.8 - 0.06 * i)
        disc = np.clip(1.0 - r / 0.07, 0.0, 1.0)
        img = img * (1 - disc[..., None]) + cols[3][None, None, :] * disc[..., None]
    elif style == 2:  # nebula
        n1 = _fbm(rng, size)
        n2 = _fbm(rng, size)
        img = (cols[0][None, None, :] * (1 - n1[..., None]) + cols[1][None, None, :] * n1[..., None])
        img = img * (1 - 0.6 * n2[..., None]) + cols[2][None, None, :] * (0.6 * n2[..., None])
        stars = (rng.random((size, size)) > 0.9985).astype(float)
        img += stars[..., None] * cols[3][None, None, :]
    elif style == 3:  # geometric shards
        for i in range(7):
            a = rng.random() * 3.14
            d = (xx - rng.random()) * math.cos(a) + (yy - rng.random()) * math.sin(a)
            shard = np.clip(1.0 - np.abs(d) / (0.02 + 0.05 * rng.random()), 0, 1)
            c = cols[1 + i % 3]
            img = img * (1 - shard[..., None] * 0.8) + c[None, None, :] * shard[..., None] * 0.8
    elif style == 4:  # radial spectrum
        cx, cy = 0.5, 0.52
        ang = np.arctan2(yy - cy, xx - cx)
        r = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
        bars = 0.5 + 0.5 * np.sin(ang * 24.0)
        h = 0.12 + 0.16 * (0.5 + 0.5 * np.sin(ang * 7.0 + 1.0)) * (0.5 + 0.5 * np.sin(ang * 3.0))
        m = ((r > 0.10) & (r < 0.10 + h * bars)).astype(float)
        img = img * (1 - m[..., None]) + cols[2][None, None, :] * m[..., None]
        ring = np.exp(-((r - 0.085) / 0.006) ** 2)
        img += ring[..., None] * cols[3][None, None, :]
    else:  # horizon / moon
        hz_y = 0.62
        sky = yy < hz_y
        img = np.where(sky[..., None], cols[0][None, None, :] * (1 - yy[..., None]) + cols[1][None, None, :] * yy[..., None],
                       cols[1][None, None, :] * 0.35 + cols[2][None, None, :] * (yy[..., None] - hz_y) * 1.6)
        r = np.sqrt((xx - 0.5) ** 2 + (yy - 0.36) ** 2)
        disc = np.clip((0.16 - r) / 0.01, 0.0, 1.0)
        img = img * (1 - disc[..., None]) + cols[3][None, None, :] * disc[..., None]
        for i in range(6):
            w = 0.01 * (i + 1)
            line = np.exp(-((yy - hz_y - 0.02 * i - 0.004 * np.sin(xx * 20 + i)) / (0.004 + 0.001 * i)) ** 2) * (r > 0.17)
            img += line[..., None] * cols[3][None, None, :] * (0.5 - 0.06 * i)
    grain = rng.standard_normal((size, size, 1)) * 0.022
    vig = 1.0 - 0.45 * (((xx - 0.5) ** 2 + (yy - 0.5) ** 2) * 2.0)
    img = np.clip((img + grain) * vig[..., None], 0.0, 1.0)
    return Image.fromarray((img * 255).astype(np.uint8), "RGB")


def dominant_palette(img):
    a = np.asarray(img.resize((32, 32)), dtype=np.float64) / 255.0
    px = a.reshape(-1, 3)
    order = np.argsort(px.sum(axis=1))
    picks = [px[order[int(len(order) * q)]] for q in (0.12, 0.38, 0.68, 0.93)]
    return ["#%02x%02x%02x" % tuple(int(round(float(v) * 255)) for v in p) for p in picks]


# ---- lyrics -----------------------------------------------------------------------
def _lrc_time(t: float) -> str:
    m = int(t // 60)
    s = t - m * 60
    return "%02d:%05.2f" % (m, s)


def build_lrc(spec: dict, events) -> str:
    dur = spec.get("_duration", 0.0)
    out = ["[ti:%s]" % spec["title"], "[ar:%s]" % spec["artist"], "[al:%s]" % spec["album"],
           "[length:%s]" % _lrc_time(dur), "[by:AURA-TIDES procedural vocal synth]", ""]
    for ev in events:
        words = " ".join("<%s>%s" % (_lrc_time(w["t"]), w["w"]) for w in ev["words"])
        out.append("[%s]%s" % (_lrc_time(ev["t"]), words))
    out.append("")
    return "\n".join(out)


# ---- catalog specification ---------------------------------------------------------
CATALOG = [
    # id, title, artist, album, genre, year, bpm, key, mode, bars, prog, style, moods, palette, extra
    dict(id="t01", title="Tidewalk", artist="Kestrel & The Tide", album="Low Water", genre="Ambient", year=2024,
         bpm=72, key=2, mode=1, bars=16, prog=[0, 4, 5, 3], style="ambient", moods=["calm", "focus"],
         palette=["#0b1d3a", "#1f6f8b", "#7bdff2", "#f4f1de"], art=0),
    dict(id="t02", title="Salt Lantern", artist="Kestrel & The Tide", album="Low Water", genre="Ambient", year=2024,
         bpm=66, key=9, mode=0, bars=14, prog=[0, 5, 2, 6], style="ambient", moods=["calm", "night"],
         palette=["#0b1d3a", "#1f6f8b", "#7bdff2", "#f4f1de"], art=0),
    dict(id="t03", title="Undertow Drive", artist="Mira Voss", album="Neon Undertow", genre="Synthwave", year=2023,
         bpm=108, key=6, mode=0, bars=20, prog=[0, 5, 2, 6], style="synthwave", moods=["night", "drive"],
         palette=["#1a0b2e", "#7b2cbf", "#ff4d8d", "#ffd6ff"], art=1,
         vocal=dict(voice="alto", start_bar=4, gap_every=4, lines=[
             "Un-der-tow dri-ving through the rain",
             "Ne-on un-der-tow a-gain",
             "City lights are blur-ring in the tide",
             "I will meet you on the o-ther side",
             "Hold the mo-ment hold it tight",
             "Ne-on un-der-tow to-night"])),
    dict(id="t04", title="Midnight Overpass", artist="Mira Voss", album="Neon Undertow", genre="Synthwave", year=2023,
         bpm=116, key=9, mode=0, bars=22, prog=[0, 6, 5, 6], style="synthwave", moods=["night", "drive"],
         palette=["#1a0b2e", "#7b2cbf", "#ff4d8d", "#ffd6ff"], art=1),
    dict(id="t05", title="Rain on Pier 9", artist="Lowtide Collective", album="Harbor Tapes", genre="Lo-Fi", year=2022,
         bpm=78, key=0, mode=1, bars=16, prog=[0, 5, 3, 4], style="lofi", moods=["calm", "focus"], swing=0.18,
         palette=["#2b2118", "#b5651d", "#e8c39e", "#f6e7d8"], art=3,
         vocal=dict(voice="alto", start_bar=4, gap_every=4, lines=[
             "Rain on pier nine soft and slow",
             "Tape is turn-ing ra-dio",
             "Pa-per cups and warm re-gret",
             "I am not done with you yet",
             "Har-bor lights and sleep-y trains",
             "Come and sit be-side the rain"])),
    dict(id="t06", title="Paper Cups", artist="Lowtide Collective", album="Harbor Tapes", genre="Lo-Fi", year=2022,
         bpm=84, key=3, mode=1, bars=16, prog=[0, 3, 4, 5], style="lofi", moods=["calm", "morning"], swing=0.16,
         palette=["#2b2118", "#b5651d", "#e8c39e", "#f6e7d8"], art=3),
    dict(id="t07", title="Sodium Lights", artist="Nyx Harbor", album="Four Floors", genre="House", year=2024,
         bpm=124, key=7, mode=0, bars=24, prog=[0, 5, 3, 4], style="house", moods=["party", "night"],
         palette=["#101820", "#f2aa4c", "#ee6352", "#fff3d6"], art=4),
    dict(id="t08", title="Afterhours Current", artist="Nyx Harbor", album="Four Floors", genre="House", year=2024,
         bpm=122, key=10, mode=1, bars=24, prog=[5, 3, 0, 4], style="house", moods=["party", "euphoric"],
         palette=["#101820", "#f2aa4c", "#ee6352", "#fff3d6"], art=4,
         vocal=dict(voice="soprano", start_bar=4, gap_every=4, lines=[
             "Af-ter hours the cur-rent flows",
             "One more floor and then we go",
             "So-di-um lights a-bove the street",
             "Keep the rhy-thm keep the heat",
             "Hands up high and lose the day",
             "Af-ter hours we will stay"])),
    dict(id="t09", title="Isobar", artist="Okta Drift", album="Pressure System", genre="Techno", year=2023,
         bpm=132, key=2, mode=0, bars=24, prog=[0, 0, 5, 6], style="techno", moods=["party", "dark"],
         palette=["#0a0a0c", "#3a3f4b", "#c1121f", "#fdf0d5"], art=2),
    dict(id="t10", title="Subduction", artist="Okta Drift", album="Pressure System", genre="Techno", year=2023,
         bpm=136, key=5, mode=0, bars=26, prog=[0, 3, 5, 4], style="techno", moods=["party", "dark"],
         palette=["#0a0a0c", "#3a3f4b", "#c1121f", "#fdf0d5"], art=2),
    dict(id="t11", title="Breakline", artist="Sable Circuit", album="Breakline", genre="Drum & Bass", year=2024,
         bpm=174, key=4, mode=0, bars=32, prog=[0, 5, 3, 6], style="dnb", moods=["energy", "night"],
         palette=["#071013", "#00a896", "#02c39a", "#f0f3bd"], art=5),
    dict(id="t12", title="Signal Drift", artist="Sable Circuit", album="Breakline", genre="Drum & Bass", year=2024,
         bpm=170, key=7, mode=0, bars=32, prog=[0, 2, 5, 4], style="dnb", moods=["energy", "focus"],
         palette=["#071013", "#00a896", "#02c39a", "#f0f3bd"], art=5),
    dict(id="t13", title="Felt & Mercury", artist="Elio Marrow", album="Still Rooms", genre="Neo-Classical", year=2022,
         bpm=64, key=1, mode=0, bars=14, prog=[0, 5, 3, 4], style="neoclassical", moods=["calm", "melancholy"],
         palette=["#1c1c1c", "#5c677d", "#d8e2dc", "#f8f9fa"], art=3),
    dict(id="t14", title="Window Light", artist="Elio Marrow", album="Still Rooms", genre="Neo-Classical", year=2022,
         bpm=76, key=4, mode=1, bars=16, prog=[0, 3, 4, 0], style="neoclassical", moods=["calm", "morning"],
         palette=["#1c1c1c", "#5c677d", "#d8e2dc", "#f8f9fa"], art=3),
    dict(id="t15", title="Odd Orbit", artist="Vela Nine", album="Odd Orbits", genre="Electronica", year=2023,
         bpm=112, key=11, mode=0, bars=22, prog=[0, 3, 6, 2], style="electronica", moods=["focus", "curious"],
         palette=["#10002b", "#240046", "#9d4edd", "#e0aaff"], art=2),
    dict(id="t16", title="Telemetry", artist="Vela Nine", album="Odd Orbits", genre="Electronica", year=2023,
         bpm=120, key=2, mode=1, bars=22, prog=[0, 4, 5, 3], style="electronica", moods=["focus", "euphoric"],
         palette=["#10002b", "#240046", "#9d4edd", "#e0aaff"], art=2),
    dict(id="t17", title="Soft Collision", artist="Juniper Vale", album="Soft Collisions", genre="Dream Pop", year=2024,
         bpm=96, key=9, mode=1, bars=18, prog=[0, 4, 5, 3], style="dreampop", moods=["dreamy", "euphoric"],
         palette=["#22333b", "#e07a5f", "#f2cc8f", "#f4f1de"], art=1,
         vocal=dict(voice="soprano", start_bar=2, gap_every=4, lines=[
             "Soft col-li-sion in the air",
             "I was look-ing and you were there",
             "Glass and gar-den full of light",
             "Hold the mo-ment through the night",
             "Ev-ery col-or in the rain",
             "Soft col-li-sion once a-gain"])),
    dict(id="t18", title="Glass Garden", artist="Juniper Vale", album="Soft Collisions", genre="Dream Pop", year=2024,
         bpm=100, key=6, mode=1, bars=20, prog=[3, 4, 0, 5], style="dreampop", moods=["dreamy", "calm"],
         palette=["#22333b", "#e07a5f", "#f2cc8f", "#f4f1de"], art=1,
         vocal=dict(voice="soprano", start_bar=2, gap_every=4, lines=[
             "Glass and gar-den bloom-ing slow",
             "Where the qui-et ri-vers go",
             "I can see the sky in you",
             "Sil-ver morn-ing comes in blue",
             "Glass and gar-den let me stay",
             "Till the sun has gone a-way"])),
    dict(id="t19", title="Evensong", artist="Tide Choir", album="Evensong", genre="Vocal Ambient", year=2021,
         bpm=60, key=2, mode=1, bars=13, prog=[0, 3, 4, 0], style="choir", moods=["calm", "sacred"],
         palette=["#14213d", "#fca311", "#e5e5e5", "#ffffff"], art=5,
         vocal=dict(voice="soprano", start_bar=2, gap_every=3, lines=[
             "Ah ah ah ah", "Ooh ooh ooh ooh", "Ah ah ah ah", "Ooh ooh ooh ooh", "Ah ah ah ah"])),
    dict(id="t20", title="Lumen", artist="Tide Choir", album="Evensong", genre="Vocal Ambient", year=2021,
         bpm=68, key=11, mode=0, bars=14, prog=[0, 5, 3, 4], style="choir", moods=["calm", "night"],
         palette=["#14213d", "#fca311", "#e5e5e5", "#ffffff"], art=5,
         vocal=dict(voice="alto", start_bar=2, gap_every=3, lines=[
             "Ooh ooh ooh ooh", "Ah ah ah ah", "Ooh ooh ooh ooh", "Ah ah ah ah"])),
    dict(id="t21", title="Halcyon Run", artist="Mira Voss", album="Halcyon Run", genre="Synthwave", year=2025,
         bpm=118, key=4, mode=0, bars=22, prog=[0, 5, 3, 6], style="synthwave", moods=["drive", "euphoric"],
         palette=["#0d1b2a", "#1b263b", "#e63946", "#f1faee"], art=4, single=True),
    dict(id="t22", title="Kettle Steam", artist="Lowtide Collective", album="Kettle Steam", genre="Lo-Fi", year=2025,
         bpm=74, key=5, mode=1, bars=14, prog=[0, 3, 5, 4], style="lofi", moods=["morning", "calm"], swing=0.2,
         palette=["#283618", "#606c38", "#dda15e", "#fefae0"], art=0, single=True),
    dict(id="t23", title="Driftwood Radio", artist="Kestrel & The Tide", album="Driftwood Radio", genre="Downtempo",
         year=2025, bpm=90, key=7, mode=1, bars=18, prog=[0, 5, 3, 4], style="downtempo", moods=["calm", "dreamy"],
         palette=["#003049", "#669bbc", "#fdb863", "#fdf0d5"], art=2, single=True,
         vocal=dict(voice="alto", start_bar=2, gap_every=4, lines=[
             "Drift-wood ra-di-o play the sea",
             "Slow waves car-ry-ing me",
             "Tune the stat-ic to the tide",
             "I am lis-ten-ing inside",
             "Drift-wood ra-di-o good night",
             "Stars are com-ing in to sight"])),
    dict(id="t24", title="Parallax Garden", artist="Vela Nine", album="Parallax Garden", genre="Electronica", year=2025,
         bpm=128, key=0, mode=0, bars=24, prog=[0, 6, 5, 6], style="electronica", moods=["curious", "energy"],
         palette=["#001219", "#0a9396", "#94d2bd", "#e9d8a6"], art=3, single=True),
]

PLAYLISTS = [
    dict(id="pl-essentials", title="Tide Essentials", description="A first listen to the bundled library.",
         track_ids=["t03", "t07", "t17", "t05", "t15", "t01", "t11", "t23"]),
    dict(id="pl-midnight", title="Midnight Drift", description="Late-night lanes and slow tides.",
         track_ids=["t04", "t02", "t20", "t09", "t12", "t18"]),
    dict(id="pl-focus", title="Focus Flow", description="Low distraction, steady pulse.",
         track_ids=["t15", "t13", "t06", "t01", "t16", "t22"]),
    dict(id="pl-lift", title="Lift Off", description="Higher energy, higher tide.",
         track_ids=["t11", "t10", "t07", "t21", "t24", "t08"]),
]


def _analyze_file(path: str) -> dict:
    import soundfile as sf
    x, sr = sf.read(path, dtype="float64", always_2d=True)
    if x.shape[1] == 1:
        x = np.repeat(x, 2, axis=1)
    return analyze_array(x, sr)


def analyze_array(x, sr: int) -> dict:
    """Reference (pure-Python) analysis of a stereo float array at any sample rate."""
    mono = _sig.resample_poly((x[:, 0] + x[:, 1]) * 0.5, ANALYSIS_RATE, sr)
    feat = analyze_features(mono.tolist(), ANALYSIS_RATE)
    y = _sig.resample_poly(x, 160, 147, axis=0) if sr != K_SR else x
    lufs = integrated_lufs([array("d", y[:, 0].astype("<f8").tobytes()), array("d", y[:, 1].astype("<f8").tobytes())], K_SR)
    feat["lufs"] = round(lufs, 3)
    feat["features"].update(feature_vector(feat, lufs))
    return feat


def _render_one(args):
    spec, out_dir, lossless = args
    import soundfile as sf
    import lameenc
    t0 = time.time()
    x, events = render_track(spec)
    pcm16 = np.clip(x * 32767.0, -32768, 32767).astype("<i2")
    files = {}
    base = os.path.join(out_dir, "audio", spec["id"])
    mp3_path = base + ".mp3"
    enc = lameenc.Encoder()
    enc.set_bit_rate(128)
    enc.set_in_sample_rate(SR)
    enc.set_channels(2)
    enc.set_quality(2)
    data = enc.encode(pcm16.tobytes()) + enc.flush()
    with open(mp3_path, "wb") as f:
        f.write(data)
    files["lossy"] = {"src": "catalog/audio/%s.mp3" % spec["id"], "mime": "audio/mpeg", "codec": "MP3 128 kbps",
                      "bytes": os.path.getsize(mp3_path)}
    if lossless:
        flac_path = base + ".flac"
        sf.write(flac_path, pcm16, SR, format="FLAC", subtype="PCM_16")
        files["lossless"] = {"src": "catalog/audio/%s.flac" % spec["id"], "mime": "audio/flac",
                             "codec": "FLAC 44.1 kHz / 16-bit", "bytes": os.path.getsize(flac_path)}
    peak = float(np.max(np.abs(x)))
    feat = analyze_array(x.astype(np.float64), SR)
    spec["_duration"] = len(x) / SR
    lrc = build_lrc(spec, events) if events else None
    if lrc:
        with open(os.path.join(out_dir, "lyrics", spec["id"] + ".lrc"), "w", encoding="utf-8") as f:
            f.write(lrc)
    out = {
        "id": spec["id"], "title": spec["title"], "artist": spec["artist"], "album": spec["album"],
        "genre": spec["genre"], "year": spec["year"], "moods": spec["moods"], "explicit": False,
        "duration": round(len(x) / SR, 3),
        "bpm": feat["bpm"], "tempoConfidence": feat["tempoConfidence"], "firstBeat": feat["firstBeat"],
        "key": feat["key"], "mode": feat["mode"], "keyConfidence": feat["keyConfidence"],
        "chroma": feat["chroma"], "bassChroma": feat["bassChroma"], "endingChroma": feat["endingChroma"],
        "vocalScore": feat["vocalScore"], "bandCv": feat["bandCv"], "lowClarity": feat["lowClarity"],
        "lufs": feat["lufs"], "truePeakDb": round(20.0 * math.log10(peak + 1e-12), 2),
        "features": feat["features"],
        "files": files,
        "hasLyrics": bool(lrc),
        "vocal": bool(spec.get("vocal")),
        "license": "CC0-1.0", "source": "procedural-synth",
        "synthTruth": {"bpm": spec["bpm"], "key": spec["key"], "mode": spec["mode"], "style": spec["style"]},
    }
    return out, time.time() - t0


# Lossless (FLAC) tier: one track per genre.  The other 14 tracks ship the lossy tier only and
# the UI labels the tier that is actually playing.
DEFAULT_LOSSLESS = "t01,t03,t05,t07,t09,t11,t13,t15,t17,t19"


def build_catalog(out_dir: str, only=None, workers: int = 2, lossless: str = DEFAULT_LOSSLESS):
    if not HAVE_NUMPY:
        raise SystemExit("catalog builder needs numpy/scipy/soundfile/lameenc/pillow (requirements-dev.txt)")
    import soundfile as sf  # noqa: F401
    import lameenc  # noqa: F401
    from concurrent.futures import ProcessPoolExecutor
    from PIL import Image  # noqa: F401
    for sub in ("audio", "art", "lyrics"):
        os.makedirs(os.path.join(out_dir, sub), exist_ok=True)
    specs = [dict(s) for s in CATALOG if (not only or s["id"] in only)]
    for s in specs:
        s.setdefault("seed", 1000 + int(s["id"][1:]) * 7919)
    if lossless in ("all", "none"):
        ll = {s["id"] for s in specs} if lossless == "all" else set()
    else:
        ll = {s["id"] for s in specs if s["id"] in set(lossless.split(","))}
    jobs = [(s, out_dir, s["id"] in ll) for s in specs]
    results = {}
    if workers > 1 and len(jobs) > 1:
        with ProcessPoolExecutor(max_workers=workers) as ex:
            for out, dt in ex.map(_render_one, jobs):
                results[out["id"]] = out
                print("  rendered %s  %-22s %5.1fs  %6.1fs audio  bpm %6.1f (truth %5.1f)  lufs %6.2f  %s"
                      % (out["id"], out["title"], dt, out["duration"], out["bpm"], out["synthTruth"]["bpm"],
                         out["lufs"], "FLAC+MP3" if "lossless" in out["files"] else "MP3"), flush=True)
    else:
        for j in jobs:
            out, dt = _render_one(j)
            results[out["id"]] = out
            print("  rendered %s in %.1fs" % (out["id"], dt), flush=True)

    # albums / artists / artwork
    albums = {}
    artists = {}
    art_palettes = {}
    for i, s in enumerate(CATALOG):
        aid = "al-" + s["album"].lower().replace(" ", "-").replace("&", "and")
        ar_id = "ar-" + s["artist"].lower().replace(" ", "-").replace("&", "and")
        if aid not in albums:
            albums[aid] = {"id": aid, "title": s["album"], "artistId": ar_id, "artist": s["artist"], "year": s["year"],
                           "genre": s["genre"], "artwork": "catalog/art/%s.jpg" % aid, "trackIds": [], "single": bool(s.get("single"))}
            img = render_artwork(s["palette"], s["art"], 1000 + i)
            img.save(os.path.join(out_dir, "art", aid + ".jpg"), quality=86, optimize=True)
            art_palettes[aid] = dominant_palette(img)
        albums[aid]["trackIds"].append(s["id"])
        if ar_id not in artists:
            artists[ar_id] = {"id": ar_id, "name": s["artist"], "genres": [], "albumIds": [], "bio": "Procedurally generated artist of the bundled AURA-TIDES library (CC0-1.0)."}
        if s["genre"] not in artists[ar_id]["genres"]:
            artists[ar_id]["genres"].append(s["genre"])
        if aid not in artists[ar_id]["albumIds"]:
            artists[ar_id]["albumIds"].append(aid)
    tracks = []
    for s in CATALOG:
        if s["id"] not in results:
            continue
        r = results[s["id"]]
        aid = "al-" + s["album"].lower().replace(" ", "-").replace("&", "and")
        ar_id = "ar-" + s["artist"].lower().replace(" ", "-").replace("&", "and")
        r["albumId"] = aid
        r["artistId"] = ar_id
        r["trackNo"] = albums[aid]["trackIds"].index(s["id"]) + 1
        r["artwork"] = albums[aid]["artwork"]
        r["palette"] = art_palettes[aid]
        r["lyrics"] = ("catalog/lyrics/%s.lrc" % s["id"]) if r["hasLyrics"] else None
        tracks.append(r)
    genres = sorted({t["genre"] for t in tracks})
    moods = sorted({m for t in tracks for m in t["moods"]})
    meta = {
        "version": 1,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "generator": "python_tides/audio_feature_analysis.py --build-catalog",
        "license": "CC0-1.0",
        "notice": "Bundled open-licensed library: every track here is procedurally generated by the AURA-TIDES "
                  "build script (CC0-1.0). It is not a commercial catalog and contains no third-party recordings. "
                  "Vocal tracks use a formant voice synth that sings vowel syllables; the synced lyrics describe "
                  "what the synth is singing.",
        "sampleRate": SR,
        "tracks": tracks,
        "albums": list(albums.values()),
        "artists": list(artists.values()),
        "playlists": [{"id": p["id"], "title": p["title"], "description": p["description"], "trackIds": p["track_ids"],
                       "collaborative": False, "curated": True} for p in PLAYLISTS],
        "genres": genres,
        "moods": moods,
    }
    with open(os.path.join(out_dir, "metadata.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"))
    return meta


def main(argv=None):
    ap = argparse.ArgumentParser(description="AURA-TIDES audio feature analysis / catalog builder")
    ap.add_argument("--build-catalog", metavar="DIR")
    ap.add_argument("--only", default="", help="comma-separated track ids (with --build-catalog)")
    ap.add_argument("--workers", type=int, default=2)
    ap.add_argument("--lossless", default=DEFAULT_LOSSLESS,
                    help="all | none | comma-separated ids that also get a FLAC tier (default: %(default)s)")
    ap.add_argument("--emit-golden", metavar="JSON")
    ap.add_argument("--analyze", metavar="FILE")
    a = ap.parse_args(argv)
    if a.analyze:
        print(json.dumps(_analyze_file(a.analyze), indent=2))
    if a.emit_golden:
        os.makedirs(os.path.dirname(os.path.abspath(a.emit_golden)), exist_ok=True)
        with open(a.emit_golden, "w", encoding="utf-8") as f:
            json.dump(build_golden(), f, indent=1)
        print("golden vectors →", a.emit_golden)
    if a.build_catalog:
        t0 = time.time()
        meta = build_catalog(a.build_catalog, [s for s in a.only.split(",") if s], a.workers, a.lossless)
        total = sum(f["bytes"] for t in meta["tracks"] for f in t["files"].values())
        print("catalog: %d tracks, %d albums, %d artists, %.1f MB audio, %.0fs"
              % (len(meta["tracks"]), len(meta["albums"]), len(meta["artists"]), total / 1e6, time.time() - t0))
    if not (a.analyze or a.emit_golden or a.build_catalog):
        ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
