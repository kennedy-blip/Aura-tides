#!/usr/bin/env python3
"""AURA-TIDES API — stdlib-only HTTP service (catalog, recommendations, sync, listening rooms).

    python3 api/aura_tides.py --port 8787

The web app talks to it through the Vite `/api` proxy (same origin); the Android build can
point at any base URL (CORS is allowed).  Every recommendation runs the reference engine in
`python_tides/recommendation_engine.py`, the one the browser mirrors bit for bit.

    GET  /api/health
    GET  /api/catalog
    POST /api/recommend   {seedIds, k, excludeIds, steer, history, likedIds, nowMs}
    POST /api/radio       {seed, count, playedIds, steer, history, likedIds, nowMs}
    POST /api/mixes       {history, likedIds, nowMs, daySeed}
    GET  /api/search?q=&genre=&explicitFree=&limit=
    POST /api/explain     {nextId, prevId, because, history, likedIds, nowMs}
    POST /api/sync        {deviceId, mutations, history}
    POST /api/rooms       {name, memberId, memberName}
    POST /api/rooms/join  {code, memberId, memberName}
    GET  /api/rooms/<code>?since=<seq>
    POST /api/rooms/<code>/events  {memberId, type, payload}
"""
import argparse
import json
import os
import re
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from python_tides import recommendation_engine as R  # noqa: E402

VERSION = "1.0.0-build.49"
MAX_BODY = 1 << 20
MAX_EVENTS = 200
ROOM_CODE = re.compile(r"^[A-Z]{4}-\d{4}$")
EVENT_TYPES = ("play", "pause", "seek", "queue", "chat", "join", "leave")


def now_ms() -> float:
    return time.time() * 1000.0


class Catalog:
    """`public/catalog/metadata.json`, reloaded when the file changes."""

    def __init__(self, path: str):
        self.path = path
        self.lock = threading.Lock()
        self.mtime = -1.0
        self.data = {}

    def load(self) -> dict:
        with self.lock:
            mtime = os.path.getmtime(self.path)
            if mtime != self.mtime:
                with open(self.path, "r", encoding="utf-8") as f:
                    self.data = json.load(f)
                self.mtime = mtime
            return self.data

    @property
    def tracks(self) -> list:
        return self.load().get("tracks", [])

    @property
    def by_id(self) -> dict:
        return {t["id"]: t for t in self.tracks}


class State:
    """Library / history sync state and listening rooms, persisted as one JSON file."""

    def __init__(self, path: str | None):
        self.path = path
        self.lock = threading.RLock()
        self.dirty = False
        self.items: dict = {}
        self.history: dict = {}
        self.rooms: dict = {}
        if path and os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                self.items = saved.get("items", {})
                self.history = saved.get("history", {})
                self.rooms = saved.get("rooms", {})
            except (OSError, ValueError):
                pass

    def save(self) -> None:
        if not self.path or not self.dirty:
            return
        with self.lock:
            payload = {"items": self.items, "history": self.history, "rooms": self.rooms}
            self.dirty = False
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, separators=(",", ":"))
        os.replace(tmp, self.path)

    def saver(self) -> None:
        while True:
            time.sleep(2.0)
            try:
                self.save()
            except OSError:
                pass

    # ------------------------------------------------------------------ sync
    def apply_mutation(self, m: dict) -> bool:
        action = m.get("action")
        p = m.get("payload") or {}
        ts = float(m.get("ts") or now_ms())
        items = self.items
        if action == "like":
            items[f"like:{p['trackId']}"] = {"id": f"like:{p['trackId']}", "kind": "like", "refId": p["trackId"], "addedAt": ts}
        elif action == "unlike":
            items.pop(f"like:{p['trackId']}", None)
        elif action in ("save-album", "save-playlist"):
            kind = action.split("-", 1)[1]
            items[f"{kind}:{p['refId']}"] = {"id": f"{kind}:{p['refId']}", "kind": kind, "refId": p["refId"], "addedAt": ts}
        elif action in ("unsave-album", "unsave-playlist"):
            items.pop(f"{action.split('-', 1)[1]}:{p['refId']}", None)
        elif action in ("playlist-create", "playlist-update", "playlist-add", "playlist-remove", "playlist-reorder"):
            pid = p.get("id")
            if not pid:
                return False
            cur = items.get(pid) or {"id": pid, "kind": "user-playlist", "title": "New playlist", "trackIds": [], "createdAt": ts}
            if p.get("title"):
                cur["title"] = p["title"]
            if isinstance(p.get("trackIds"), list):
                cur["trackIds"] = p["trackIds"]
            cur["updatedAt"] = ts
            items[pid] = cur
        elif action == "playlist-delete":
            items.pop(p.get("id"), None)
        elif action in ("download", "download-remove"):
            pass  # audio stays on the device that downloaded it
        else:
            return False
        return True

    def sync(self, body: dict) -> dict:
        applied = []
        with self.lock:
            for m in body.get("mutations") or []:
                try:
                    if self.apply_mutation(m):
                        applied.append(m.get("id"))
                except (KeyError, TypeError, ValueError):
                    continue
            for row in body.get("history") or []:
                if isinstance(row, dict) and row.get("id") and row.get("trackId"):
                    self.history[row["id"]] = row
            if len(self.history) > 5000:
                newest = sorted(self.history.values(), key=lambda r: r.get("ts", 0), reverse=True)[:5000]
                self.history = {r["id"]: r for r in newest}
            self.dirty = True
            items = sorted(self.items.values(), key=lambda i: i.get("addedAt", i.get("createdAt", 0)))
            history = sorted(self.history.values(), key=lambda r: r.get("ts", 0), reverse=True)[:500]
        return {"ok": True, "applied": applied, "items": items, "history": history, "serverTime": now_ms()}

    # ------------------------------------------------------------------ rooms
    def create_room(self, name: str, member_id: str, member_name: str) -> dict:
        with self.lock:
            code = "TIDE-%04d" % secrets.randbelow(10000)
            while code in self.rooms:
                code = "TIDE-%04d" % secrets.randbelow(10000)
            room = {
                "code": code,
                "name": name or "Listening room",
                "hostId": member_id,
                "createdAt": now_ms(),
                "seq": 1,
                "members": {member_id: {"name": member_name or "Listener", "joinedAt": now_ms()}},
                "state": {"trackId": None, "position": 0.0, "isPlaying": False, "queue": [], "updatedAt": now_ms()},
                "events": [{"seq": 1, "type": "join", "memberId": member_id, "payload": {"name": member_name or "Listener"}, "ts": now_ms()}],
            }
            self.rooms[code] = room
            self.dirty = True
            return room

    def join_room(self, code: str, member_id: str, member_name: str) -> dict | None:
        with self.lock:
            room = self.rooms.get(code)
            if not room:
                return None
            if member_id not in room["members"]:
                room["members"][member_id] = {"name": member_name or "Listener", "joinedAt": now_ms()}
            self._event(room, member_id, "join", {"name": member_name or "Listener"})
            self.dirty = True
            return room

    def _event(self, room: dict, member_id: str, kind: str, payload: dict) -> dict:
        room["seq"] += 1
        ev = {"seq": room["seq"], "type": kind, "memberId": member_id, "payload": payload, "ts": now_ms()}
        room["events"].append(ev)
        del room["events"][:-MAX_EVENTS]
        return ev

    def post_event(self, code: str, member_id: str, kind: str, payload: dict) -> dict | None:
        with self.lock:
            room = self.rooms.get(code)
            if not room or member_id not in room["members"]:
                return None
            if kind == "leave":
                room["members"].pop(member_id, None)
                self._event(room, member_id, "leave", {})
                if room["hostId"] == member_id and room["members"]:
                    room["hostId"] = next(iter(room["members"]))
                self.dirty = True
                return {"ok": True, "room": self._public(room)}
            if kind not in EVENT_TYPES:
                return None
            # Transport and replacing the queue are the host's; anyone may append a track or chat.
            host_only = kind in ("play", "pause", "seek") or (kind == "queue" and isinstance(payload.get("queue"), list))
            if host_only and member_id != room["hostId"]:
                return {"ok": False, "error": "only the host controls playback"}
            state = room["state"]
            if kind == "play":
                state.update({"trackId": payload.get("trackId"), "position": float(payload.get("position") or 0.0), "isPlaying": True, "updatedAt": now_ms()})
                if isinstance(payload.get("queue"), list):
                    state["queue"] = payload["queue"]
            elif kind == "pause":
                state.update({"position": float(payload.get("position") or 0.0), "isPlaying": False, "updatedAt": now_ms()})
            elif kind == "seek":
                state.update({"position": float(payload.get("position") or 0.0), "updatedAt": now_ms()})
            elif kind == "queue":
                if isinstance(payload.get("queue"), list):
                    state["queue"] = payload["queue"]
                elif payload.get("add"):
                    state["queue"] = state["queue"] + [payload["add"]]
                state["updatedAt"] = now_ms()
            ev = self._event(room, member_id, kind, payload)
            self.dirty = True
            return {"ok": True, "event": ev, "room": self._public(room)}

    @staticmethod
    def _public(room: dict) -> dict:
        return {"code": room["code"], "name": room["name"], "hostId": room["hostId"], "seq": room["seq"], "members": room["members"], "state": room["state"]}

    def poll(self, code: str, since: int) -> dict | None:
        with self.lock:
            room = self.rooms.get(code)
            if not room:
                return None
            events = [e for e in room["events"] if e["seq"] > since]
            return {"ok": True, "room": self._public(room), "events": events, "serverTime": now_ms()}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "AuraTides/" + VERSION
    catalog: Catalog
    state: State
    verbose = False

    # ------------------------------------------------------------------ plumbing
    def log_message(self, fmt: str, *args) -> None:
        if self.verbose:
            super().log_message(fmt, *args)

    def _send(self, status: int, payload: dict) -> None:
        body = b"" if status == 204 else json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > MAX_BODY:
            raise ValueError("request body too large")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._send(204, {})

    def _profile(self, body: dict) -> dict:
        return R.taste_profile(self.catalog.by_id, body.get("history") or [], body.get("likedIds") or [], float(body.get("nowMs") or now_ms()))

    # ------------------------------------------------------------------ routes
    def do_GET(self) -> None:  # noqa: N802
        url = urlparse(self.path)
        path = url.path.rstrip("/") or "/"
        query = parse_qs(url.query)
        try:
            if path == "/api/health":
                cat = self.catalog.load()
                self._send(200, {"ok": True, "version": VERSION, "engine": "python_tides.recommendation_engine", "catalog": {"tracks": len(cat.get("tracks", [])), "albums": len(cat.get("albums", []))}, "rooms": len(self.state.rooms), "serverTime": now_ms()})
            elif path == "/api/catalog":
                self._send(200, self.catalog.load())
            elif path == "/api/search":
                cat = self.catalog.load()
                filters = {}
                if query.get("genre"):
                    filters["genre"] = query["genre"][0]
                if query.get("explicitFree", ["0"])[0] in ("1", "true"):
                    filters["explicitFree"] = True
                limit = min(200, max(1, int(query.get("limit", ["60"])[0])))
                self._send(200, {"ok": True, **R.search(query.get("q", [""])[0], cat.get("tracks", []), cat.get("albums", []), cat.get("artists", []), cat.get("playlists", []), filters or None, limit)})
            elif path.startswith("/api/rooms/"):
                code = path.rsplit("/", 1)[-1].upper()
                since = int(query.get("since", ["0"])[0] or 0)
                room = self.state.poll(code, since)
                self._send(200 if room else 404, room or {"ok": False, "error": "room not found"})
            else:
                self._send(404, {"ok": False, "error": "not found"})
        except (ValueError, KeyError, TypeError) as err:
            self._send(400, {"ok": False, "error": str(err)})

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path.rstrip("/")
        try:
            body = self._body()
            cat = self.catalog.load()
            tracks = cat.get("tracks", [])
            if path == "/api/recommend":
                out = R.recommend(tracks, body.get("seedIds") or [], self._profile(body), min(100, max(1, int(body.get("k") or 12))), body.get("excludeIds") or [], body.get("steer"))
                self._send(200, {"ok": True, "recommendations": out})
            elif path == "/api/radio":
                out = R.radio(tracks, body.get("seed") or {}, self._profile(body), body.get("playedIds") or [], min(200, max(1, int(body.get("count") or 10))), body.get("steer"))
                self._send(200, {"ok": True, "picks": out})
            elif path == "/api/mixes":
                history = body.get("history") or []
                liked = body.get("likedIds") or []
                now = float(body.get("nowMs") or now_ms())
                profile = R.taste_profile(self.catalog.by_id, history, liked, now)
                played = [h.get("trackId") for h in history]
                day_seed = int(body.get("daySeed") or time.strftime("%Y%m%d", time.gmtime(now / 1000.0)))
                self._send(200, {"ok": True, "profile": profile, "dailyMixes": R.daily_mixes(tracks, profile, list(dict.fromkeys(liked + played)), day_seed), "discoverWeekly": R.discover_weekly(tracks, profile, played, day_seed), "repeatRewind": R.repeat_rewind(tracks, history, now)})
            elif path == "/api/explain":
                by_id = self.catalog.by_id
                nxt = by_id.get(body.get("nextId"))
                if not nxt:
                    self._send(404, {"ok": False, "error": "unknown track"})
                    return
                self._send(200, {"ok": True, **R.explain(nxt, by_id.get(body.get("prevId")), self._profile(body), body.get("because"))})
            elif path == "/api/sync":
                self._send(200, self.state.sync(body))
            elif path == "/api/rooms":
                room = self.state.create_room(str(body.get("name") or "Listening room")[:60], str(body.get("memberId") or ""), str(body.get("memberName") or "Listener")[:40])
                self._send(200, {"ok": True, "room": self.state._public(room)})
            elif path == "/api/rooms/join":
                room = self.state.join_room(str(body.get("code") or "").upper(), str(body.get("memberId") or ""), str(body.get("memberName") or "Listener")[:40])
                self._send(200 if room else 404, {"ok": bool(room), "room": self.state._public(room)} if room else {"ok": False, "error": "room not found"})
            elif path.startswith("/api/rooms/") and path.endswith("/events"):
                code = path.split("/")[3].upper()
                kind = str(body.get("type") or "")
                if kind == "chat":
                    body["payload"] = {"text": str((body.get("payload") or {}).get("text") or "")[:280]}
                out = self.state.post_event(code, str(body.get("memberId") or ""), kind, body.get("payload") or {})
                self._send(200 if out else 404, out or {"ok": False, "error": "room not found"})
            else:
                self._send(404, {"ok": False, "error": "not found"})
        except (ValueError, KeyError, TypeError) as err:
            self._send(400, {"ok": False, "error": str(err)})


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="AURA-TIDES API (stdlib only)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--catalog", default=os.environ.get("AURA_CATALOG", os.path.join(ROOT, "public", "catalog", "metadata.json")))
    parser.add_argument("--state", default=os.path.join(ROOT, ".cache", "aura-api-state.json"), help="JSON file for sync + rooms ('' = memory only)")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args(argv)

    Handler.catalog = Catalog(args.catalog)
    Handler.state = State(args.state or None)
    Handler.verbose = args.verbose
    if args.state:
        threading.Thread(target=Handler.state.saver, daemon=True).start()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"AURA-TIDES API {VERSION} on http://{args.host}:{args.port}  (catalog: {args.catalog})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        Handler.state.save()
    return 0


if __name__ == "__main__":
    sys.exit(main())
