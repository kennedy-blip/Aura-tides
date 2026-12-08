"""The stdlib API server: engine parity through HTTP, sync mutations, listening rooms, stores."""
import http.client
import json
import os
import re
import socket
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from api import aura_tides as A
from python_tides import recommendation_engine as R

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
DEVICE = "dev-1-0123456789abcdef"
OTHER = "dev-2-0123456789abcdef"


def serve(state):
    A.Handler.catalog = A.Catalog(os.path.join(ROOT, "public", "catalog", "metadata.json"))
    A.Handler.state = state
    server = ThreadingHTTPServer(("127.0.0.1", 0), A.Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def call(port, method, path, body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.status, json.loads(res.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = serve(A.State(None))
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def call(self, method, path, body=None):
        return call(self.port, method, path, body)

    def test_preflight_answers_the_android_app_origin(self):
        # The APK runs on https://localhost and sends `content-type: application/json` on every
        # call, so each request is preceded by a CORS preflight.
        for path, wanted in (("/api/health", "Content-Type"), ("/api/proxy?kind=audio&url=https%3A%2F%2Fexample.com%2Fa.mp3", "Range")):
            conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            try:
                conn.request("OPTIONS", path, headers={
                    "Origin": "https://localhost",
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": wanted.lower(),
                })
                res = conn.getresponse()
                headers = {k.lower(): v for k, v in res.getheaders()}
                body = res.read()
            finally:
                conn.close()
            self.assertEqual(res.status, 204, path)
            self.assertEqual(body, b"")
            self.assertEqual(headers["access-control-allow-origin"], "*")
            self.assertIn(wanted, headers["access-control-allow-headers"])
            self.assertIn("GET", headers["access-control-allow-methods"])

    def test_health_and_catalog(self):
        status, health = self.call("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])
        self.assertEqual(health["catalog"]["tracks"], 24)
        self.assertEqual(health["storage"], "memory")
        self.assertEqual(health["version"], A.VERSION)
        status, catalog = self.call("GET", "/api/catalog")
        self.assertEqual(status, 200)
        self.assertEqual(len(catalog["tracks"]), 24)
        self.assertEqual(len(catalog["playlists"]), 4)

    def test_function_path_prefix_is_stripped(self):
        # Behind a proxy that passes the function's own path instead of the original request path.
        status, health = self.call("GET", "/api/aura_tides/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])
        status, out = self.call("POST", "/api/aura_tides.py/recommend", {"seedIds": ["t03"], "k": 3, "excludeIds": ["t03"], "history": [], "likedIds": [], "nowMs": 1796600000000.0})
        self.assertEqual(status, 200)
        self.assertEqual(len(out["recommendations"]), 3)
        status, out = self.call("GET", "/api/aura_tides")
        self.assertEqual(status, 404)
        self.assertFalse(out["ok"])

    def test_recommend_matches_the_engine(self):
        body = {"seedIds": ["t03"], "k": 6, "excludeIds": ["t03"], "history": [{"trackId": "t07", "ts": 1796600000000.0, "msPlayed": 40000.0}], "likedIds": ["t07"], "nowMs": 1796600000000.0}
        status, out = self.call("POST", "/api/recommend", body)
        self.assertEqual(status, 200)
        tracks = A.Handler.catalog.tracks
        profile = R.taste_profile(A.Handler.catalog.by_id, body["history"], body["likedIds"], body["nowMs"])
        self.assertEqual(out["recommendations"], R.recommend(tracks, body["seedIds"], profile, 6, body["excludeIds"], None))

    def test_radio_and_mixes_match_the_engine(self):
        body = {"seed": {"type": "artist", "id": "ar-mira-voss"}, "count": 8, "playedIds": ["t03"], "history": [], "likedIds": [], "nowMs": 1796600000000.0}
        status, out = self.call("POST", "/api/radio", body)
        self.assertEqual(status, 200)
        profile = R.taste_profile(A.Handler.catalog.by_id, [], [], body["nowMs"])
        self.assertEqual(out["picks"], R.radio(A.Handler.catalog.tracks, body["seed"], profile, body["playedIds"], 8, None))
        status, mixes = self.call("POST", "/api/mixes", {"history": [{"trackId": "t03", "ts": 1796600000000.0 - 5 * R.DAY_MS, "msPlayed": 40000.0}, {"trackId": "t03", "ts": 1796600000000.0 - 10 * R.DAY_MS, "msPlayed": 40000.0}], "likedIds": ["t03"], "nowMs": 1796600000000.0, "daySeed": 20261208})
        self.assertEqual(status, 200)
        self.assertGreaterEqual(len(mixes["dailyMixes"]), 3)
        self.assertEqual(mixes["repeatRewind"][0]["id"], "t03")
        self.assertEqual(mixes["repeatRewind"][0]["plays"], 2)

    def test_search_and_explain(self):
        status, out = self.call("GET", "/api/search?" + urllib.parse.urlencode({"q": "sodim lights"}))
        self.assertEqual(status, 200)
        self.assertEqual(out["tracks"][0]["id"], "t07")
        status, out = self.call("GET", "/api/search?" + urllib.parse.urlencode({"q": "tide", "genre": "Ambient"}))
        self.assertEqual(status, 200)
        by_id = A.Handler.catalog.by_id
        self.assertTrue(out["tracks"] and all(by_id[t["id"]]["genre"] == "Ambient" for t in out["tracks"]))
        status, out = self.call("POST", "/api/explain", {"nextId": "t07", "prevId": "t03", "because": "Neon Undertow", "history": [], "likedIds": [], "nowMs": 1796600000000.0})
        self.assertEqual(status, 200)
        self.assertTrue(out["headline"].startswith("Up next: "))
        self.assertIn("because you liked Neon Undertow", out["reason"])
        status, _ = self.call("POST", "/api/explain", {"nextId": "nope"})
        self.assertEqual(status, 404)

    def test_sync_applies_mutations_once(self):
        mutations = [
            {"id": "s1", "action": "like", "payload": {"trackId": "t03"}, "ts": 1000.0},
            {"id": "s2", "action": "playlist-create", "payload": {"id": "playlist-x", "title": "Road trip", "trackIds": ["t03"]}, "ts": 1001.0},
            {"id": "s3", "action": "download", "payload": {"trackId": "t03", "tier": "lossless", "bytes": 10}, "ts": 1002.0},
            {"id": "s4", "action": "nonsense", "payload": {}, "ts": 1003.0},
        ]
        status, out = call(self.port, "POST", "/api/sync", {"deviceId": DEVICE, "mutations": mutations, "history": [{"id": "h1", "trackId": "t03", "ts": 5.0, "msPlayed": 1000.0, "completed": False}]})
        self.assertEqual(status, 200)
        self.assertEqual(out["applied"], ["s1", "s2", "s3"])
        ids = {i["id"] for i in out["items"]}
        self.assertEqual(ids, {"like:t03", "playlist-x"})
        self.assertEqual(out["history"][0]["id"], "h1")
        # replaying the same batch is idempotent; an unlike removes the like
        _, out = self.call("POST", "/api/sync", {"deviceId": DEVICE, "mutations": mutations})
        self.assertEqual({i["id"] for i in out["items"]}, {"like:t03", "playlist-x"})
        _, out = self.call("POST", "/api/sync", {"deviceId": DEVICE, "mutations": [{"id": "s5", "action": "unlike", "payload": {"trackId": "t03"}, "ts": 2000.0}]})
        self.assertEqual({i["id"] for i in out["items"]}, {"playlist-x"})

    def test_sync_is_per_sync_key(self):
        status, mine = self.call("POST", "/api/sync", {"deviceId": "sync-key-aaaaaaaaaaaa", "mutations": [{"id": "a1", "action": "like", "payload": {"trackId": "t11"}, "ts": 1.0}], "history": [{"id": "ha", "trackId": "t11", "ts": 1.0}]})
        self.assertEqual(status, 200)
        self.assertEqual([i["id"] for i in mine["items"]], ["like:t11"])
        _, theirs = self.call("POST", "/api/sync", {"deviceId": "sync-key-bbbbbbbbbbbb", "mutations": [], "history": []})
        self.assertEqual(theirs["items"], [])
        self.assertEqual(theirs["history"], [])
        # a missing or guessable key is refused
        self.assertEqual(self.call("POST", "/api/sync", {"mutations": []})[0], 400)
        self.assertEqual(self.call("POST", "/api/sync", {"deviceId": "short", "mutations": []})[0], 400)
        self.assertEqual(self.call("POST", "/api/sync", {"deviceId": "x" * 65, "mutations": []})[0], 400)

    def test_rooms_follow_the_host(self):
        status, created = self.call("POST", "/api/rooms", {"name": "Late night", "memberId": "host", "memberName": "Mira"})
        self.assertEqual(status, 200)
        code = created["room"]["code"]
        self.assertRegex(code, r"^TIDE-[A-Z2-9]{6}$")
        self.assertEqual(created["room"]["hostId"], "host")
        status, joined = self.call("POST", "/api/rooms/join", {"code": code.lower(), "memberId": "guest", "memberName": "Nyx"})
        self.assertEqual(status, 200)
        self.assertEqual(set(joined["room"]["members"]), {"host", "guest"})
        self.assertEqual(self.call("POST", "/api/rooms/join", {"code": "TIDE-0000", "memberId": "x"})[0], 404)

        seq = joined["room"]["seq"]
        status, played = self.call("POST", f"/api/rooms/{code}/events", {"memberId": "host", "type": "play", "payload": {"trackId": "t03", "position": 8.5, "queue": ["t03", "t07"]}})
        self.assertEqual(status, 200)
        self.assertTrue(played["room"]["state"]["isPlaying"])
        # a guest may chat and add to the queue, but not drive playback
        status, denied = self.call("POST", f"/api/rooms/{code}/events", {"memberId": "guest", "type": "pause", "payload": {"position": 9.0}})
        self.assertEqual(status, 200)
        self.assertFalse(denied["ok"])
        self.call("POST", f"/api/rooms/{code}/events", {"memberId": "guest", "type": "chat", "payload": {"text": "love this one"}})
        self.call("POST", f"/api/rooms/{code}/events", {"memberId": "guest", "type": "queue", "payload": {"add": "t11"}})
        status, polled = self.call("GET", f"/api/rooms/{code}?since={seq}")
        self.assertEqual(status, 200)
        self.assertEqual([e["type"] for e in polled["events"]], ["play", "chat", "queue"])
        self.assertEqual(polled["room"]["state"]["queue"], ["t03", "t07", "t11"])
        self.assertTrue(polled["room"]["state"]["isPlaying"])
        # the host leaves: the guest is promoted
        self.call("POST", f"/api/rooms/{code}/events", {"memberId": "host", "type": "leave", "payload": {}})
        _, polled = self.call("GET", f"/api/rooms/{code}?since=0")
        self.assertEqual(polled["room"]["hostId"], "guest")
        self.assertEqual(set(polled["room"]["members"]), {"guest"})
        self.assertEqual(self.call("GET", "/api/rooms/TIDE-9999")[0], 404)
        # outsiders cannot post; unknown event types are refused
        self.assertEqual(self.call("POST", f"/api/rooms/{code}/events", {"memberId": "outsider", "type": "chat", "payload": {"text": "hi"}})[0], 404)
        self.assertEqual(self.call("POST", f"/api/rooms/{code}/events", {"memberId": "guest", "type": "nonsense", "payload": {}})[0], 404)

    def test_room_needs_a_member_and_has_a_capacity(self):
        self.assertEqual(self.call("POST", "/api/rooms", {"name": "No host"})[0], 400)
        self.assertEqual(self.call("POST", "/api/rooms/join", {"code": "TIDE-ABCDEF"})[0], 400)
        _, created = self.call("POST", "/api/rooms", {"name": "Full", "memberId": "host", "memberName": "Mira"})
        code = created["room"]["code"]
        for i in range(A.MAX_MEMBERS - 1):
            self.assertEqual(self.call("POST", "/api/rooms/join", {"code": code, "memberId": f"guest-{i}", "memberName": "Nyx"})[0], 200)
        status, full = self.call("POST", "/api/rooms/join", {"code": code, "memberId": "one-too-many"})
        self.assertEqual(status, 409)
        self.assertEqual(full["error"], "room is full")
        # members may still come back
        self.assertEqual(self.call("POST", "/api/rooms/join", {"code": code, "memberId": "guest-0"})[0], 200)

    def test_bad_requests(self):
        self.assertEqual(self.call("GET", "/api/nope")[0], 404)
        self.assertEqual(self.call("POST", "/api/nope", {})[0], 404)
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}/api/recommend", data=b"{not json", method="POST", headers={"Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req, timeout=10)
        self.assertEqual(ctx.exception.code, 400)


class FakeRest:
    """In-memory stand-in for PostgREST: the rows and status codes the store relies on."""

    def __init__(self):
        self.libraries = {}  # device -> {"doc": ..., "revision": int}
        self.history = {}  # device -> {row id: row}
        self.rooms = {}  # code -> row
        self.events = {}  # code -> {seq: event row}
        self.calls = []
        self.before = None  # hook: called as before(method, path, params, body) -> None

    @staticmethod
    def _eq(value):
        return value.split(".", 1)[1]

    def call(self, method, path, params=None, body=None, prefer=None):
        params = params or {}
        self.calls.append((method, path, params, body))
        if self.before:
            self.before(method, path, params, body)
        if method == "GET" and path == "/aura_libraries":
            row = self.libraries.get(self._eq(params["device_id"]))
            return ([{"doc": row["doc"], "revision": row["revision"]}] if row else []), {}
        if method == "PATCH" and path == "/aura_libraries":
            device = self._eq(params["device_id"])
            row = self.libraries.get(device)
            if not row or row["revision"] != int(self._eq(params["revision"])):
                return [], {}
            row.update(body)
            return [dict(row)], {}
        if method == "POST" and path == "/aura_libraries":
            if body["device_id"] in self.libraries:
                raise A.StoreError("duplicate key", status=409)
            self.libraries[body["device_id"]] = {"doc": body["doc"], "revision": body["revision"]}
            return None, {}
        if method == "POST" and path == "/rpc/aura_sync_history":
            rows = self.history.setdefault(body["p_device"], {})
            for row in body["p_rows"]:
                rows[row["id"]] = row
            newest = sorted(rows.values(), key=lambda r: r["ts"], reverse=True)[: A.HISTORY_PAGE]
            return newest, {}
        if method == "HEAD" and path == "/aura_rooms":
            return None, {"content-range": f"*/{len(self.rooms)}"}
        if method == "GET" and path == "/aura_rooms":
            row = self.rooms.get(self._eq(params["code"]))
            return ([dict(row)] if row else []), {}
        if method == "PATCH" and path == "/aura_rooms":
            code = self._eq(params["code"])
            row = self.rooms.get(code)
            if not row or row["seq"] != int(self._eq(params["seq"])):
                return [], {}
            row.update(body)
            return [dict(row)], {}
        if method == "POST" and path == "/aura_rooms":
            if body["code"] in self.rooms:
                raise A.StoreError("duplicate key", status=409)
            self.rooms[body["code"]] = dict(body)
            return None, {}
        if method == "POST" and path == "/aura_room_events":
            events = self.events.setdefault(body["room_code"], {})
            if body["seq"] in events:
                raise A.StoreError("duplicate key", status=409)
            events[body["seq"]] = dict(body)
            return None, {}
        if method == "DELETE" and path == "/aura_room_events":
            events = self.events.get(self._eq(params["room_code"]), {})
            for seq in [s for s in events if s <= int(self._eq(params["seq"]))]:
                del events[seq]
            return None, {}
        if method == "DELETE" and path == "/aura_rooms":
            return None, {}
        if method == "POST" and path == "/rpc/aura_poll_room":
            row = self.rooms.get(body["p_code"])
            room = None if not row else {"code": row["code"], "name": row["name"], "hostId": row["host_id"], "seq": row["seq"], "members": row["members"], "state": row["state"]}
            events = [
                {"seq": e["seq"], "type": e["type"], "memberId": e["member_id"], "payload": e["payload"], "ts": e["ts"]}
                for e in sorted(self.events.get(body["p_code"], {}).values(), key=lambda e: e["seq"])
                if e["seq"] > body["p_since"]
            ]
            return {"ok": True, "room": room, "events": events, "serverTime": 1.0}, {}
        raise AssertionError(f"unexpected call {method} {path}")


class SupabaseStoreTest(unittest.TestCase):
    def setUp(self):
        self.rest = FakeRest()
        self.store = A.SupabaseStore("https://example.supabase.co", "secret")
        self.store.rest = self.rest

    def test_sync_round_trip_and_isolation(self):
        out = self.store.sync({"deviceId": DEVICE, "mutations": [{"id": "s1", "action": "like", "payload": {"trackId": "t03"}, "ts": 1.0}], "history": [{"id": "h1", "trackId": "t03", "ts": 5.0}]})
        self.assertEqual(out["applied"], ["s1"])
        self.assertEqual([i["id"] for i in out["items"]], ["like:t03"])
        self.assertEqual([h["id"] for h in out["history"]], ["h1"])
        again = self.store.sync({"deviceId": DEVICE, "mutations": [], "history": [{"id": "h2", "trackId": "t07", "ts": 9.0}]})
        self.assertEqual(again["applied"], [])
        self.assertEqual([h["id"] for h in again["history"]], ["h2", "h1"])
        other = self.store.sync({"deviceId": OTHER, "mutations": [], "history": []})
        self.assertEqual(other["items"], [])
        self.assertEqual(other["history"], [])
        self.assertEqual(self.rest.libraries[DEVICE]["revision"], 1)

    def test_sync_retries_when_another_device_wins_the_race(self):
        self.store.sync({"deviceId": DEVICE, "mutations": [{"id": "s1", "action": "like", "payload": {"trackId": "t03"}, "ts": 1.0}]})
        raced = {"done": False}

        def before(method, path, params, body):
            if method == "PATCH" and path == "/aura_libraries" and not raced["done"]:
                raced["done"] = True
                self.rest.libraries[DEVICE]["revision"] += 1  # somebody else wrote in between

        self.rest.before = before
        out = self.store.sync({"deviceId": DEVICE, "mutations": [{"id": "s2", "action": "like", "payload": {"trackId": "t07"}, "ts": 2.0}]})
        self.assertTrue(raced["done"])
        self.assertEqual({i["id"] for i in out["items"]}, {"like:t03", "like:t07"})
        self.assertEqual(self.rest.libraries[DEVICE]["revision"], 3)

    def test_sync_gives_up_after_a_losing_streak(self):
        def before(method, path, params, body):
            if method == "PATCH" and path == "/aura_libraries":
                self.rest.libraries[DEVICE]["revision"] += 1

        self.rest.before = before
        self.store.sync({"deviceId": DEVICE, "mutations": []})
        self.rest.before = before
        with self.assertRaises(A.StoreError) as ctx:
            self.store.sync({"deviceId": DEVICE, "mutations": [{"id": "s1", "action": "like", "payload": {"trackId": "t03"}, "ts": 1.0}]})
        self.assertEqual(ctx.exception.status, 409)
        with self.assertRaises(ValueError):
            self.store.sync({"deviceId": "nope", "mutations": []})

    def test_rooms_create_join_post_poll(self):
        room = self.store.create_room("Late night", "host", "Mira")
        code = room["code"]
        self.assertRegex(code, r"^TIDE-[A-Z2-9]{6}$")
        self.assertEqual(self.store.room_count(), 1)
        joined = self.store.join_room(code, "guest", "Nyx")
        self.assertEqual(set(joined["members"]), {"host", "guest"})
        self.assertIsNone(self.store.join_room("TIDE-0000", "guest", "Nyx"))
        self.assertIsNone(self.store.join_room("TIDE-ZZZZZZ", "guest", "Nyx"))
        seq = joined["seq"]
        out = self.store.post_event(code, "host", "play", {"trackId": "t03", "position": 8.5, "queue": ["t03", "t07"]})
        self.assertTrue(out["room"]["state"]["isPlaying"])
        denied = self.store.post_event(code, "guest", "pause", {"position": 9.0})
        self.assertEqual(denied, {"ok": False, "error": "only the host controls playback"})
        self.store.post_event(code, "guest", "chat", {"text": "love this one"})
        self.store.post_event(code, "guest", "queue", {"add": "t11"})
        self.assertIsNone(self.store.post_event(code, "outsider", "chat", {"text": "hi"}))
        self.assertIsNone(self.store.post_event(code, "guest", "nonsense", {}))
        polled = self.store.poll(code, seq)
        self.assertEqual([e["type"] for e in polled["events"]], ["play", "chat", "queue"])
        self.assertEqual(polled["room"]["state"]["queue"], ["t03", "t07", "t11"])
        self.assertEqual(self.store.poll(code, polled["room"]["seq"])["events"], [])
        self.assertIsNone(self.store.poll("TIDE-ZZZZZZ", 0))
        left = self.store.post_event(code, "host", "leave", {})
        self.assertEqual(left["room"]["hostId"], "guest")
        self.assertEqual(set(left["room"]["members"]), {"guest"})
        self.assertEqual([e["type"] for e in self.store.poll(code, 0)["events"]], ["join", "join", "play", "chat", "queue", "leave"])

    def test_room_writes_retry_on_a_conflict(self):
        room = self.store.create_room("Busy", "host", "Mira")
        code = room["code"]
        raced = {"done": False}

        def before(method, path, params, body):
            if method == "PATCH" and path == "/aura_rooms" and not raced["done"]:
                raced["done"] = True
                self.rest.rooms[code]["seq"] += 1  # another member posted first

        self.rest.before = before
        out = self.store.post_event(code, "host", "chat", {"text": "hello"})
        self.assertTrue(raced["done"])
        self.assertEqual(out["ok"], True)
        self.assertEqual(self.rest.rooms[code]["seq"], out["event"]["seq"])
        self.assertIn(out["event"]["seq"], self.rest.events[code])

    def test_room_capacity(self):
        room = self.store.create_room("Full", "host", "Mira")
        for i in range(A.MAX_MEMBERS - 1):
            self.store.join_room(room["code"], f"guest-{i}", "Nyx")
        with self.assertRaises(A.StoreError) as ctx:
            self.store.join_room(room["code"], "one-too-many", "Nyx")
        self.assertEqual(ctx.exception.public, "room is full")

    def test_events_are_trimmed(self):
        room = self.store.create_room("Long", "host", "Mira")
        for i in range(A.MAX_EVENTS + 60):
            self.store.post_event(room["code"], "host", "chat", {"text": f"m{i}"})
        kept = self.rest.events[room["code"]]
        self.assertLessEqual(len(kept), A.MAX_EVENTS + 25)  # trimmed every 25th event
        self.assertEqual(max(kept), self.rest.rooms[room["code"]]["seq"])
        self.assertGreater(min(kept), 1)


class StorageFailureTest(unittest.TestCase):
    """A store that is down answers 503 with a generic message, never a stack trace."""

    class Down:
        kind = "supabase"

        def room_count(self):
            raise A.StoreError("connection refused to db.example:5432")

        def sync(self, body):
            raise A.StoreError("connection refused to db.example:5432")

        def poll(self, code, since):
            raise A.StoreError("connection refused to db.example:5432")

    @classmethod
    def setUpClass(cls):
        cls.server = serve(cls.Down())
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_storage_errors_are_generic(self):
        for method, path, body in (("GET", "/api/health", None), ("POST", "/api/sync", {"deviceId": DEVICE}), ("GET", "/api/rooms/TIDE-ABCDEF", None)):
            status, out = call(self.port, method, path, body)
            self.assertEqual(status, 503)
            self.assertEqual(out, {"ok": False, "error": "storage unavailable"})


class RestTest(unittest.TestCase):
    """The PostgREST client: headers, query encoding, keep-alive, retries and errors."""

    class Stub(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        seen = []
        connections = 0

        def setup(self):
            super().setup()
            # A running number per connection (id() is reused once a closed socket is collected).
            type(self).connections += 1
            self.conn_no = type(self).connections

        def log_message(self, fmt, *args):
            pass

        def _record(self):
            self.seen.append({"method": self.command, "path": self.path, "apikey": self.headers.get("apikey"), "authorization": self.headers.get("Authorization"), "prefer": self.headers.get("Prefer"), "body": self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode("utf-8"), "conn": self.conn_no})

        def _reply(self, status, payload, extra=None):
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(raw)

        def do_GET(self):
            self._record()
            self._reply(200, {"ok": True, "path": self.path})

        def do_POST(self):
            self._record()
            self._reply(201, [{"id": 1}])

        def do_HEAD(self):
            self._record()
            self._reply(200, {}, {"Content-Range": "0-0/7"})

    @classmethod
    def setUpClass(cls):
        cls.Stub.seen = []
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), cls.Stub)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.rest = A.Rest(f"http://127.0.0.1:{cls.server.server_address[1]}", "secret-key")

    @classmethod
    def tearDownClass(cls):
        cls.rest._drop()
        cls.server.shutdown()
        cls.server.server_close()

    def test_requests_carry_the_key_and_reuse_the_connection(self):
        out, _ = self.rest.call("GET", "/aura_rooms", {"code": "eq.TIDE-ABCDEF", "select": "code,name", "limit": 1})
        self.assertEqual(out["ok"], True)
        self.assertEqual(out["path"], "/rest/v1/aura_rooms?code=eq.TIDE-ABCDEF&select=code,name&limit=1")
        out, _ = self.rest.call("POST", "/rpc/aura_poll_room", body={"p_code": "TIDE-ABCDEF", "p_since": 0}, prefer="return=representation")
        self.assertEqual(out, [{"id": 1}])
        seen = self.Stub.seen
        self.assertEqual([s["method"] for s in seen[-2:]], ["GET", "POST"])
        self.assertTrue(all(s["apikey"] == "secret-key" and s["authorization"] == "Bearer secret-key" for s in seen[-2:]))
        self.assertEqual(seen[-1]["prefer"], "return=representation")
        self.assertEqual(json.loads(seen[-1]["body"]), {"p_code": "TIDE-ABCDEF", "p_since": 0})
        self.assertEqual(seen[-2]["conn"], seen[-1]["conn"], "the second request reused the keep-alive connection")

    def test_head_count_and_stale_socket_retry(self):
        out, head = self.rest.call("HEAD", "/aura_rooms", {"select": "code"}, prefer="count=exact")
        self.assertIsNone(out)
        self.assertEqual(head["content-range"], "0-0/7")
        self.rest.local.conn.close()  # what a server-side idle timeout looks like
        out, _ = self.rest.call("GET", "/aura_rooms", {"select": "code"})
        self.assertTrue(out["ok"])
        self.assertNotEqual(self.Stub.seen[-2]["conn"], self.Stub.seen[-1]["conn"])

    def test_http_errors_become_store_errors(self):
        class Boom(self.Stub):
            def do_GET(self):
                self._record()
                self._reply(500, {"code": "XX000", "message": "boom"})

        server = ThreadingHTTPServer(("127.0.0.1", 0), Boom)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            rest = A.Rest(f"http://127.0.0.1:{server.server_address[1]}", "k")
            with self.assertRaises(A.StoreError) as ctx:
                rest.call("GET", "/aura_rooms")
            self.assertEqual(ctx.exception.status, 500)
            self.assertIn("boom", str(ctx.exception))
            rest._drop()
            server.shutdown()
            server.server_close()
            with self.assertRaises(A.StoreError):
                rest.call("GET", "/aura_rooms")
        finally:
            server.server_close()


AUDIO_BYTES = A.PROXY_CHUNK + 12345


class Upstream(BaseHTTPRequestHandler):
    """A stand-in for ccMixter / a podcast host: byte ranges, a feed, and a few bad citizens."""

    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path == "/audio.mp3":
            start, end = 0, AUDIO_BYTES - 1
            rng = self.headers.get("Range")
            if rng:
                m = re.match(r"bytes=(\d+)-(\d*)", rng)
                start = int(m.group(1))
                end = min(int(m.group(2)) if m.group(2) else AUDIO_BYTES - 1, AUDIO_BYTES - 1)
            body = bytes((i % 251 for i in range(start, end + 1)))
            self.send_response(206 if rng else 200)
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Content-Length", str(len(body)))
            if rng:
                self.send_header("Content-Range", f"bytes {start}-{end}/{AUDIO_BYTES}")
            self.end_headers()
            self.wfile.write(body)
        elif path == "/norange.mp3":
            body = b"x" * (A.PROXY_CHUNK + 10)
            self.send_response(200)
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/feed.xml":
            body = b"<rss><channel><title>Feed</title></channel></rss>"
            self.send_response(200)
            self.send_header("Content-Type", "text/xml; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/large.xml":
            # What a real publisher's feed weighs: 400 episodes came to 1.5 MB.
            body = b"<rss>" + b"a" * 1_500_000 + b"</rss>"
            self.send_response(200)
            self.send_header("Content-Type", "application/rss+xml")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/big.xml":
            body = b"<rss>" + b"a" * A.PROXY_FEED_MAX + b"</rss>"
            self.send_response(200)
            self.send_header("Content-Type", "application/xml")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/logo.png":
            body = b"\x89PNG\r\n\x1a\nlogo"
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/big.png":
            body = b"\x89PNG" + b"x" * A.PROXY_IMAGE_MAX
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/vector.svg":
            body = b"<svg xmlns='http://www.w3.org/2000/svg'/>"
            self.send_response(200)
            self.send_header("Content-Type", "image/svg+xml")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/page.html":
            body = b"<html><body>not a feed</body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "http://example.com/elsewhere")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif path == "/redirect-private":
            self.send_response(302)
            self.send_header("Location", "https://169.254.169.254/latest/meta-data/")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif path == "/fold-type.mp3":
            body = b"0123456789"
            self.send_response(206)
            self.send_header("Content-Type", "audio/mpeg\r\n X-Injected: 1")
            self.send_header("Content-Range", "bytes 0-9/10")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/fold-range.mp3":
            body = b"0123456789"
            self.send_response(206)
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Content-Range", "bytes 0-9/10\r\n X-Evil: 1")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            body = b"missing"
            self.send_response(404)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)


class ProxyTest(unittest.TestCase):
    """`/api/proxy`: public https upstreams only, one content type per kind, capped responses."""

    @classmethod
    def setUpClass(cls):
        cls.upstream = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        threading.Thread(target=cls.upstream.serve_forever, daemon=True).start()
        cls.uport = cls.upstream.server_address[1]
        os.environ["AURA_PROXY_ALLOW_LOOPBACK"] = "1"
        cls.server = serve(A.State(None))
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.upstream.shutdown()
        cls.upstream.server_close()
        os.environ.pop("AURA_PROXY_ALLOW_LOOPBACK", None)
        A._proxy_hits.clear()

    def raw(self, kind, url, rng=None):
        path = "/api/proxy?" + urllib.parse.urlencode({"kind": kind, "url": url})
        headers = {"Range": rng} if rng else {}
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        try:
            conn.request("GET", path, headers=headers)
            res = conn.getresponse()
            return res.status, {k.lower(): v for k, v in res.getheaders()}, res.read()
        finally:
            conn.close()

    def up(self, path):
        return f"http://127.0.0.1:{self.uport}{path}"

    def test_audio_travels_in_capped_byte_ranges(self):
        status, headers, body = self.raw("audio", self.up("/audio.mp3"), "bytes=0-")
        self.assertEqual(status, 206)
        self.assertEqual(len(body), A.PROXY_CHUNK)
        self.assertEqual(headers["content-range"], f"bytes 0-{A.PROXY_CHUNK - 1}/{AUDIO_BYTES}")
        self.assertEqual(headers["content-type"], "audio/mpeg")
        self.assertEqual(headers["accept-ranges"], "bytes")
        self.assertEqual(headers["access-control-allow-origin"], "*")
        self.assertIn("Content-Range", headers["access-control-expose-headers"])
        self.assertEqual(body[0], 0)
        self.assertEqual(body[1], 1)

        status, headers, body = self.raw("audio", self.up("/audio.mp3"), f"bytes={AUDIO_BYTES - A.PROXY_CHUNK - 100}-")
        self.assertEqual(status, 206)
        self.assertEqual(headers["content-range"], f"bytes {AUDIO_BYTES - A.PROXY_CHUNK - 100}-{AUDIO_BYTES - 101}/{AUDIO_BYTES}")
        self.assertEqual(body[0], (AUDIO_BYTES - A.PROXY_CHUNK - 100) % 251)

        # An oversized range is clamped to one chunk; no Range header starts at zero.
        status, headers, body = self.raw("audio", self.up("/audio.mp3"), "bytes=10-999999999")
        self.assertEqual(status, 206)
        self.assertEqual(headers["content-range"], f"bytes 10-{10 + A.PROXY_CHUNK - 1}/{AUDIO_BYTES}")
        status, headers, body = self.raw("audio", self.up("/audio.mp3"))
        self.assertEqual(status, 206)
        self.assertEqual(len(body), A.PROXY_CHUNK)

        # The last chunk ends at the file size, and the bytes are the upstream's.
        status, headers, body = self.raw("audio", self.up("/audio.mp3"), f"bytes={AUDIO_BYTES - 100}-")
        self.assertEqual(status, 206)
        self.assertEqual(len(body), 100)
        self.assertEqual(body[0], (AUDIO_BYTES - 100) % 251)

    def test_feed_is_relayed_and_typed(self):
        status, headers, body = self.raw("feed", self.up("/feed.xml"))
        self.assertEqual(status, 200)
        self.assertEqual(body, b"<rss><channel><title>Feed</title></channel></rss>")
        self.assertTrue(headers["content-type"].startswith("text/xml"))
        self.assertEqual(headers["x-aura-proxy"], "1")
        self.assertEqual(headers["x-content-type-options"], "nosniff")

    def test_a_feed_of_several_megabytes_is_relayed(self):
        # A publisher's feed is routinely past a megabyte: it must not be refused for its size.
        status, headers, body = self.raw("feed", self.up("/large.xml"))
        self.assertEqual(status, 200)
        self.assertEqual(len(body), 1_500_000 + 11)
        self.assertEqual(headers["content-type"], "application/rss+xml")

    def test_a_station_logo_is_relayed_or_replaced_by_the_apps_tile(self):
        status, headers, body = self.raw("image", self.up("/logo.png"))
        self.assertEqual(status, 200)
        self.assertEqual(body, b"\x89PNG\r\n\x1a\nlogo")
        self.assertEqual(headers["content-type"], "image/png")
        self.assertIn("max-age=86400", headers["cache-control"])
        self.assertNotIn("x-aura-image", headers)

        # Anything that is not a small raster image comes back as the tile, with a 200: a dead
        # station icon must not put a failed request in the page.
        for url in (self.up("/missing.png"), self.up("/page.html"), self.up("/vector.svg"), self.up("/big.png"), "http://example.com/logo.png", "https://10.0.0.5/logo.png"):
            status, headers, body = self.raw("image", url)
            self.assertEqual(status, 200, url)
            self.assertEqual(headers["content-type"], "image/svg+xml", url)
            self.assertEqual(headers["x-aura-image"], "fallback", url)
            self.assertEqual(body, A.FALLBACK_IMAGE, url)

    def test_wrong_content_type_size_and_upstream_errors(self):
        status, _, body = self.raw("feed", self.up("/page.html"))
        self.assertEqual(status, 415)
        status, _, body = self.raw("audio", self.up("/norange.mp3"))
        self.assertEqual(status, 502)
        self.assertIn(b"ignores byte ranges", body)
        status, _, body = self.raw("feed", self.up("/big.xml"))
        self.assertEqual(status, 502)
        self.assertIn(b"too large", body)
        status, _, body = self.raw("audio", self.up("/missing.mp3"))
        self.assertEqual(status, 404)
        status, _, body = self.raw("audio", self.up("/redirect"))
        self.assertEqual(status, 400, "a redirect to plain http is refused")
        self.assertIn(b"https", body)

    def test_only_public_https_upstreams(self):
        status, _, body = self.raw("audio", "http://example.com/a.mp3")
        self.assertEqual(status, 400)
        status, _, body = self.raw("audio", "https://user:pw@example.com/a.mp3")
        self.assertEqual(status, 400)
        status, _, body = self.raw("audio", "https://example.com:8443/a.mp3")
        self.assertEqual(status, 400)
        status, _, body = self.raw("audio", "https://example.com/a.mp3", "bytes=abc")
        self.assertEqual(status, 400)
        status, _, body = self.raw("video", self.up("/audio.mp3"))
        self.assertEqual(status, 400)
        status, _, body = self.raw("audio", "")
        self.assertEqual(status, 400)
        status, _, body = self.raw("json", "https://example.com/api")
        self.assertEqual(status, 403, "only ccMixter's API is relayed as JSON")
        status, _, body = self.raw("audio", self.up("/audio.mp3"), "bytes=5-1")
        self.assertEqual(status, 416)

        os.environ.pop("AURA_PROXY_ALLOW_LOOPBACK", None)
        try:
            for url in ("https://127.0.0.1/a.mp3", "https://localhost/a.mp3", "https://10.0.0.5/a.mp3", "https://169.254.169.254/latest/meta-data", "https://[::1]/a.mp3"):
                status, _, body = self.raw("audio", url)
                self.assertEqual(status, 403, url)
        finally:
            os.environ["AURA_PROXY_ALLOW_LOOPBACK"] = "1"

    def raw_bytes(self, kind, url, rng=None):
        """The whole response as bytes, headers included."""
        path = "/api/proxy?" + urllib.parse.urlencode({"kind": kind, "url": url})
        request = f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n" + (f"Range: {rng}\r\n" if rng else "") + "\r\n"
        chunks = []
        with socket.create_connection(("127.0.0.1", self.port), timeout=20) as sock:
            sock.sendall(request.encode())
            while True:
                data = sock.recv(65536)
                if not data:
                    break
                chunks.append(data)
        return b"".join(chunks)

    def test_upstream_headers_are_never_echoed_verbatim(self):
        raw = self.raw_bytes("audio", self.up("/fold-type.mp3"), "bytes=0-9")
        self.assertTrue(raw.startswith(b"HTTP/1.1 415 "), raw[:40])
        self.assertNotIn(b"X-Injected", raw)
        raw = self.raw_bytes("audio", self.up("/fold-range.mp3"), "bytes=0-9")
        self.assertTrue(raw.startswith(b"HTTP/1.1 502 "), raw[:40])
        self.assertNotIn(b"X-Evil", raw)
        self.assertEqual(A.clean_media_type("audio/mpeg; charset=binary"), "audio/mpeg")
        self.assertEqual(A.clean_media_type("audio/mpeg\r\n X: 1"), "")
        self.assertEqual(A.clean_media_type("not a type"), "")
        self.assertEqual(A.clean_content_range("bytes 0-1023/8461164"), "bytes 0-1023/8461164")
        self.assertEqual(A.clean_content_range("bytes 0-9/10\r\n X: 1"), "")
        self.assertEqual(A.clean_content_range("items 0-9/10"), "")

    def test_a_redirect_cannot_reach_a_private_address(self):
        status, _, body = self.raw("audio", self.up("/redirect-private"))
        self.assertEqual(status, 403)
        with self.assertRaises(A.ProxyError) as ctx:
            A.resolve_public("127.0.0.1")
        self.assertEqual(ctx.exception.status, 403)
        with self.assertRaises(A.ProxyError) as ctx:
            A.resolve_public("no-such-host.invalid")
        self.assertEqual(ctx.exception.status, 502)
        handler = A._PinnedHTTPSHandler()
        with self.assertRaises(A.ProxyError) as ctx:  # refused before any socket is opened
            handler.https_open(urllib.request.Request("https://10.1.2.3/a.mp3"))
        self.assertEqual(ctx.exception.status, 403)

    def test_rate_limit_is_per_address(self):
        A._proxy_hits.clear()
        try:
            self.assertTrue(all(A.proxy_allowed("test-address") for _ in range(A.PROXY_RATE[0])))
            self.assertFalse(A.proxy_allowed("test-address"))
            self.assertTrue(A.proxy_allowed("another-address"))
        finally:
            A._proxy_hits.clear()

    def test_range_parsing(self):
        self.assertEqual(A.proxy_range(None), f"bytes=0-{A.PROXY_CHUNK - 1}")
        self.assertEqual(A.proxy_range("bytes=0-"), f"bytes=0-{A.PROXY_CHUNK - 1}")
        self.assertEqual(A.proxy_range("bytes=1048576-"), f"bytes=1048576-{1048576 + A.PROXY_CHUNK - 1}")
        self.assertEqual(A.proxy_range("bytes=-5000"), "bytes=-5000")
        self.assertEqual(A.proxy_range("bytes=-99999999"), f"bytes=-{A.PROXY_CHUNK}")
        for bad in ("bytes=abc", "bytes=-", "items=0-5", "bytes=0-1-2"):
            with self.assertRaises(A.ProxyError):
                A.proxy_range(bad)

    def test_world_tracks_sync_as_small_metadata(self):
        items = {}
        track = {"id": "ov-1", "title": "Song", "artist": "A", "files": {"lossy": {"src": "https://h/s.mp3", "via": "direct"}}}
        self.assertTrue(A.apply_mutation(items, {"action": "world-save", "payload": {"trackId": "ov-1", "track": track}, "ts": 5}))
        self.assertEqual(items["world:ov-1"]["kind"], "world")
        self.assertEqual(items["world:ov-1"]["track"]["title"], "Song")
        self.assertEqual(items["world:ov-1"]["addedAt"], 5)
        self.assertFalse(A.apply_mutation(items, {"action": "world-save", "payload": {"trackId": "ov-2", "track": {"id": "ov-2"}}}))
        self.assertFalse(A.apply_mutation(items, {"action": "world-save", "payload": {"trackId": "ov-3", "track": {"id": "ov-3", "title": "x" * 500}}}))
        self.assertFalse(A.apply_mutation(items, {"action": "world-save", "payload": {"trackId": "ov-4", "track": {"id": "ov-4", "title": "ok", "blob": "y" * 9000}}}))
        self.assertFalse(A.apply_mutation(items, {"action": "world-save", "payload": {"trackId": "ov-5"}}))
        self.assertEqual(len(items), 1)
        status, out = call(self.port, "POST", "/api/sync", {"deviceId": DEVICE, "mutations": [{"id": "m1", "action": "world-save", "payload": {"trackId": "ov-9", "track": {"id": "ov-9", "title": "Synced"}}, "ts": 7}], "history": []})
        self.assertEqual(status, 200)
        self.assertEqual(out["applied"], ["m1"])
        self.assertEqual([i["kind"] for i in out["items"]], ["world"])
        self.assertEqual(out["items"][0]["track"]["title"], "Synced")


if __name__ == "__main__":
    unittest.main()
