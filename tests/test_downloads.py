"""Downloader tests against a local HTTP server (simulates HF + GitHub mirrors).

Run:  .venv/bin/python tests/test_downloads.py
"""
import asyncio, io, os, shutil, sys, tarfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

TMP = Path("/tmp/vox_dl_test")
if TMP.exists():
    shutil.rmtree(TMP)
(TMP / "tts").mkdir(parents=True)
(TMP / "stt").mkdir(parents=True)

# --- tiny fake model files -------------------------------------------------
FAKE_ONNX = b"ONNX-FAKE-" + bytes(range(256)) * 40      # ~10 KB
FAKE_JSON = b'{"audio": {"sample_rate": 22050}}'
FAKE_BIN = b"MODEL-BIN-" + bytes(2048)
FAKE_CFG = b'{"model_type": "whisper"}'

def make_tarball(voice_id: str) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:bz2") as tf:
        for name, data in (("model.onnx", FAKE_ONNX),
                           ("model.onnx.json", FAKE_JSON),
                           ("LICENSE", b"lic")):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mtime = int(time.time())
            tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()

FILES = {
    # HF-style piper voice (two raw files)
    "/rhasspy/voice/en_US-test-medium.onnx": ("application/octet-stream", FAKE_ONNX),
    "/rhasspy/voice/en_US-test-medium.onnx.json": ("application/json", FAKE_JSON),
    # HF-style whisper repo files
    "/Systran/faster-whisper-tiny/model.bin": ("application/octet-stream", FAKE_BIN),
    "/Systran/faster-whisper-tiny/config.json": ("application/json", FAKE_CFG),
    "/Systran/faster-whisper-tiny/tokenizer.json": ("application/json", FAKE_CFG),
    "/Systran/faster-whisper-tiny/vocabulary.txt": ("text/plain", b"a\nb\n"),
    # GH-style archive
    "/tts-models/vits-piper-en_US-test-medium.tar.bz2": ("application/x-bzip2", make_tarball("en_US-test-medium")),
}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_HEAD(self): self._serve(head=True)
    def do_GET(self): self._serve(head=False)
    def _serve(self, head):
        path = self.path.split("?")[0].replace("/resolve/main", "")
        if path == "/redirect/voice.onnx":        # HF redirect behaviour
            self.send_response(302)
            self.send_header("Location", "/rhasspy/voice/en_US-test-medium.onnx")
            self.end_headers(); return
        if path not in FILES:
            self.send_response(404); self.end_headers(); return
        ctype, data = FILES[path]
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if not head:
            # stream in small chunks to exercise progress accumulation
            for i in range(0, len(data), 1024):
                self.wfile.write(data[i:i+1024])

srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{port}"

# Point the engines at the local server BEFORE importing config-dependent code
os.environ["VOX_TEST_MODE"] = ""
os.environ["VOX_DATA_DIR"] = str(TMP / "data")
os.environ["VOX_HF_BASE"] = BASE
os.environ["VOX_GH_TTS_BASE"] = f"{BASE}/tts-models"

from server import config                      # noqa: E402
from server.transfer import download_file, download_with_fallback, extract_voice_archive  # noqa: E402
from server.tts import TtsEngine               # noqa: E402
from server.stt import SttEngine               # noqa: E402
import server.voice_catalog as vc              # noqa: E402

config.HF_BASE = BASE
config.GH_TTS_BASE = f"{BASE}/tts-models"
import server.tts as tts_mod
import server.stt as stt_mod
tts_mod.HF_BASE = BASE
tts_mod.GH_TTS_BASE = f"{BASE}/tts-models"
stt_mod.HF_BASE = BASE

# Patch catalog entry for the fake voice
vc.VOICE_INDEX["en_US-test-medium"] = {
    "id": "en_US-test-medium", "locale": "en_US", "lang": "en",
    "lang_label": "ENGLISH (US)", "name": "TEST", "quality": "medium",
    "size_mb": 1,
    "hf_onnx": f"{BASE}/rhasspy/voice/en_US-test-medium.onnx",
    "hf_json": f"{BASE}/rhasspy/voice/en_US-test-medium.onnx.json",
    "gh_asset": "vits-piper-en_US-test-medium.tar.bz2",
}
vc.VOICES.append(vc.VOICE_INDEX["en_US-test-medium"])

# Also patch the STT downloader's URL builder target: it uses HF_BASE + repo path
passed = []
def check(name, cond, extra=""):
    status = "PASS" if cond else "FAIL"
    print(f"[{status}] {name} {extra}")
    passed.append(cond)
    if not cond:
        sys.exit(1)

async def main():
    # 1) plain file download + progress
    events = []
    dest = TMP / "out.bin"
    await download_file(f"{BASE}/Systran/faster-whisper-tiny/model.bin", dest,
                        lambda f: events.append(dict(f)), label="t")
    check("file download bytes", dest.read_bytes() == FAKE_BIN)
    check("progress reported", len(events) >= 1 and events[-1]["received"] == len(FAKE_BIN),
          f"events={len(events)}")
    check("total from content-length", events[-1]["total"] == len(FAKE_BIN))

    # 2) redirect handling
    dest2 = TMP / "redir.bin"
    await download_file(f"{BASE}/redirect/voice.onnx", dest2)
    check("redirect follow", dest2.read_bytes() == FAKE_ONNX)

    # 3) fallback chain (first url 404s, second works)
    dest3 = TMP / "fb.bin"
    await download_with_fallback(
        [f"{BASE}/missing/onnx", f"{BASE}/Systran/faster-whisper-tiny/config.json"], dest3)
    check("fallback mirror", dest3.read_bytes() == FAKE_CFG)

    # 4) TTS engine: HF path
    engine = TtsEngine()
    prog = []
    await engine.download("en_US-test-medium", lambda f: prog.append(dict(f)))
    onnx = config.TTS_DIR / "en_US-test-medium.onnx"
    js = config.TTS_DIR / "en_US-test-medium.onnx.json"
    check("tts hf onnx", onnx.exists() and onnx.read_bytes() == FAKE_ONNX)
    check("tts hf json", js.exists() and js.read_bytes() == FAKE_JSON)
    check("tts progress", len(prog) >= 2, f"events={len(prog)}")
    check("tts installed", engine.installed("en_US-test-medium"))

    # 5) TTS engine: GH tarball path (break HF to force fallback)
    shutil.rmtree(config.TTS_DIR)
    config.TTS_DIR.mkdir(parents=True, exist_ok=True)
    entry = vc.VOICE_INDEX["en_US-test-medium"]
    saved_hf = entry["hf_onnx"], entry["hf_json"]
    entry["hf_onnx"] = f"{BASE}/nope/a.onnx"
    entry["hf_json"] = f"{BASE}/nope/a.onnx.json"
    await engine.download("en_US-test-medium", lambda f: None)
    check("tts gh archive onnx", onnx.read_bytes() == FAKE_ONNX)
    check("tts gh archive json", js.read_bytes() == FAKE_JSON)
    check("archive removed", not (config.TTS_DIR / entry["gh_asset"]).exists())
    entry["hf_onnx"], entry["hf_json"] = saved_hf

    # 6) STT engine download (fake repo, custom file listing)
    stt_engine = SttEngine()
    import huggingface_hub
    real_list = huggingface_hub.list_repo_files
    huggingface_hub.list_repo_files = lambda repo: [
        ".gitattributes", "README.md", "model.bin", "config.json",
        "tokenizer.json", "vocabulary.txt"]
    # download_file URL: HF_BASE/{repo}/resolve/main/{f} -> our handler paths
    # our handler expects /Systran/faster-whisper-tiny/<file> — matches!
    try:
        events2 = []
        await stt_engine.download("tiny", lambda f: events2.append(dict(f)))
    finally:
        huggingface_hub.list_repo_files = real_list
    mdir = config.STT_DIR / "tiny"
    check("stt model.bin", (mdir / "model.bin").read_bytes() == FAKE_BIN)
    check("stt config", (mdir / "config.json").exists())
    check("stt skipped readme", not (mdir / "README.md").exists())
    check("stt progress files", events2 and events2[-1].get("files_done") == 4
          and events2[-1].get("files_total") == 4,
          f"last={events2[-1] if events2 else None}")
    check("stt installed", stt_engine.installed("tiny"))

    # 7) uninstall
    check("tts uninstall", engine.uninstall("en_US-test-medium"))
    check("stt uninstall", stt_engine.uninstall("tiny"))

    print(f"\n{sum(passed)}/{len(passed)} download tests passed")

asyncio.run(main())
