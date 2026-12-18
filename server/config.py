"""Central configuration: paths, env overrides, defaults."""
from __future__ import annotations

import os
from pathlib import Path

APP_NAME = "VOX"
APP_VERSION = "1.0.0"

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("VOX_DATA_DIR", ROOT / "data"))
MODELS_DIR = DATA_DIR / "models"
STT_DIR = MODELS_DIR / "stt"
TTS_DIR = MODELS_DIR / "tts"
WEB_DIR = ROOT / "web"
DB_PATH = DATA_DIR / "vox.db"

HOST = os.environ.get("VOX_HOST", "0.0.0.0")
PORT = int(os.environ.get("VOX_PORT", "8000"))

# Test mode: canned STT + synthetic TTS so the full pipeline can be exercised
# without downloading models (used by the automated tests / demos).
TEST_MODE = os.environ.get("VOX_TEST_MODE", "").lower() in ("1", "true", "yes")

# Mirror overrides (also used by the downloader tests to point at a local server)
HF_BASE = os.environ.get("VOX_HF_BASE", "https://huggingface.co")
GH_TTS_BASE = os.environ.get(
    "VOX_GH_TTS_BASE",
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models",
)

DEFAULT_SETTINGS: dict = {
    "ollama_host": "http://localhost:11434",
    "ollama_model": "",
    "temperature": 0.7,
    "system_prompt": (
        "You are VOX, a friendly offline voice assistant running locally on the "
        "user's computer. Keep replies conversational, concise and easy to speak "
        "aloud: about 1 to 3 short sentences unless the user explicitly asks for "
        "detail. Avoid markdown, bullet points and symbols unless asked, since "
        "your words are read aloud by a voice."
    ),
    "stt_model": "",            # "" = none installed/chosen yet
    "stt_language": "auto",     # "auto" or an ISO-639-1 code, e.g. "en", "hi"
    "tts_voice": "",            # "" = none installed/chosen yet
    "tts_speed": 1.0,           # playback rate multiplier (1.0 = normal)
    "vad_silence_ms": 700,      # ms of silence that ends an utterance
    "vad_threshold": 2.5,       # sensitivity multiplier over the noise floor
    "listen_mode": "continuous",  # "continuous" | "hold"
    "setup_done": False,
}


def ensure_dirs() -> None:
    for d in (DATA_DIR, MODELS_DIR, STT_DIR, TTS_DIR):
        d.mkdir(parents=True, exist_ok=True)
