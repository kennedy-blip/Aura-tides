"""The stdlib API server: engine parity through HTTP, sync mutations, listening rooms."""
import json
import os
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import ThreadingHTTPServer

from api import aura_tides as A
from python_tides import recommendation_engine as R

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        A.Handler.catalog = A.Catalog(os.path.join(ROOT, "public", "catalog", "metadata.json"))
        A.Handler.state = A.State(None)
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), A.Handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def call(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return res.status, json.loads(res.read().decode("utf-8") or "{}")
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_health_and_catalog(self):
        status, health = self.call("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])
        self.assertEqual(health["catalog"]["tracks"], 24)
        status, catalog = self.call("GET", "/api/catalog")
        self.assertEqual(status, 200)
        self.assertEqual(len(catalog["tracks"]), 24)
        self.assertEqual(len(catalog["playlists"]), 4)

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
        status, out = self.call("POST", "/api/sync", {"deviceId": "dev-1", "mutations": mutations, "history": [{"id": "h1", "trackId": "t03", "ts": 5.0, "msPlayed": 1000.0, "completed": False}]})
        self.assertEqual(status, 200)
        self.assertEqual(out["applied"], ["s1", "s2", "s3"])
        ids = {i["id"] for i in out["items"]}
        self.assertEqual(ids, {"like:t03", "playlist-x"})
        self.assertEqual(out["history"][0]["id"], "h1")
        # replaying the same batch is idempotent; an unlike removes the like
        _, out = self.call("POST", "/api/sync", {"deviceId": "dev-1", "mutations": mutations})
        self.assertEqual({i["id"] for i in out["items"]}, {"like:t03", "playlist-x"})
        _, out = self.call("POST", "/api/sync", {"deviceId": "dev-1", "mutations": [{"id": "s5", "action": "unlike", "payload": {"trackId": "t03"}, "ts": 2000.0}]})
        self.assertEqual({i["id"] for i in out["items"]}, {"playlist-x"})

    def test_rooms_follow_the_host(self):
        status, created = self.call("POST", "/api/rooms", {"name": "Late night", "memberId": "host", "memberName": "Mira"})
        self.assertEqual(status, 200)
        code = created["room"]["code"]
        self.assertRegex(code, r"^TIDE-\d{4}$")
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

    def test_bad_requests(self):
        self.assertEqual(self.call("GET", "/api/nope")[0], 404)
        self.assertEqual(self.call("POST", "/api/nope", {})[0], 404)
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}/api/recommend", data=b"{not json", method="POST", headers={"Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req, timeout=10)
        self.assertEqual(ctx.exception.code, 400)


if __name__ == "__main__":
    unittest.main()
