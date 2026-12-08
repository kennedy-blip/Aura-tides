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

Storage.  Library sync and rooms are per sync key (`deviceId`, 16–64 characters — the app's
"sync key"): only devices that share a key share a library.  Three stores implement the same
surface:

* `SupabaseStore` — durable, used on Vercel: set `SUPABASE_URL` and
  `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`).  The schema is in
  `supabase/migrations/`.
* `State(path)` — one JSON file, the default for `npm run api` (`--state <file>`).
* `State(None)` — memory only (`--state ''`, the end-to-end tests).

On Vercel the same file is the serverless function behind `/api/*` (see `vercel.json`):
`handler` at the bottom is the entrypoint, the catalog ships inside the bundle, and the
filesystem is read-only, so without Supabase credentials state is memory only.
"""
import argparse
import http.client
import json
import os
import re
import secrets
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlparse, urlsplit

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from python_tides import recommendation_engine as R  # noqa: E402

VERSION = "1.0.0"
MAX_BODY = 1 << 20
MAX_EVENTS = 200
MAX_MEMBERS = 50
MAX_HISTORY = 5000
HISTORY_PAGE = 500
MAX_QUEUE = 500
ROOM_PREFIX = "TIDE-"
ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no I, O, 0 or 1
ROOM_CODE = re.compile(r"^[A-Z]{4}-[A-Z2-9]{6}$")
DEVICE_ID = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
MEMBER_ID = re.compile(r"^[A-Za-z0-9_:.-]{1,64}$")
EVENT_TYPES = ("play", "pause", "seek", "queue", "chat", "join", "leave")
ROOM_TTL = timedelta(days=7)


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


# ------------------------------------------------------------------ domain rules (shared by every store)
class StoreError(RuntimeError):
    """The durable store is unreachable, busy or refused the request."""

    def __init__(self, message: str, status: int = 503, public: str = "storage unavailable"):
        super().__init__(message)
        self.status = status
        self.public = public


class RoomDenied(Exception):
    """A guest tried to drive playback."""


class UnknownEvent(Exception):
    """Not a member, or an event type the rooms do not carry."""


def device_key(value) -> str:
    key = str(value or "")
    if not DEVICE_ID.match(key):
        raise ValueError("deviceId must be 16-64 characters (letters, digits, _ or -)")
    return key


def member_key(value) -> str:
    key = str(value or "")
    if not MEMBER_ID.match(key):
        raise ValueError("memberId is required")
    return key


def apply_mutation(items: dict, m: dict) -> bool:
    """Applies one queued library mutation to `items` in place; False = nothing to do."""
    action = m.get("action")
    p = m.get("payload") or {}
    ts = float(m.get("ts") or now_ms())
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


def apply_mutations(items: dict, mutations) -> list:
    applied = []
    for m in mutations or []:
        if not isinstance(m, dict):
            continue
        try:
            if apply_mutation(items, m):
                applied.append(m.get("id"))
        except (KeyError, TypeError, ValueError):
            continue
    return applied


def sorted_items(items: dict) -> list:
    return sorted(items.values(), key=lambda i: i.get("addedAt", i.get("createdAt", 0)))


def history_rows(rows) -> list:
    """Play-history rows a client may store: an id, a track and a numeric timestamp."""
    out = []
    for row in rows or []:
        ts = row.get("ts") if isinstance(row, dict) else None
        if isinstance(row, dict) and row.get("id") and row.get("trackId") and isinstance(ts, (int, float)) and not isinstance(ts, bool):
            out.append(row)
        if len(out) >= HISTORY_PAGE:
            break
    return out


def new_room_code() -> str:
    return ROOM_PREFIX + "".join(secrets.choice(ROOM_ALPHABET) for _ in range(6))


def new_room(name: str, host_id: str, host_name: str) -> dict:
    now = now_ms()
    return {
        "code": new_room_code(),
        "name": name or "Listening room",
        "hostId": host_id,
        "createdAt": now,
        "seq": 1,
        "members": {host_id: {"name": host_name or "Listener", "joinedAt": now}},
        "state": {"trackId": None, "position": 0.0, "isPlaying": False, "queue": [], "updatedAt": now},
        "events": [{"seq": 1, "type": "join", "memberId": host_id, "payload": {"name": host_name or "Listener"}, "ts": now}],
    }


def room_public(room: dict) -> dict:
    return {"code": room["code"], "name": room["name"], "hostId": room["hostId"], "seq": room["seq"], "members": room["members"], "state": room["state"]}


def room_append(room: dict, member_id: str, kind: str, payload: dict) -> dict:
    room["seq"] += 1
    ev = {"seq": room["seq"], "type": kind, "memberId": member_id, "payload": payload, "ts": now_ms()}
    room["events"].append(ev)
    del room["events"][:-MAX_EVENTS]
    return ev


def room_join(room: dict, member_id: str, member_name: str) -> dict:
    """Adds the member (idempotent) and appends a join event."""
    if member_id not in room["members"]:
        room["members"][member_id] = {"name": member_name or "Listener", "joinedAt": now_ms()}
    return room_append(room, member_id, "join", {"name": member_name or "Listener"})


def room_event(room: dict, member_id: str, kind: str, payload: dict) -> dict:
    """Applies one member event to `room` in place and returns the JSON body to send back."""
    if member_id not in room["members"]:
        raise UnknownEvent("not a member")
    payload = payload if isinstance(payload, dict) else {}
    if kind == "leave":
        room["members"].pop(member_id, None)
        ev = room_append(room, member_id, "leave", {})
        if room["hostId"] == member_id and room["members"]:
            room["hostId"] = next(iter(room["members"]))
        return {"ok": True, "event": ev, "room": room_public(room)}
    if kind not in EVENT_TYPES:
        raise UnknownEvent(kind)
    # Transport and replacing the queue are the host's; anyone may append a track or chat.
    host_only = kind in ("play", "pause", "seek") or (kind == "queue" and isinstance(payload.get("queue"), list))
    if host_only and member_id != room["hostId"]:
        raise RoomDenied("only the host controls playback")
    state = room["state"]
    if kind == "play":
        state.update({"trackId": payload.get("trackId"), "position": float(payload.get("position") or 0.0), "isPlaying": True, "updatedAt": now_ms()})
        if isinstance(payload.get("queue"), list):
            state["queue"] = [str(t)[:64] for t in payload["queue"][:MAX_QUEUE]]
    elif kind == "pause":
        state.update({"position": float(payload.get("position") or 0.0), "isPlaying": False, "updatedAt": now_ms()})
    elif kind == "seek":
        state.update({"position": float(payload.get("position") or 0.0), "updatedAt": now_ms()})
    elif kind == "queue":
        if isinstance(payload.get("queue"), list):
            state["queue"] = [str(t)[:64] for t in payload["queue"][:MAX_QUEUE]]
        elif payload.get("add"):
            state["queue"] = (state["queue"] + [str(payload["add"])[:64]])[-MAX_QUEUE:]
        state["updatedAt"] = now_ms()
    ev = room_append(room, member_id, kind, payload)
    return {"ok": True, "event": ev, "room": room_public(room)}


# ------------------------------------------------------------------ JSON file / memory store
class State:
    """Library / history sync state and listening rooms, persisted as one JSON file."""

    kind = "file"

    def __init__(self, path: str | None):
        self.path = path
        self.lock = threading.RLock()
        self.dirty = False
        self.libraries: dict = {}  # sync key -> {"items": {item id: item}}
        self.history: dict = {}  # sync key -> {row id: row}
        self.rooms: dict = {}
        if not path:
            self.kind = "memory"
        elif os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                self.libraries = saved.get("libraries", {})
                self.history = saved.get("history", {})
                self.rooms = saved.get("rooms", {})
            except (OSError, ValueError):
                pass

    def save(self) -> None:
        if not self.path or not self.dirty:
            return
        with self.lock:
            payload = {"libraries": self.libraries, "history": self.history, "rooms": self.rooms}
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
    def sync(self, body: dict) -> dict:
        device = device_key(body.get("deviceId"))
        with self.lock:
            items = self.libraries.setdefault(device, {"items": {}})["items"]
            applied = apply_mutations(items, body.get("mutations"))
            rows = self.history.setdefault(device, {})
            for row in history_rows(body.get("history")):
                rows[row["id"]] = row
            if len(rows) > MAX_HISTORY:
                newest = sorted(rows.values(), key=lambda r: r.get("ts", 0), reverse=True)[:MAX_HISTORY]
                self.history[device] = {r["id"]: r for r in newest}
                rows = self.history[device]
            self.dirty = True
            history = sorted(rows.values(), key=lambda r: r.get("ts", 0), reverse=True)[:HISTORY_PAGE]
            return {"ok": True, "applied": applied, "items": sorted_items(items), "history": history, "serverTime": now_ms()}

    # ------------------------------------------------------------------ rooms
    def room_count(self) -> int:
        return len(self.rooms)

    def create_room(self, name: str, member_id: str, member_name: str) -> dict:
        with self.lock:
            room = new_room(name, member_id, member_name)
            while room["code"] in self.rooms:
                room["code"] = new_room_code()
            self.rooms[room["code"]] = room
            self.dirty = True
            return room

    def join_room(self, code: str, member_id: str, member_name: str) -> dict | None:
        if not ROOM_CODE.match(code):
            return None
        with self.lock:
            room = self.rooms.get(code)
            if not room:
                return None
            if member_id not in room["members"] and len(room["members"]) >= MAX_MEMBERS:
                raise StoreError("room is full", status=409, public="room is full")
            room_join(room, member_id, member_name)
            self.dirty = True
            return room

    def post_event(self, code: str, member_id: str, kind: str, payload: dict) -> dict | None:
        if not ROOM_CODE.match(code):
            return None
        with self.lock:
            room = self.rooms.get(code)
            if not room:
                return None
            try:
                out = room_event(room, member_id, kind, payload)
            except RoomDenied as err:
                return {"ok": False, "error": str(err)}
            except UnknownEvent:
                return None
            self.dirty = True
            return out

    def poll(self, code: str, since: int) -> dict | None:
        if not ROOM_CODE.match(code):
            return None
        with self.lock:
            room = self.rooms.get(code)
            if not room:
                return None
            events = [e for e in room["events"] if e["seq"] > since]
            return {"ok": True, "room": room_public(room), "events": events, "serverTime": now_ms()}


# ------------------------------------------------------------------ Supabase store (PostgREST over http.client)
class Rest:
    """Minimal PostgREST client: one keep-alive connection per thread, one retry on a stale socket."""

    def __init__(self, url: str, key: str, timeout: float = 8.0):
        parts = urlsplit(url if "://" in url else "https://" + url)
        self.secure = parts.scheme != "http"
        self.host = parts.hostname or ""
        self.port = parts.port or (80 if not self.secure else 443)
        self.base = parts.path.rstrip("/") + "/rest/v1"
        self.key = key
        self.timeout = timeout
        self.local = threading.local()

    def _drop(self) -> None:
        conn = getattr(self.local, "conn", None)
        self.local.conn = None
        if conn is not None:
            try:
                conn.close()
            except OSError:
                pass

    def call(self, method: str, path: str, params: dict | None = None, body=None, prefer: str | None = None):
        """Returns (decoded JSON or None, response headers).  HTTP >= 400 raises StoreError."""
        target = self.base + path
        if params:
            target += "?" + "&".join(f"{quote(str(k), safe='*.:(),')}={quote(str(v), safe='*.:(),')}" for k, v in params.items())
        data = None if body is None else json.dumps(body, separators=(",", ":")).encode("utf-8")
        headers = {"apikey": self.key, "Authorization": "Bearer " + self.key, "Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if prefer:
            headers["Prefer"] = prefer
        last: Exception | None = None
        for _ in range(2):
            conn = getattr(self.local, "conn", None)
            if conn is None:
                conn = (http.client.HTTPSConnection if self.secure else http.client.HTTPConnection)(self.host, self.port, timeout=self.timeout)
                self.local.conn = conn
            try:
                conn.request(method, target, body=data, headers=headers)
                res = conn.getresponse()
                raw = res.read()
                status, head = res.status, {k.lower(): v for k, v in res.getheaders()}
                if res.will_close:
                    self._drop()
                break
            except (http.client.HTTPException, OSError) as err:
                last = err
                self._drop()
        else:
            raise StoreError(f"{method} {path}: {last}")
        if status >= 400:
            raise StoreError(f"{method} {path} -> {status}: {raw.decode('utf-8', 'replace')[:300]}", status=status)
        return (json.loads(raw) if raw else None), head


class SupabaseStore:
    """The same surface as `State`, durable in Supabase.

    Every write is optimistic: read the row, compute the change, write it only if nobody else
    moved the row's revision (`aura_libraries.revision`, `aura_rooms.seq`) in between; retry
    otherwise.  Two functions in the database keep history sync and room polling to one round
    trip each (`aura_sync_history`, `aura_poll_room`).
    """

    kind = "supabase"

    def __init__(self, url: str, key: str, timeout: float = 8.0):
        self.rest = Rest(url, key, timeout)

    # ------------------------------------------------------------------ sync
    def _library(self, device: str) -> dict | None:
        rows, _ = self.rest.call("GET", "/aura_libraries", {"device_id": f"eq.{device}", "select": "doc,revision", "limit": 1})
        return rows[0] if rows else None

    def _write_library(self, device: str, row: dict | None, items: dict) -> bool:
        doc = {"items": items}
        if row:
            out, _ = self.rest.call(
                "PATCH", "/aura_libraries", {"device_id": f"eq.{device}", "revision": f"eq.{row['revision']}"},
                body={"doc": doc, "revision": int(row["revision"]) + 1}, prefer="return=representation",
            )
            return bool(out)
        try:
            self.rest.call("POST", "/aura_libraries", body={"device_id": device, "doc": doc, "revision": 1}, prefer="return=minimal")
        except StoreError as err:
            if err.status == 409:
                return False
            raise
        return True

    def sync(self, body: dict) -> dict:
        device = device_key(body.get("deviceId"))
        mutations = body.get("mutations") if isinstance(body.get("mutations"), list) else []
        rows = history_rows(body.get("history"))
        for _ in range(6):
            row = self._library(device)
            items = dict(((row or {}).get("doc") or {}).get("items") or {})
            applied = apply_mutations(items, mutations)
            if not mutations and row:
                break  # nothing to write
            if self._write_library(device, row, items):
                break
        else:
            raise StoreError("library changed while syncing", status=409, public="library is busy, try again")
        history, _ = self.rest.call("POST", "/rpc/aura_sync_history", body={"p_device": device, "p_rows": rows})
        return {"ok": True, "applied": applied, "items": sorted_items(items), "history": history or [], "serverTime": now_ms()}

    # ------------------------------------------------------------------ rooms
    def room_count(self) -> int:
        _, head = self.rest.call("HEAD", "/aura_rooms", {"select": "code"}, prefer="count=exact")
        return int(head.get("content-range", "*/0").rsplit("/", 1)[-1] or 0)

    def _room(self, code: str) -> dict | None:
        rows, _ = self.rest.call("GET", "/aura_rooms", {"code": f"eq.{code}", "select": "code,name,host_id,seq,members,state", "limit": 1})
        if not rows:
            return None
        r = rows[0]
        return {"code": r["code"], "name": r["name"], "hostId": r["host_id"], "seq": int(r["seq"]), "members": r["members"] or {}, "state": r["state"] or {}, "events": []}

    def _save_room(self, room: dict, expected_seq: int) -> bool:
        out, _ = self.rest.call(
            "PATCH", "/aura_rooms", {"code": f"eq.{room['code']}", "seq": f"eq.{expected_seq}"},
            body={"name": room["name"], "host_id": room["hostId"], "seq": room["seq"], "members": room["members"], "state": room["state"]},
            prefer="return=representation",
        )
        return bool(out)

    def _event(self, code: str, ev: dict) -> None:
        try:
            self.rest.call(
                "POST", "/aura_room_events",
                body={"room_code": code, "seq": ev["seq"], "type": ev["type"], "member_id": ev["memberId"], "payload": ev["payload"], "ts": ev["ts"]},
                prefer="return=minimal",
            )
        except StoreError as err:
            if err.status != 409:  # 409: the event is already there (a retried request)
                raise

    def _sweep(self) -> None:
        """Best-effort cleanup of rooms nobody touched for a week (events cascade)."""
        cutoff = (datetime.now(timezone.utc) - ROOM_TTL).isoformat()
        try:
            self.rest.call("DELETE", "/aura_rooms", {"updated_at": f"lt.{cutoff}"}, prefer="return=minimal")
        except StoreError:
            pass

    def create_room(self, name: str, member_id: str, member_name: str) -> dict:
        if secrets.randbelow(8) == 0:
            self._sweep()
        for _ in range(8):
            room = new_room(name, member_id, member_name)
            try:
                self.rest.call(
                    "POST", "/aura_rooms",
                    body={"code": room["code"], "name": room["name"], "host_id": room["hostId"], "seq": room["seq"], "members": room["members"], "state": room["state"]},
                    prefer="return=minimal",
                )
            except StoreError as err:
                if err.status == 409:
                    continue
                raise
            self._event(room["code"], room["events"][0])
            return room
        raise StoreError("could not allocate a room code")

    def join_room(self, code: str, member_id: str, member_name: str) -> dict | None:
        if not ROOM_CODE.match(code):
            return None
        for _ in range(6):
            room = self._room(code)
            if not room:
                return None
            if member_id not in room["members"] and len(room["members"]) >= MAX_MEMBERS:
                raise StoreError("room is full", status=409, public="room is full")
            ev = room_join(room, member_id, member_name)
            if self._save_room(room, room["seq"] - 1):
                self._event(code, ev)
                return room
        raise StoreError("room changed while joining", status=409, public="room is busy, try again")

    def post_event(self, code: str, member_id: str, kind: str, payload: dict) -> dict | None:
        if not ROOM_CODE.match(code):
            return None
        for _ in range(6):
            room = self._room(code)
            if not room:
                return None
            try:
                out = room_event(room, member_id, kind, payload)
            except RoomDenied as err:
                return {"ok": False, "error": str(err)}
            except UnknownEvent:
                return None
            if self._save_room(room, room["seq"] - 1):
                if out.get("event"):
                    self._event(code, out["event"])
                if room["seq"] % 25 == 0:
                    self.rest.call("DELETE", "/aura_room_events", {"room_code": f"eq.{code}", "seq": f"lte.{room['seq'] - MAX_EVENTS}"}, prefer="return=minimal")
                return out
        raise StoreError("room changed while posting", status=409, public="room is busy, try again")

    def poll(self, code: str, since: int) -> dict | None:
        if not ROOM_CODE.match(code):
            return None
        out, _ = self.rest.call("POST", "/rpc/aura_poll_room", body={"p_code": code, "p_since": max(0, int(since))})
        return out if out and out.get("room") else None


def make_store() -> State | SupabaseStore:
    """The store used when the module is imported (Vercel): Supabase when configured."""
    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or os.environ.get("SUPABASE_SECRET_KEY")
    if url and key:
        return SupabaseStore(url, key)
    if os.environ.get("VERCEL"):
        return State(None)  # read-only, per-instance filesystem: nothing survives a cold start
    return State(os.environ.get("AURA_STATE") or os.path.join(ROOT, ".cache", "aura-api-state.json"))


# ------------------------------------------------------------------ HTTP
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "AuraTides/" + VERSION
    catalog: Catalog
    state: State | SupabaseStore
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
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        if not isinstance(body, dict):
            raise ValueError("request body must be a JSON object")
        return body

    def _fail(self, err: StoreError) -> None:
        print(f"[aura-tides] storage: {err}", file=sys.stderr, flush=True)
        self._send(err.status if err.status in (409, 503) else 503, {"ok": False, "error": err.public})

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._send(204, {})

    def _profile(self, body: dict) -> dict:
        return R.taste_profile(self.catalog.by_id, body.get("history") or [], body.get("likedIds") or [], float(body.get("nowMs") or now_ms()))

    def _target(self) -> str:
        """The request path, without the function's own `/api/aura_tides` prefix.

        Vercel rewrites `/api/*` to the function and the handler sees the original path; a proxy
        that passes the function path instead still routes correctly once the prefix is removed.
        """
        path = urlparse(self.path).path
        for prefix in ("/api/aura_tides.py", "/api/aura_tides", "/aura-api"):
            if path.startswith(prefix + "/"):
                return "/api" + path[len(prefix):]
        return path

    def _diag(self) -> dict:
        """TEMPORARY (diagnosis): what the function sees and which bundle it runs from."""
        import os.path
        here = os.path.dirname(os.path.abspath(__file__))
        return {"path": self.path, "boa": os.path.exists(os.path.join(here, "..", "boa-marker.txt"))}

    # ------------------------------------------------------------------ routes
    def do_GET(self) -> None:  # noqa: N802
        url = urlparse(self.path)
        path = self._target().rstrip("/") or "/"
        query = parse_qs(url.query)
        try:
            if path == "/api/health":
                cat = self.catalog.load()
                self._send(200, {"ok": True, "version": VERSION, "commit": os.environ.get("VERCEL_GIT_COMMIT_SHA", "")[:12], "engine": "python_tides.recommendation_engine", "catalog": {"tracks": len(cat.get("tracks", [])), "albums": len(cat.get("albums", []))}, "rooms": self.state.room_count(), "storage": self.state.kind, "serverTime": now_ms()})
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
                self._send(404, {"ok": False, "error": "not found", **self._diag()})
        except StoreError as err:
            self._fail(err)
        except (ValueError, KeyError, TypeError) as err:
            self._send(400, {"ok": False, "error": str(err)})

    def do_POST(self) -> None:  # noqa: N802
        path = self._target().rstrip("/")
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
                room = self.state.create_room(str(body.get("name") or "Listening room")[:60], member_key(body.get("memberId")), str(body.get("memberName") or "Listener")[:40])
                self._send(200, {"ok": True, "room": room_public(room)})
            elif path == "/api/rooms/join":
                room = self.state.join_room(str(body.get("code") or "").upper(), member_key(body.get("memberId")), str(body.get("memberName") or "Listener")[:40])
                self._send(200 if room else 404, {"ok": bool(room), "room": room_public(room)} if room else {"ok": False, "error": "room not found"})
            elif path.startswith("/api/rooms/") and path.endswith("/events"):
                code = path.split("/")[3].upper()
                kind = str(body.get("type") or "")
                if kind == "chat":
                    body["payload"] = {"text": str((body.get("payload") or {}).get("text") or "")[:280]}
                out = self.state.post_event(code, str(body.get("memberId") or ""), kind, body.get("payload") or {})
                self._send(200 if out else 404, out or {"ok": False, "error": "room not found"})
            else:
                self._send(404, {"ok": False, "error": "not found", **self._diag()})
        except StoreError as err:
            self._fail(err)
        except (ValueError, KeyError, TypeError) as err:
            self._send(400, {"ok": False, "error": str(err)})


def configure() -> None:
    """Import-time defaults — what the Vercel function runs with; `main()` overrides them."""
    Handler.catalog = Catalog(os.environ.get("AURA_CATALOG") or os.path.join(ROOT, "public", "catalog", "metadata.json"))
    Handler.state = make_store()
    Handler.verbose = False


configure()
handler = Handler  # the name Vercel's Python runtime loads for `/api/aura_tides`


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="AURA-TIDES API (stdlib only)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--catalog", default=os.environ.get("AURA_CATALOG", os.path.join(ROOT, "public", "catalog", "metadata.json")))
    parser.add_argument("--state", default=os.path.join(ROOT, ".cache", "aura-api-state.json"), help="JSON file for sync + rooms ('' = memory only)")
    parser.add_argument("--supabase", action="store_true", help="durable state in Supabase (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args(argv)

    Handler.catalog = Catalog(args.catalog)
    Handler.state = make_store() if args.supabase else State(args.state or None)
    Handler.verbose = args.verbose
    if isinstance(Handler.state, State) and args.state:
        threading.Thread(target=Handler.state.saver, daemon=True).start()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"AURA-TIDES API {VERSION} on http://{args.host}:{args.port}  (catalog: {args.catalog}, state: {Handler.state.kind})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if isinstance(Handler.state, State):
            Handler.state.save()
    return 0


if __name__ == "__main__":
    sys.exit(main())
