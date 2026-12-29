"""Exercise the complete uncertain-pair branch without sending any photos or keys."""
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from unittest import TestCase, main
from unittest.mock import patch
import json
import sys

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "culling"))
import cull
import cull_edge_review as edge
import vision_review as vision


class TestVision(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        http = patch.object(vision, "HTTPSConnection")
        self.http = http.start()
        self.addCleanup(http.stop)
        self.response = self.http.return_value.getresponse.return_value
        self.response.status = 200

    def test_providers(self):
        for provider in ("openai", "claude"):
            for verdict in ("SAME", "UNSURE", "DIFFERENT"):
                if provider == "openai":
                    answer = {"status": "completed", "output": [{"type": "message", "content": [
                        {"type": "output_text", "text": verdict}]}]}
                else:
                    answer = {"stop_reason": "end_turn", "content": [{"type": "text", "text": verdict}]}
                self.response.read.return_value = json.dumps(answer).encode()
                self.assertEqual(vision.compare(provider, "secret", ["LEFT", "RIGHT"]), int(verdict == "SAME"))
                method, path, payload, headers = self.http.return_value.request.call_args.args
                self.assertEqual(method, "POST")
                self.assertEqual(path, "/v1/responses" if provider == "openai" else "/v1/messages")
                self.assertIn("LEFT", payload)
                self.assertIn("RIGHT", payload)
                self.assertNotIn("secret", payload)
                self.assertIn("secret", str(headers))

    def test_ephemeral_and_capped(self):
        cfg = {"aiReview": True, "aiProvider": "claude", "aiKey": "test-secret"}
        with patch.object(cull, "BATCHES", self.folder):
            batch = cull.create_batch(cfg)
        source = cull.read(batch / "source.json")
        self.assertNotIn("test-secret", str(source))
        pairs = [(str(i), str(i+20), "a", "b") for i in range(15)]
        image = Image.new("RGB", (800, 40))
        with patch.object(edge, "shortlist", return_value=pairs), \
             patch.object(edge, "region_matcher", return_value=lambda a, b: [image, image]), \
             patch.object(vision, "compare", return_value=1) as compare:
            groups, status = edge.edge_review(batch, [], [], source, Event(), lambda *a, **kw: None)
        self.assertEqual(compare.call_count, 12)
        self.assertEqual(len(groups), 12)
        self.assertEqual(status["checked"], 12)
        self.assertIn("Claude", groups[0]["reason"])
        self.assertIsNone(vision.take(batch))

    def test_provider_failure_and_no_overlap(self):
        cfg = {"aiReview": True, "aiProvider": "openai", "aiKey": "test-secret"}
        groups = [{"type": "Exact byte matches", "members": ["a", "b"]}]
        self.response.status = 401
        self.response.read.return_value = b"test-secret"
        with patch.object(edge, "shortlist", return_value=[("c","d","c","d")]), \
             patch.object(edge, "region_matcher") as region:
            region.return_value.return_value = None
            edge.edge_review(self.folder, [], groups, cfg, Event(), lambda *a, **kw: None)
            self.http.assert_not_called()
            region.return_value.return_value = [Image.new("RGB", (10, 10))] * 2
            actual, status = edge.edge_review(self.folder, [], groups, cfg, Event(), lambda *a, **kw: None)
        self.assertEqual(actual, groups)
        self.assertIn("401", status["message"])
        self.assertNotIn("test-secret", str(status))

    def test_missing_or_wrong_provider(self):
        for provider, key in [("openai", ""), ("openai", "sk-ant-secret"), ("invalid", "secret")]:
            with self.assertRaises(ValueError):
                vision.credentials({"aiProvider": provider, "aiKey": key, "aiReview": True})


if __name__ == "__main__":
    main()
