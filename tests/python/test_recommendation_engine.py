"""The Python recommendation engine must reproduce its golden vectors bit for bit."""
import json
import os
import unittest

from python_tides import recommendation_engine as R

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
GOLDEN = os.path.join(ROOT, "public", "catalog", "recommendation_golden.json")


class RecommendationGoldenTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(GOLDEN, "r", encoding="utf-8") as f:
            cls.golden = json.load(f)

    def test_golden_vectors_are_reproduced_exactly(self):
        fresh = R.golden_vectors()
        self.assertEqual(json.dumps(fresh["expected"], sort_keys=True),
                         json.dumps(self.golden["expected"], sort_keys=True))

    def test_profile_is_recency_weighted(self):
        tracks, _, _, _ = R._golden_tracks()
        by_id = {t["id"]: t for t in tracks}
        now = 1796600000000.0
        old = R.taste_profile(by_id, [{"trackId": "g02", "ts": now - 400 * R.DAY_MS, "msPlayed": 60000.0},
                                      {"trackId": "g03", "ts": now, "msPlayed": 60000.0}], [], now)
        new = R.taste_profile(by_id, [{"trackId": "g02", "ts": now, "msPlayed": 60000.0},
                                      {"trackId": "g03", "ts": now - 400 * R.DAY_MS, "msPlayed": 60000.0}], [], now)
        # energy: g02 = 0.70, g03 = 0.85 — the recent play pulls the profile towards its track
        self.assertGreater(old["target"][0], 0.775)
        self.assertLess(new["target"][0], 0.775)

    def test_steering_moves_only_the_named_dimensions(self):
        base = {"target": [0.5] * 8, "weights": [1.0] * 8}
        chill = R.steered_target(base, "chill")
        self.assertAlmostEqual(chill[0], 0.15)
        self.assertAlmostEqual(chill[2], 0.55)
        self.assertAlmostEqual(chill[3], 0.5)

    def test_search_tolerates_a_typo_and_ranks_exact_first(self):
        tracks, albums, artists, playlists = R._golden_tracks()
        res = R.search("sodim lights", tracks, albums, artists, playlists)
        self.assertEqual(res["tracks"][0]["id"], "g03")
        self.assertEqual(R.search("", tracks, albums, artists, playlists)["tracks"], [])

    def test_radio_recycles_without_repeating(self):
        tracks, _, _, _ = R._golden_tracks()
        profile = R.taste_profile({t["id"]: t for t in tracks}, [], [], 0.0)
        picks = R.radio(tracks, {"type": "track", "id": "g03"}, profile, [], 14)
        self.assertEqual(len(picks), 14)
        self.assertEqual(len({p["id"] for p in picks[:len(tracks)]}), len(tracks))
        self.assertEqual([p["cycle"] for p in picks[:len(tracks)]], [0] * len(tracks))
        self.assertEqual([p["cycle"] for p in picks[len(tracks):]], [1, 2])


if __name__ == "__main__":
    unittest.main()
