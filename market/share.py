"""Run a separate, invitation-gated Workbench through a Quick Tunnel."""

import argparse
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
from pathlib import Path
from queue import Empty, Queue
from threading import Thread
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import urlopen

LOCAL_CONNECTOR = Path(__file__).resolve().parents[1] / "data" / "bin" / "cloudflared"
HOST_PATTERN = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com\b")


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def collect_url(stream, urls, log):
    announced = False
    try:
        for line in stream:
            log.write(line)
            match = HOST_PATTERN.search(line)
            if match and not announced:
                urls.put(match[0])
                announced = True
    finally:
        urls.put(None)


def wait_for_share(url, server, tunnel, timeout=90):
    deadline = monotonic() + timeout
    failure = "Cloudflare did not return the Workbench invitation screen."
    while monotonic() < deadline:
        if server.poll() is not None or tunnel.poll() is not None:
            return "Workbench or cloudflared exited during startup."
        try:
            with urlopen(url + "/api/account/session", timeout=4) as response:
                payload = json.load(response)
                if isinstance(payload, dict) and payload.get("inviteRequired") is True:
                    return None
        except HTTPError as error:
            failure = f"The tunnel returned HTTP {error.code}."
        except (URLError, OSError, ValueError) as error:
            failure = f"The tunnel did not respond successfully ({error})."
        try:
            server.wait(timeout=1)
        except subprocess.TimeoutExpired:
            continue
    return failure


def stop(process):
    if process and process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/shared"))
    args = parser.parse_args()
    executable = shutil.which("cloudflared") or shutil.which(str(LOCAL_CONNECTOR))
    if not executable:
        parser.exit(1, "Install cloudflared and place it on PATH before starting Workbench sharing.\n")

    try:
        port = free_port()
    except OSError as error:
        parser.exit(1, f"Could not open a local port: {error.strerror}. Run from your host terminal.\n")
    local = f"http://127.0.0.1:{port}"
    log_dir = args.data.resolve()
    log_dir.mkdir(parents=True, exist_ok=True)
    tunnel_path = log_dir / "cloudflared.log"
    server_path = log_dir / "server.log"

    def fail(message):
        parser.exit(1, f"{message} Logs: {tunnel_path} and {server_path}\n")

    tunnel = server = None
    reader = None
    with tunnel_path.open("w", buffering=1) as tunnel_log, server_path.open("w", buffering=1) as server_log:
        try:
            tunnel = subprocess.Popen(
                [executable, "tunnel", "--protocol", "http2", "--url", local],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
            )
            urls = Queue()
            reader = Thread(target=collect_url, args=(tunnel.stdout, urls, tunnel_log), daemon=True)
            reader.start()
            try:
                url = urls.get(timeout=60)
            except Empty:
                url = None
            if not url:
                fail("Cloudflare did not return a Quick Tunnel URL.")

            code = secrets.token_urlsafe(18)
            environment = {
                **os.environ,
                "MARKET_WORKBENCH_DATA": str(log_dir),
                "MARKET_WORKBENCH_DRAWINGS": str(log_dir / "drawings.json"),
                "MARKET_WORKBENCH_SIGNUP_CODE": code,
            }
            server = subprocess.Popen([
                sys.executable, "-m", "market.server", "--port", str(port),
                "--tunnel-host", urlsplit(url).hostname,
            ], env=environment, stdout=server_log, stderr=subprocess.STDOUT)
            failure = wait_for_share(url, server, tunnel)
            if failure:
                fail(failure)

            print(f"{url}/#invite={code}", flush=True)
            while server.poll() is None and tunnel.poll() is None:
                try:
                    server.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    continue
            fail("Workbench or cloudflared stopped. Sharing has ended.")
        except KeyboardInterrupt:
            pass
        finally:
            stop(tunnel)
            stop(server)
            if reader:
                reader.join(timeout=2)


if __name__ == "__main__":
    main()
