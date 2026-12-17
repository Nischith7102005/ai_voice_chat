"""Text-to-speech: Piper neural voices running locally on CPU.

Voices are downloaded on demand from HuggingFace (canonical) with an
automatic fallback to the sherpa-onnx GitHub release mirrors.
"""
from __future__ import annotations

import asyncio
import io
import math
import struct
import threading
import wave
from typing import Optional

from .config import GH_TTS_BASE, HF_BASE, TEST_MODE, TTS_DIR
from .transfer import download_file, extract_voice_archive, ProgressFn
from .voice_catalog import VOICES, VOICE_INDEX

DEFAULT_VOICE = "en_US-lessac-medium"


class TtsEngine:
    def __init__(self) -> None:
        self._voices: dict = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------- status --
    @property
    def available(self) -> bool:
        if TEST_MODE:
            return True
        try:
            import piper_tts  # noqa: F401
            return True
        except Exception:  # noqa: BLE001
            return False

    def installed(self, voice_id: str) -> bool:
        if TEST_MODE:
            return True
        return ((TTS_DIR / f"{voice_id}.onnx").exists()
                and (TTS_DIR / f"{voice_id}.onnx.json").exists())

    def catalog(self) -> list[dict]:
        return [{**v, "installed": self.installed(v["id"])} for v in VOICES]

    # ----------------------------------------------------------- download --
    async def download(self, voice_id: str, progress: ProgressFn) -> None:
        entry = VOICE_INDEX.get(voice_id)
        if entry is None:
            raise ValueError(f"unknown voice: {voice_id}")
        if TEST_MODE:
            for pct in (10, 35, 60, 85, 100):
                await asyncio.sleep(0.25)
                progress({"received": pct, "total": 100, "label": voice_id})
            return

        dest_onnx = TTS_DIR / f"{voice_id}.onnx"
        dest_json = TTS_DIR / f"{voice_id}.onnx.json"

        # 1) canonical HuggingFace files
        try:
            label = f"{voice_id} · model"
            await download_file(
                entry["hf_onnx"], dest_onnx,
                lambda f: progress({**f, "label": label}), label=label)
            label = f"{voice_id} · config"
            await download_file(
                entry["hf_json"], dest_json,
                lambda f: progress({**f, "label": label}), label=label)
            return
        except Exception:  # noqa: BLE001 - fall through to the GitHub mirror
            dest_onnx.unlink(missing_ok=True)
            dest_json.unlink(missing_ok=True)

        # 2) GitHub release tarball (sherpa-onnx mirror)
        asset = entry.get("gh_asset")
        if not asset:
            raise RuntimeError(
                f"voice '{voice_id}' could not be downloaded "
                "(HuggingFace unreachable and no GitHub mirror)")
        archive = TTS_DIR / asset
        label = f"{voice_id} · archive"
        await download_file(
            f"{GH_TTS_BASE}/{asset}", archive,
            lambda f: progress({**f, "label": label}), label=label)
        await asyncio.to_thread(extract_voice_archive, archive, TTS_DIR, voice_id)

        if not (dest_onnx.exists() and dest_json.exists()):
            raise RuntimeError("extracted archive did not contain the voice")

    def uninstall(self, voice_id: str) -> bool:
        onnx = TTS_DIR / f"{voice_id}.onnx"
        js = TTS_DIR / f"{voice_id}.onnx.json"
        if not onnx.exists() and not js.exists():
            return False
        onnx.unlink(missing_ok=True)
        js.unlink(missing_ok=True)
        self._voices.pop(voice_id, None)
        return True

    # ---------------------------------------------------------- synthesis --
    def _load(self, voice_id: str):
        if voice_id in self._voices:
            return self._voices[voice_id]
        if not self.installed(voice_id):
            raise RuntimeError(f"voice '{voice_id}' is not downloaded yet")
        from piper_tts import PiperVoice

        with self._lock:
            if voice_id in self._voices:
                return self._voices[voice_id]
            voice = PiperVoice.load(
                str(TTS_DIR / f"{voice_id}.onnx"),
                str(TTS_DIR / f"{voice_id}.onnx.json"),
            )
            # Keep at most two voices resident (ONNX sessions are bulky).
            while len(self._voices) >= 2:
                self._voices.pop(next(iter(self._voices)))
            self._voices[voice_id] = voice
            return voice

    def synthesize(self, text: str, voice_id: str, speed: float = 1.0) -> bytes:
        """Return WAV bytes for `text`. speed 1.0 = natural pace."""
        text = (text or "").strip()
        if not text:
            return b""
        if TEST_MODE:
            return _synthetic_speech_wav(text, speed)

        from piper_tts import SynthesisConfig

        voice = self._load(voice_id)
        speed = max(0.5, min(2.0, float(speed)))
        cfg = SynthesisConfig(
            length_scale=1.0 / speed,   # piper: >1 = slower, so invert
            sentence_silence=0.15,
        )
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            voice.synthesize_wav(text, wf, syn_config=cfg)
        return buf.getvalue()

    def preview(self, voice_id: str, text: Optional[str] = None) -> bytes:
        sample = text or (
            "Hello! I'm your offline voice. Everything you hear runs "
            "locally on this machine, with no cloud involved."
        )
        return self.synthesize(sample, voice_id, speed=1.0)


def _synthetic_speech_wav(text: str, speed: float = 1.0) -> bytes:
    """Speech-shaped test audio (syllable bursts) used in VOX_TEST_MODE."""
    rate = 22050
    speed = max(0.5, min(2.0, speed))
    syllables = max(3, min(60, len(text) // 3))
    samples: list[float] = []
    phase = 0.0
    for i in range(syllables):
        dur = (0.11 + 0.05 * ((i * 7) % 3)) / speed
        f0 = 115 + 35 * math.sin(i * 0.7)
        n = int(dur * rate)
        env_n = max(1, int(n * 0.25))
        for j in range(n):
            phase += 2 * math.pi * f0 / rate
            env = 1.0
            if j < env_n:
                env = j / env_n
            elif j > n - env_n:
                env = (n - j) / env_n
            sample = (0.55 * math.sin(phase)
                      + 0.25 * math.sin(2 * phase)
                      + 0.12 * math.sin(3 * phase))
            samples.append(0.4 * env * sample)
        gap = int(0.045 * rate / speed)
        samples.extend([0.0] * gap)

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        frames = b"".join(
            struct.pack("<h", int(max(-1.0, min(1.0, s)) * 32767))
            for s in samples)
        wf.writeframes(frames)
    return buf.getvalue()


engine = TtsEngine()
