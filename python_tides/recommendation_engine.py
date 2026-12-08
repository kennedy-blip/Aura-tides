"""AURA-TIDES · recommendation / radio / search engine  (Python 3.12, stdlib-only)

This module is the server-side half of a deliberately duplicated algorithm:

    python_tides/recommendation_engine.py   ←→   src/lib/engines/recommendMirror.js

Both implementations use only IEEE-754 basic arithmetic (+ − × ÷ and sqrt) on
identically ordered inputs, so results are bit-identical.  The Inspector verifies
the JS mirror against the golden vectors emitted by ``--emit-golden``.

Everything is explainable: a pick is a weighted nearest neighbour over eight
transparent audio features, and ``explain()`` turns the winning dimension into a
sentence the AURA-DJ can speak.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys

FEATURE_KEYS = ("energy", "danceability", "valence", "acousticness", "instrumentalness",
                "tempo", "loudness", "mode")
EXPLAIN_KEYS = ("energy", "danceability", "valence", "tempo", "acousticness", "instrumentalness")
DIMENSION_PHRASES = {
    "energy": ("more energy", "a calmer lift"),
    "danceability": ("more bounce", "a straighter pulse"),
    "valence": ("a brighter mood", "a darker turn"),
    "tempo": ("a faster pulse", "a slower pulse"),
    "acousticness": ("a more organic texture", "a more synthetic edge"),
    "instrumentalness": ("more instrumental space", "more voice up front"),
}
FEATURE_LABELS = {
    "energy": "Energy", "danceability": "Danceability", "valence": "Valence",
    "acousticness": "Acousticness", "instrumentalness": "Instrumentalness",
    "tempo": "Tempo", "loudness": "Loudness", "mode": "Major / minor",
}
DAY_MS = 86400000.0


# --------------------------------------------------------------------------- helpers
def clamp01(x: float) -> float:
    return 0.0 if x < 0.0 else (1.0 if x > 1.0 else x)


def track_vector(track: dict) -> list[float]:
    f = track.get("features") or {}
    return [clamp01(float(f.get(k, 0.0))) for k in FEATURE_KEYS]


def dist2(a, b) -> float:
    s = 0.0
    for j in range(len(a)):
        d = a[j] - b[j]
        s += d * d
    return s


def distance(a, b, weights) -> float:
    s = 0.0
    for j in range(len(a)):
        d = (a[j] - b[j]) * weights[j]
        s += d * d
    return math.sqrt(s)


def similarity(a, b, weights) -> float:
    return 1.0 / (1.0 + distance(a, b, weights))


def normalize_text(s) -> str:
    out = []
    for ch in str(s).lower():
        out.append(ch if ("a" <= ch <= "z" or "0" <= ch <= "9") else " ")
    return " ".join("".join(out).split())


def levenshtein(a: str, b: str) -> int:
    if a == b:
        return 0
    la = len(a)
    lb = len(b)
    if la == 0:
        return lb
    if lb == 0:
        return la
    prev = list(range(lb + 1))
    for i in range(1, la + 1):
        cur = [i] + [0] * lb
        ca = a[i - 1]
        for j in range(1, lb + 1):
            cost = 0 if ca == b[j - 1] else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        prev = cur
    return prev[lb]


def lcg(seed: int):
    """32-bit linear congruential generator — identical to the JS mirror (Math.imul)."""
    state = seed & 0xFFFFFFFF
    while True:
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        yield state / 4294967296.0


# --------------------------------------------------------------------------- taste profile
def taste_profile(tracks_by_id: dict, history, liked_ids, now_ms: float, overrides=None) -> dict:
    """Transparent taste profile: recency- and completion-weighted feature averages."""
    acc = [0.0] * 8
    wsum = 0.0
    counts: dict[str, int] = {}
    liked = set(liked_ids or ())
    for h in history or ():
        tr = tracks_by_id.get(h.get("trackId"))
        if not tr:
            continue
        v = track_vector(tr)
        dur_ms = float(tr.get("duration") or 0.0) * 1000.0
        if dur_ms < 1.0:
            dur_ms = 1.0
        completion = clamp01(float(h.get("msPlayed") or 0.0) / dur_ms)
        age_days = (now_ms - float(h.get("ts") or now_ms)) / DAY_MS
        if age_days < 0.0:
            age_days = 0.0
        recency = 1.0 / (1.0 + age_days / 30.0)
        w = (0.25 + 0.75 * completion) * recency * (2.0 if tr["id"] in liked else 1.0)
        for j in range(8):
            acc[j] += v[j] * w
        wsum += w
        counts[tr["id"]] = counts.get(tr["id"], 0) + 1
    for tid in dict.fromkeys(liked_ids or ()):   # input order, so the sums are reproducible
        if tid in counts:
            continue
        tr = tracks_by_id.get(tid)
        if not tr:
            continue
        v = track_vector(tr)
        for j in range(8):
            acc[j] += v[j]
        wsum += 1.0
    if wsum <= 0.0:
        target = [0.5] * 8
    else:
        target = [acc[j] / wsum for j in range(8)]
    edited = []
    if overrides:
        for j, k in enumerate(FEATURE_KEYS):
            if k in overrides and overrides[k] is not None:
                target[j] = clamp01(float(overrides[k]))
                edited.append(k)
    return {"target": target, "weights": [1.0] * 8, "plays": len(history or ()), "liked": len(liked),
            "edited": edited, "counts": counts}


def steered_target(profile: dict, steer) -> list[float]:
    """Apply one-tap steering chips ('more energy', 'chill', …) to the profile target."""
    t = list(profile["target"])
    if not steer:
        return t
    deltas = {"energy": 0.0, "danceability": 0.0, "valence": 0.0, "tempo": 0.0}
    if steer == "energy":
        deltas["energy"] = 0.35
        deltas["tempo"] = 0.08
    elif steer == "chill":
        deltas["energy"] = -0.35
        deltas["tempo"] = -0.10
        deltas["valence"] = 0.05
    elif steer == "bright":
        deltas["valence"] = 0.35
    elif steer == "dance":
        deltas["danceability"] = 0.35
    for j, k in enumerate(FEATURE_KEYS):
        if k in deltas:
            t[j] = clamp01(t[j] + deltas[k])
    return t


# --------------------------------------------------------------------------- recommend / radio
def recommend(tracks, seed_ids, profile: dict, k: int = 12, exclude_ids=(), steer=None) -> list[dict]:
    """k-NN over audio features: 60 % nearest seed, 40 % taste profile."""
    by_id = {t["id"]: t for t in tracks}
    seeds = [track_vector(by_id[s]) for s in (seed_ids or ()) if s in by_id]
    exclude = set(exclude_ids or ())
    target = steered_target(profile, steer)
    out = []
    for tr in tracks:
        tid = tr["id"]
        if tid in exclude:
            continue
        v = track_vector(tr)
        prof = similarity(v, target, profile["weights"])
        if seeds:
            seed_sim = 0.0
            for sv in seeds:
                s = similarity(v, sv, profile["weights"])
                if s > seed_sim:
                    seed_sim = s
            score = 0.6 * seed_sim + 0.4 * prof
        else:
            score = prof
        out.append((score, tid))
    out.sort(key=lambda p: (-p[0], p[1]))
    return [{"id": tid, "score": score} for score, tid in out[:k]]


def radio(tracks, seed: dict, profile: dict, played_ids=(), count: int = 10, steer=None) -> list[dict]:
    """Infinite station seeded by a track / artist / playlist.  Recycles when exhausted."""
    by_id = {t["id"]: t for t in tracks}
    kind = seed.get("type")
    sid = seed.get("id")
    if kind == "track":
        seed_ids = [sid] if sid in by_id else []
    elif kind == "artist":
        seed_ids = [t["id"] for t in tracks if t.get("artistId") == sid]
    elif kind == "playlist":
        seed_ids = [i for i in (seed.get("trackIds") or ()) if i in by_id]
    else:
        seed_ids = []
    if not seed_ids:
        seed_ids = [tracks[0]["id"]] if tracks else []
    seed_vecs = [track_vector(by_id[s]) for s in seed_ids]
    played = set(played_ids or ())
    played_artists = {by_id[p].get("artistId") for p in played if p in by_id}
    target = steered_target(profile, steer)
    picks: list[dict] = []
    seen: set[str] = set()
    cycles = 0
    while len(picks) < count and tracks:
        cands = [t for t in tracks if t["id"] not in seen]
        if not cands:
            cycles += 1
            recent = {p["id"] for p in picks[-max(3, len(picks) // 2):]} | set(seed_ids)
            cands = [t for t in tracks if t["id"] not in recent]
            if not cands:
                cands = list(tracks)
        best = None
        for tr in cands:
            v = track_vector(tr)
            seed_sim = 0.0
            for sv in seed_vecs:
                s = similarity(v, sv, profile["weights"])
                if s > seed_sim:
                    seed_sim = s
            prof = similarity(v, target, profile["weights"])
            novel = 0.0 if tr.get("artistId") in played_artists else 0.05
            score = 0.55 * seed_sim + 0.35 * prof + novel - 0.08 * cycles
            key = (-score, tr["id"])
            if best is None or key < best[0]:
                best = (key, tr, score)
        picks.append({"id": best[1]["id"], "score": best[2], "cycle": cycles})
        seen.add(best[1]["id"])
    return picks


# --------------------------------------------------------------------------- daily mixes / discovery
def kmeans(vectors, k: int, iters: int = 12):
    """Deterministic k-means (mean-nearest init, farthest-point seeding, index tie-breaks)."""
    n = len(vectors)
    dim = len(vectors[0])
    mean = [0.0] * dim
    for v in vectors:
        for j in range(dim):
            mean[j] += v[j]
    mean = [m / n for m in mean]
    first = 0
    best = None
    for i in range(n):
        key = (dist2(vectors[i], mean), i)
        if best is None or key < best:
            best = key
            first = i
    centroids = [list(vectors[first])]
    while len(centroids) < k:
        far = 0
        far_key = None
        for i in range(n):
            d = None
            for c in centroids:
                dc = dist2(vectors[i], c)
                if d is None or dc < d:
                    d = dc
            key = (-d, i)
            if far_key is None or key < far_key:
                far_key = key
                far = i
        centroids.append(list(vectors[far]))
    assign = [0] * n
    for _ in range(iters):
        changed = False
        for i in range(n):
            v = vectors[i]
            best_c = 0
            best_key = None
            for c in range(k):
                key = (dist2(v, centroids[c]), c)
                if best_key is None or key < best_key:
                    best_key = key
                    best_c = c
            if best_c != assign[i]:
                assign[i] = best_c
                changed = True
        for c in range(k):
            members = [vectors[i] for i in range(n) if assign[i] == c]
            if members:
                cen = [0.0] * dim
                for m in members:
                    for j in range(dim):
                        cen[j] += m[j]
                centroids[c] = [x / len(members) for x in cen]
        if not changed:
            break
    return assign, centroids


def vibe_word(energy: float, valence: float) -> str:
    if energy >= 0.6:
        return "late-night drive" if valence < 0.5 else "euphoric lift"
    return "after-hours haze" if valence < 0.5 else "slow-morning calm"


def daily_mixes(tracks, profile: dict, engaged_ids=(), day_seed: int = 20261208, size: int = 8,
                max_mixes: int = 6) -> list[dict]:
    """Cluster the engaged pool into 3–6 mixes; the day seed jitters the running order."""
    engaged = set(engaged_ids or ())
    pool = [t for t in tracks if t["id"] in engaged]
    if len(pool) < 12:
        pool = list(tracks)
    if len(pool) < 3:
        return []
    k = len(pool) // 4
    if k < 3:
        k = 3
    if k > max_mixes:
        k = max_mixes
    vectors = [track_vector(t) for t in pool]
    assign, centroids = kmeans(vectors, k)
    rng = lcg(day_seed)
    mixes = []
    for c in range(k):
        members = [pool[i] for i in range(len(pool)) if assign[i] == c]
        if len(members) < 3:
            continue
        genres: dict[str, int] = {}
        for t in members:
            genres[t.get("genre", "")] = genres.get(t.get("genre", ""), 0) + 1
        genre = sorted(genres.items(), key=lambda p: (-p[1], p[0]))[0][0]
        scored = []
        for t in members:
            jitter = next(rng) * 0.15
            s = similarity(track_vector(t), profile["target"], profile["weights"]) + jitter
            scored.append((s, t["id"]))
        scored.sort(key=lambda p: (-p[0], p[1]))
        mixes.append({
            "id": "daily-%d" % (len(mixes) + 1),
            "title": "Daily Mix %d" % (len(mixes) + 1),
            "subtitle": "%s · %s" % (genre, vibe_word(centroids[c][0], centroids[c][2])),
            "genre": genre,
            "trackIds": [tid for _, tid in scored[:size]],
            "centroid": [round(x, 4) for x in centroids[c]],
        })
    return mixes


def discover_weekly(tracks, profile: dict, played_ids=(), day_seed: int = 20261208, size: int = 12) -> list[dict]:
    """Fresh picks: unplayed tracks near the taste profile, new artists first."""
    played = set(played_ids or ())
    by_id = {t["id"]: t for t in tracks}
    played_artists = {by_id[p].get("artistId") for p in played if p in by_id}
    rng = lcg(day_seed ^ 0x5DEECE66)
    scored = []
    for t in tracks:
        if t["id"] in played:
            continue
        s = similarity(track_vector(t), profile["target"], profile["weights"])
        if t.get("artistId") not in played_artists:
            s += 0.1
        s += next(rng) * 0.12
        scored.append((s, t["id"]))
    scored.sort(key=lambda p: (-p[0], p[1]))
    return [{"id": tid, "score": s} for s, tid in scored[:size]]


def repeat_rewind(tracks, history, now_ms: float, size: int = 12) -> list[dict]:
    """Tracks played at least twice whose last play is older than three days."""
    by_id = {t["id"]: t for t in tracks}
    plays: dict[str, int] = {}
    last: dict[str, float] = {}
    for h in history or ():
        tid = h.get("trackId")
        if tid not in by_id:
            continue
        plays[tid] = plays.get(tid, 0) + 1
        ts = float(h.get("ts") or 0.0)
        if tid not in last or ts > last[tid]:
            last[tid] = ts
    rows = []
    for tid, n in plays.items():
        if n >= 2 and now_ms - last[tid] >= 3.0 * DAY_MS:
            rows.append((-n, last[tid], tid))
    rows.sort()
    return [{"id": tid, "plays": -n, "lastPlayed": ts} for n, ts, tid in rows[:size]]


# --------------------------------------------------------------------------- search
def token_score(token: str, field: str) -> float:
    if not field:
        return 0.0
    if field == token:
        return 4.0
    if field.startswith(token):
        return 3.0
    words = field.split(" ")
    for w in words:
        if w.startswith(token):
            return 2.0
    if token in field:
        return 1.0
    if len(token) >= 4:
        maxd = 1 if len(token) < 7 else 2
        best = 99
        for w in words:
            if abs(len(w) - len(token)) > maxd:
                continue
            d = levenshtein(token, w)
            if d < best:
                best = d
        if best <= maxd:
            return 0.5
    return 0.0


def _score_fields(tokens, fields):
    total = 0.0
    for tok in tokens:
        best = 0.0
        for text, weight in fields:
            s = token_score(tok, text) * weight
            if s > best:
                best = s
        if best <= 0.0:
            return 0.0
        total += best
    return total


def _passes(tr: dict, filters: dict) -> bool:
    if not filters:
        return True
    g = filters.get("genre")
    if g and normalize_text(tr.get("genre", "")) != normalize_text(g):
        return False
    y = tr.get("year")
    if filters.get("yearMin") is not None and (y is None or y < filters["yearMin"]):
        return False
    if filters.get("yearMax") is not None and (y is None or y > filters["yearMax"]):
        return False
    d = float(tr.get("duration") or 0.0)
    if filters.get("durationMin") is not None and d < filters["durationMin"]:
        return False
    if filters.get("durationMax") is not None and d > filters["durationMax"]:
        return False
    if filters.get("explicitFree") and tr.get("explicit"):
        return False
    return True


def search(query, tracks, albums=(), artists=(), playlists=(), filters=None, limit: int = 60) -> dict:
    """Instant search over tracks / albums / artists / playlists with typo tolerance."""
    filters = filters or {}
    tokens = [t for t in normalize_text(query).split(" ") if t]
    has_filter = bool(filters.get("genre") or filters.get("explicitFree")
                      or any(filters.get(k) is not None for k in ("yearMin", "yearMax", "durationMin", "durationMax")))
    res = {"tracks": [], "albums": [], "artists": [], "playlists": [], "tokens": tokens}
    if not tokens and not has_filter:
        return res
    for tr in tracks:
        if not _passes(tr, filters):
            continue
        score = 1.0
        if tokens:
            score = _score_fields(tokens, [
                (normalize_text(tr.get("title", "")), 3.0),
                (normalize_text(tr.get("artist", "")), 2.0),
                (normalize_text(tr.get("album", "")), 1.5),
                (normalize_text(tr.get("genre", "")), 1.0),
                (normalize_text(" ".join(tr.get("moods") or ())), 0.8),
            ])
            if score <= 0.0:
                continue
        res["tracks"].append((score, tr["id"]))
    for al in albums:
        score = _score_fields(tokens, [
            (normalize_text(al.get("title", "")), 3.0),
            (normalize_text(al.get("artist", "")), 2.0),
            (normalize_text(al.get("genre", "")), 1.0),
        ]) if tokens else 1.0
        if score > 0.0:
            res["albums"].append((score, al["id"]))
    for ar in artists:
        score = _score_fields(tokens, [
            (normalize_text(ar.get("name", "")), 3.0),
            (normalize_text(" ".join(ar.get("genres") or ())), 1.0),
        ]) if tokens else 1.0
        if score > 0.0:
            res["artists"].append((score, ar["id"]))
    for pl in playlists:
        score = _score_fields(tokens, [
            (normalize_text(pl.get("title", "")), 3.0),
            (normalize_text(pl.get("description", "")), 1.0),
        ]) if tokens else 1.0
        if score > 0.0:
            res["playlists"].append((score, pl["id"]))
    for key in ("tracks", "albums", "artists", "playlists"):
        rows = sorted(res[key], key=lambda p: (-p[0], p[1]))[:limit]
        res[key] = [{"id": i, "score": s} for s, i in rows]
    return res


# --------------------------------------------------------------------------- explainability
def explain(next_track: dict, prev_track, profile: dict, because=None) -> dict:
    """Why this pick?  Largest feature move + the shared vibe, in one speakable sentence."""
    a = track_vector(next_track)
    b = track_vector(prev_track) if prev_track else list(profile["target"])
    order = []
    for j, k in enumerate(FEATURE_KEYS):
        if k in EXPLAIN_KEYS:
            order.append((abs(a[j] - b[j]), j, k))
    order.sort(key=lambda d: (-d[0], d[1]))
    top = order[0]
    if top[0] < 0.06:
        phrase = "a seamless continuation"
    else:
        phrase = DIMENSION_PHRASES[top[2]][0 if a[top[1]] > b[top[1]] else 1]
    vibe = vibe_word(b[0], b[2])
    second = "same %s as %s" % (vibe, prev_track["title"]) if prev_track else "right in your taste lane"
    reason = "%s, %s" % (phrase, second)
    if because:
        reason += ", because you liked %s" % because
    headline = "Up next: %s by %s" % (next_track["title"], next_track["artist"])
    return {"headline": headline, "reason": reason, "text": headline + " — " + reason + ".",
            "dimension": top[2], "delta": round(top[0], 3)}


# --------------------------------------------------------------------------- golden vectors
def _golden_tracks():
    feats = [
        ("g01", "Glass Tide", "Kestrel", "Low Water", "Ambient", 2024, 72, [0.12, 0.20, 0.35, 0.80, 0.98, 0.36, 0.50, 1.0], ["calm"]),
        ("g02", "Neon Undertow", "Mira Voss", "Neon Undertow", "Synthwave", 2023, 108, [0.70, 0.72, 0.40, 0.18, 0.30, 0.54, 0.55, 0.0], ["night", "drive"]),
        ("g03", "Sodium Lights", "Nyx Harbor", "Four Floors", "House", 2024, 124, [0.85, 0.90, 0.62, 0.10, 0.92, 0.62, 0.57, 0.0], ["party"]),
        ("g04", "Isobar", "Okta Drift", "Pressure System", "Techno", 2023, 132, [0.92, 0.80, 0.22, 0.05, 0.96, 0.66, 0.58, 0.0], ["party", "dark"]),
        ("g05", "Felt & Mercury", "Elio Marrow", "Still Rooms", "Neo-Classical", 2022, 64, [0.10, 0.15, 0.25, 0.95, 0.99, 0.32, 0.45, 0.0], ["calm"]),
        ("g06", "Soft Collision", "Juniper Vale", "Soft Collisions", "Dream Pop", 2024, 96, [0.55, 0.60, 0.70, 0.55, 0.20, 0.48, 0.53, 1.0], ["dreamy"]),
        ("g07", "Odd Orbit", "Vela Nine", "Odd Orbits", "Electronica", 2023, 112, [0.60, 0.55, 0.45, 0.25, 0.90, 0.56, 0.55, 0.0], ["focus"]),
        ("g08", "Breakline", "Sable Circuit", "Breakline", "Drum & Bass", 2024, 174, [0.95, 0.78, 0.38, 0.06, 0.97, 0.87, 0.60, 0.0], ["energy"]),
        ("g09", "Paper Cups", "Lowtide", "Harbor Tapes", "Lo-Fi", 2022, 84, [0.30, 0.50, 0.55, 0.65, 0.90, 0.42, 0.48, 1.0], ["calm"]),
        ("g10", "Telemetry", "Vela Nine", "Odd Orbits", "Electronica", 2023, 120, [0.66, 0.70, 0.68, 0.22, 0.88, 0.60, 0.55, 1.0], ["focus"]),
        ("g11", "Salt Lantern", "Kestrel", "Low Water", "Ambient", 2024, 66, [0.08, 0.12, 0.20, 0.85, 0.99, 0.33, 0.50, 0.0], ["calm", "night"]),
        ("g12", "Rain on Pier 9", "Lowtide", "Harbor Tapes", "Lo-Fi", 2022, 78, [0.28, 0.45, 0.50, 0.70, 0.25, 0.39, 0.48, 1.0], ["calm"]),
    ]
    tracks = []
    for tid, title, artist, album, genre, year, bpm, vec, moods in feats:
        tracks.append({
            "id": tid, "title": title, "artist": artist, "artistId": "ar-" + artist.lower().replace(" ", "-"),
            "album": album, "albumId": "al-" + album.lower().replace(" ", "-"), "genre": genre, "year": year,
            "duration": 300.0 * (60.0 / bpm) * 0.2, "explicit": False, "moods": moods,
            "features": dict(zip(FEATURE_KEYS, vec)),
        })
    albums = [{"id": t["albumId"], "title": t["album"], "artist": t["artist"], "genre": t["genre"]} for t in tracks]
    seen = set()
    albums = [a for a in albums if not (a["id"] in seen or seen.add(a["id"]))]
    artists = [{"id": t["artistId"], "name": t["artist"], "genres": [t["genre"]]} for t in tracks]
    seen = set()
    artists = [a for a in artists if not (a["id"] in seen or seen.add(a["id"]))]
    playlists = [{"id": "pl-1", "title": "Tide Essentials", "description": "A first listen", "trackIds": ["g03", "g02", "g06"]},
                 {"id": "pl-2", "title": "Midnight Drift", "description": "Late-night lanes", "trackIds": ["g04", "g11"]}]
    return tracks, albums, artists, playlists


def golden_vectors() -> dict:
    tracks, albums, artists, playlists = _golden_tracks()
    by_id = {t["id"]: t for t in tracks}
    now = 1796600000000.0
    history = [
        {"trackId": "g02", "ts": now - 1.0 * DAY_MS, "msPlayed": 50000.0},
        {"trackId": "g02", "ts": now - 2.0 * DAY_MS, "msPlayed": 30000.0},
        {"trackId": "g06", "ts": now - 4.0 * DAY_MS, "msPlayed": 60000.0},
        {"trackId": "g03", "ts": now - 9.0 * DAY_MS, "msPlayed": 10000.0},
        {"trackId": "g09", "ts": now - 40.0 * DAY_MS, "msPlayed": 55000.0},
        {"trackId": "g09", "ts": now - 45.0 * DAY_MS, "msPlayed": 55000.0},
        {"trackId": "g05", "ts": now - 12.0 * DAY_MS, "msPlayed": 70000.0},
    ]
    liked = ["g02", "g06"]
    profile = taste_profile(by_id, history, liked, now)
    day_seed = 20261208
    out = {
        "inputs": {"tracks": tracks, "albums": albums, "artists": artists, "playlists": playlists,
                   "history": history, "liked": liked, "now": now, "daySeed": day_seed},
        "expected": {},
    }
    exp = out["expected"]
    exp["profile"] = {"target": profile["target"], "weights": profile["weights"], "plays": profile["plays"],
                      "liked": profile["liked"], "counts": profile["counts"]}
    exp["recommend"] = recommend(tracks, ["g02"], profile, 6, ["g02"])
    exp["recommendSteered"] = recommend(tracks, ["g02"], profile, 6, ["g02"], "energy")
    exp["recommendNoSeed"] = recommend(tracks, [], profile, 4)
    exp["radioTrack"] = radio(tracks, {"type": "track", "id": "g03"}, profile, ["g03"], 8)
    exp["radioArtist"] = radio(tracks, {"type": "artist", "id": "ar-vela nine"}, profile, [], 6)
    exp["radioPlaylistRecycle"] = radio(tracks, {"type": "playlist", "trackIds": ["g05", "g11", "g01"]}, profile,
                                        ["g05", "g11", "g01", "g13"], 10)
    exp["dailyMixes"] = daily_mixes(tracks, profile, ["g02", "g06", "g03", "g09", "g05"], day_seed)
    exp["discoverWeekly"] = discover_weekly(tracks, profile, ["g02", "g06"], day_seed)
    exp["repeatRewind"] = repeat_rewind(tracks, history, now)
    exp["search"] = search("neon undertow", tracks, albums, artists, playlists)
    exp["searchTypo"] = search("sodim lights", tracks, albums, artists, playlists)
    exp["searchFiltered"] = search("tide", tracks, albums, artists, playlists, {"genre": "Ambient"})
    exp["searchEmpty"] = search("", tracks, albums, artists, playlists)
    exp["explain"] = explain(by_id["g03"], by_id["g02"], profile, "Neon Undertow")
    exp["explainCold"] = explain(by_id["g11"], None, profile)
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description="AURA-TIDES recommendation engine")
    ap.add_argument("--emit-golden", metavar="JSON")
    a = ap.parse_args(argv)
    if a.emit_golden:
        os.makedirs(os.path.dirname(os.path.abspath(a.emit_golden)), exist_ok=True)
        with open(a.emit_golden, "w", encoding="utf-8") as f:
            json.dump(golden_vectors(), f, indent=1)
        print("golden vectors →", a.emit_golden)
    else:
        g = golden_vectors()["expected"]
        print(json.dumps({"profile": g["profile"]["target"], "recommend": g["recommend"],
                          "explain": g["explain"]["text"], "search": g["search"]["tracks"]}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
