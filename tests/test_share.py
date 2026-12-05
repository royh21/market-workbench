import io
import subprocess
import unittest
from queue import Queue
from unittest.mock import Mock, patch
from urllib.error import HTTPError

from market.share import collect_url, wait_for_share


class ShareTests(unittest.TestCase):
    def test_extracts_one_url_and_retains_logs(self):
        url = "https://example-test.trycloudflare.com"
        details = f"starting cloudflared\n| {url} |\nINFO {url}\n"
        log = io.StringIO()
        events = Queue()
        collect_url(io.StringIO(details), events, log)
        self.assertEqual(events.get_nowait(), url)
        self.assertIsNone(events.get_nowait())
        self.assertEqual(log.getvalue(), details)

    def test_retries_before_exposing_url(self):
        server = Mock()
        server.poll.return_value = None
        server.wait.side_effect = subprocess.TimeoutExpired("server", 1)
        tunnel = Mock()
        tunnel.poll.return_value = None
        url = "https://example-test.trycloudflare.com"
        with patch("market.share.urlopen", side_effect=[
            HTTPError(url, 502, "Starting", None, None),
            io.StringIO('{"inviteRequired": true}'),
        ]) as probe:
            self.assertIsNone(wait_for_share(url, server, tunnel))
            self.assertEqual(probe.call_count, 2)
