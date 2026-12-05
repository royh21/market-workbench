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
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import urlopen

LOCAL_CONNECTOR = Path(__file__).resolve().parents[1] / "data" / "bin" / "cloudflared"
HOST_PATTERN = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com\b")


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def collect_url(stream, urls):
    for line in stream:
        match = HOST_PATTERN.search(line)
        if match:
            urls.put(match[0])
        print(line, end="", file=sys.stderr, flush=True)
    urls.put(None)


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
    tunnel = subprocess.Popen(
        [executable, "tunnel", "--url", local],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    server = None
    try:
        urls = Queue()
        Thread(target=collect_url, args=(tunnel.stdout, urls), daemon=True).start()
        try:
            url = urls.get(timeout=45)
        except Empty:
            url = None
        if not url:
            parser.exit(1, "Cloudflare did not return a Quick Tunnel URL. See its output above.\n")
        code = secrets.token_urlsafe(18)
        environment = {
            **os.environ,
            "MARKET_WORKBENCH_DATA": str(args.data.resolve()),
            "MARKET_WORKBENCH_DRAWINGS": str((args.data / "drawings.json").resolve()),
            "MARKET_WORKBENCH_SIGNUP_CODE": code,
        }
        server = subprocess.Popen([
            sys.executable, "-m", "market.server", "--port", str(port),
            "--tunnel-host", urlsplit(url).hostname,
        ], env=environment)
        for _ in range(45):
            if server.poll() is not None or tunnel.poll() is not None:
                parser.exit(1, "Workbench or the tunnel stopped during startup.\n")
            try:
                with urlopen(url + "/api/account/session", timeout=2) as response:
                    if json.load(response).get("inviteRequired") is True:
                        break
            except (URLError, OSError, ValueError):
                pass
            try:
                server.wait(timeout=1)
            except subprocess.TimeoutExpired:
                continue
        else:
            parser.exit(1, "Could not verify the invitation screen through the public URL.\n")
        print(f"Workbench link: {url}\nInvitation code: {code}", flush=True)
        print("Stop sharing with Ctrl+C.", flush=True)
        while server.poll() is None and tunnel.poll() is None:
            try:
                server.wait(timeout=1)
            except subprocess.TimeoutExpired:
                continue
    except KeyboardInterrupt:
        pass
    finally:
        stop(tunnel)
        stop(server)


if __name__ == "__main__":
    main()
