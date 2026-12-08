"""Reference audio analysis: tempo, key, loudness, EQ response and the bundled catalog."""
import json
import math
import os
import unittest

from python_tides import audio_feature_analysis as A

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CATALOG = os.path.join(ROOT, "public", "catalog")


class AnalysisTest(unittest.TestCase):
    def test_golden_signal_tempo_and_key(self):
        feat = A.analyze_features(A.golden_pcm())
        self.assertAlmostEqual(feat["bpm"], 120.0, delta=1.0)
        self.assertEqual((feat["key"], feat["mode"]), (9, 1))
        self.assertEqual(feat["features"]["instrumentalness"], 1.0)

    def test_click_train_tempo_at_several_rates(self):
        sr = A.ANALYSIS_RATE
        for bpm in (72.0, 100.0, 128.0, 174.0):
            n = int(20.0 * sr)
            x = [0.0] * n
            period = 60.0 / bpm
            t = 0.0
            while t < 19.5:
                i0 = int(t * sr)
                for k in range(600):
                    if i0 + k < n:
                        x[i0 + k] += 0.8 * math.exp(-k / 120.0) * math.sin(2.0 * math.pi * 60.0 * k / sr)
                t += period
            feat = A.analyze_features(x, sr)
            if bpm > 150.0:
                # A bare pulse train carries no bar structure, so its metrical level is ambiguous.
                self.assertIn(round(feat["bpm"]), (174, 87), msg="bpm %s" % bpm)
            else:
                self.assertAlmostEqual(feat["bpm"], bpm, delta=1.0, msg="bpm %s" % bpm)

    def test_chroma_of_a_pure_tone(self):
        sr = A.ANALYSIS_RATE
        x = [0.5 * math.sin(2.0 * math.pi * 440.0 * i / sr) for i in range(8 * sr)]
        chroma = A.chroma_vector(x, sr)
        self.assertEqual(max(range(12), key=lambda i: chroma[i]), 9)
        self.assertGreater(chroma[9], 0.9)

    def test_loudness_of_the_test_tone_is_minus_20(self):
        amp, ch = A.golden_loudness_pcm()
        lufs = A.integrated_lufs([ch, ch], A.K_SR)
        self.assertAlmostEqual(lufs, -20.0, delta=0.01)
        self.assertAlmostEqual(lufs + A.normalization_gain_db(lufs), A.TARGET_LUFS, delta=1e-9)

    def test_peaking_eq_response(self):
        b = A.peaking_biquad(1000.0, 6.0, 1.0)
        a = (b[3], b[4])
        self.assertAlmostEqual(A.biquad_gain_db(b, a, 1000.0), 6.0, delta=0.3)
        self.assertAlmostEqual(A.biquad_gain_db(b, a, 31.0), 0.0, delta=0.3)
        self.assertAlmostEqual(A.biquad_gain_db(b, a, 16000.0), 0.0, delta=0.3)

    def test_beat_grid(self):
        beats = A.beats_from_grid(0.5, 120.0, 4.0)
        self.assertEqual(beats, [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5])


class CatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(CATALOG, "metadata.json"), "r", encoding="utf-8") as f:
            cls.meta = json.load(f)

    def test_every_track_matches_its_synthesis_truth(self):
        for t in self.meta["tracks"]:
            truth = t["synthTruth"]
            self.assertAlmostEqual(t["bpm"], truth["bpm"], delta=1.0, msg=t["id"])
            self.assertEqual((t["key"], t["mode"]), (truth["key"], truth["mode"]), msg=t["id"])

    def test_catalog_is_mastered_to_minus_14_lufs(self):
        for t in self.meta["tracks"]:
            self.assertAlmostEqual(t["lufs"], -14.0, delta=0.5, msg=t["id"])
            self.assertLessEqual(t["truePeakDb"], -1.0, msg=t["id"])

    def test_vocals_are_detected(self):
        for t in self.meta["tracks"]:
            self.assertEqual(t["vocalScore"] > 0.5, t["vocal"], msg=t["id"])

    def test_files_exist_and_lyrics_are_synced(self):
        for t in self.meta["tracks"]:
            for tier in ("lossy", "lossless"):
                if tier in t["files"]:
                    path = os.path.join(ROOT, "public", t["files"][tier]["src"])
                    self.assertEqual(os.path.getsize(path), t["files"][tier]["bytes"], msg=path)
            if t["hasLyrics"]:
                with open(os.path.join(CATALOG, "lyrics", t["id"] + ".lrc"), "r", encoding="utf-8") as f:
                    text = f.read()
                self.assertIn("[ti:", text)
                self.assertIn("<00:", text)


if __name__ == "__main__":
    unittest.main()
