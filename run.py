"""VOX — offline voice AI for your PC.

    git clone <repo> && cd ai_voice_chat
    pip install -r requirements.txt
    python run.py        → opens http://localhost:8000
"""
from __future__ import annotations

import argparse
import socket
import sys
import threading
import time
import webbrowser

import uvicorn

from server.config import HOST, PORT
from server.app import app

BANNER = """
╔══════════════════════════════════════════════════╗
║  VOX_  ·  OFFLINE VOICE AI                       ║
║  OPEN →  http://localhost:{port:<5}                ║
║  stop  →  Ctrl+C                                 ║
╚══════════════════════════════════════════════════╝
"""


def port_free(port: int, host: str = "0.0.0.0") -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind((host, port))
            return True
        except OSError:
            return False


def pick_port(start: int, host: str = "0.0.0.0") -> int:
    for p in range(start, start + 25):
        if port_free(p, host):
            return p
    return start


def main() -> None:
    parser = argparse.ArgumentParser(description="VOX offline voice AI server")
    parser.add_argument("--host", default=HOST, help="bind address")
    parser.add_argument("--port", type=int, default=PORT, help="port (auto-fallback if busy)")
    parser.add_argument("--no-browser", action="store_true",
                        help="don't auto-open the browser")
    args = parser.parse_args()

    port = pick_port(args.port, args.host)
    url = f"http://localhost:{port}"

    if not args.no_browser:
        def _open() -> None:
            time.sleep(1.2)
            try:
                webbrowser.open(url)
            except Exception:  # noqa: BLE001
                pass
        threading.Thread(target=_open, daemon=True).start()

    print(BANNER.format(port=port))
    if port != args.port:
        print(f"  (port {args.port} busy → using {port})\n")

    try:
        uvicorn.run(app, host=args.host, port=port,
                    log_level="info", access_log=False)
    except KeyboardInterrupt:
        print("\nVOX stopped. Your chats are saved in data/vox.db")
        sys.exit(0)


if __name__ == "__main__":
    main()
