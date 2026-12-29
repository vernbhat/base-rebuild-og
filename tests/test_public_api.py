import json
import threading
import unittest
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from render_api import PublicApiHandler


class PublicApiBoundaryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), PublicApiHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base_url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)

    def test_public_api_has_health_but_no_device_or_build_routes(self):
        with urlopen(f"{self.base_url}/healthz", timeout=3) as response:
            self.assertEqual(response.status, 200)
            self.assertTrue(json.loads(response.read())["ok"])
        for path in ("/api/phone/status", "/api/build", "/api/phone/pair"):
            with self.subTest(path=path):
                with self.assertRaises(HTTPError) as err:
                    urlopen(f"{self.base_url}{path}", timeout=3)
                self.assertEqual(err.exception.code, 404)
                err.exception.close()

    def test_goofy_api_rejects_non_slug_input_before_upstream_fetch(self):
        request = Request(
            f"{self.base_url}/api/goofy",
            data=json.dumps({"url": "http://127.0.0.1/private"}).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(HTTPError) as err:
            urlopen(request, timeout=3)
        self.assertEqual(err.exception.code, 400)
        err.exception.close()


if __name__ == "__main__":
    unittest.main()
