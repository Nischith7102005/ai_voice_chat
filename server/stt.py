"""Speech-to-text: faster-whisper running locally on CPU.

Models are fetched on demand from the HuggingFace Systran mirrors; nothing
leaves the machine at inference time.
"""
from __future__ import annotations

import asyncio
import io
import threading
import wave
from pathlib import Path
from typing import Optional

import numpy as np

from .config import STT_DIR, TEST_MODE, HF_BASE
from .transfer import download_file, head_size, ProgressFn

STT_MODELS: list[dict] = [
    {"id": "tiny", "label": "TINY", "mb": 75, "lang": "multilingual",
     "blurb": "Fastest · lightest · quick replies"},
    {"id": "base", "label": "BASE", "mb": 145, "lang": "multilingual",
     "blurb": "Balanced speed + accuracy · recommended"},
    {"id": "base.en", "label": "BASE.EN", "mb": 145, "lang": "english",
     "blurb": "English only · extra fast on CPU"},
    {"id": "small", "label": "SMALL", "mb": 464, "lang": "multilingual",
     "blurb": "Most accurate · needs more RAM"},
]
STT_MODEL_INDEX = {m["id"]: m for m in STT_MODELS}

# Languages offered in the UI ("auto" = let Whisper detect).
STT_LANGUAGES: list[tuple[str, str]] = [
    ("auto", "AUTO-DETECT"), ("en", "ENGLISH"), ("hi", "HINDI"),
    ("es", "SPANISH"), ("fr", "FRENCH"), ("de", "GERMAN"),
    ("it", "ITALIAN"), ("pt", "PORTUGUESE"), ("ru", "RUSSIAN"),
    ("zh", "CHINESE"), ("ja", "JAPANESE"), ("ko", "KOREAN"),
    ("ar", "ARABIC"), ("tr", "TURKISH"), ("nl", "DUTCH"),
    ("pl", "POLISH"), ("sv", "SWEDISH"), ("ur", "URDU"),
    ("id", "INDONESIAN"), ("vi", "VIETNAMESE"),
]

_REPO = "Systran/faster-whisper-{model_id}"
_CANNED = "Testing one two three. The offline voice pipeline is online."


class SttEngine:
    def __init__(self) -> None:
        self._model = None
        self._loaded_id: str = ""
        self._lock = threading.Lock()

    # ------------------------------------------------------------- status --
    @property
    def available(self) -> bool:
        """True when faster-whisper is importable on this machine."""
        if TEST_MODE:
            return True
        try:
            import faster_whisper  # noqa: F401
            return True
        except Exception:  # noqa: BLE001
            return False

    def installed(self, model_id: str) -> bool:
        if TEST_MODE:
            return True
        return (STT_DIR / model_id / "model.bin").exists()

    def catalog(self) -> list[dict]:
        return [{**m, "installed": self.installed(m["id"])} for m in STT_MODELS]

    # ----------------------------------------------------------- download --
    async def download(self, model_id: str, progress: ProgressFn) -> None:
        if model_id not in STT_MODEL_INDEX:
            raise ValueError(f"unknown stt model: {model_id}")
        if TEST_MODE:
            for pct in (10, 40, 75, 100):
                await asyncio.sleep(0.25)
                progress({"received": pct, "total": 100, "label": model_id})
            return
        from huggingface_hub import list_repo_files

        repo = _REPO.format(model_id=model_id)
        dest_dir = STT_DIR / model_id
        dest_dir.mkdir(parents=True, exist_ok=True)

        def _list() -> list[str]:
            return list_repo_files(repo)

        files = await asyncio.to_thread(_list)
        files = [f for f in files
                 if not f.startswith(".") and f.lower() not in
                 ("readme.md", "model_card.md")]
        if not files:
            raise RuntimeError(f"no files listed for {repo}")

        sizes: list[int] = []
        for f in files:
            sizes.append(await head_size(f"{HF_BASE}/{repo}/resolve/main/{f}"))
        total_all = sum(sizes) or 0
        done_bytes = 0
        base_label = f"{model_id}"

        for i, f in enumerate(files):
            file_dest = dest_dir / Path(f).name

            def cb(field: dict, _i=i, _done=done_bytes) -> None:
                progress({
                    "received": _done + field.get("received", 0),
                    "total": total_all,
                    "label": f"{base_label} · {files[_i]}",
                    "files_done": _i,
                    "files_total": len(files),
                })

            await download_file(
                f"{HF_BASE}/{repo}/resolve/main/{f}", file_dest, cb,
                label=f"{base_label} · {f}")
            done_bytes += sizes[i] if sizes[i] else file_dest.stat().st_size
            progress({
                "received": done_bytes,
                "total": total_all,
                "label": f"{base_label} · {files[i]}",
                "files_done": i + 1,
                "files_total": len(files),
            })

        if not (dest_dir / "model.bin").exists():
            raise RuntimeError("download finished but model.bin is missing")

    def uninstall(self, model_id: str) -> bool:
        target = STT_DIR / model_id
        if not target.exists():
            return False
        import shutil
        shutil.rmtree(target, ignore_errors=True)
        if self._loaded_id == model_id:
            self._model = None
            self._loaded_id = ""
        return True

    # ---------------------------------------------------------- inference --
    def _ensure_model(self, model_id: str):
        if TEST_MODE:
            return None
        if self._model is not None and self._loaded_id == model_id:
            return self._model
        if not self.installed(model_id):
            raise RuntimeError(
                f"STT model '{model_id}' is not downloaded yet")
        from faster_whisper import WhisperModel

        with self._lock:
            if self._model is not None and self._loaded_id == model_id:
                return self._model
            self._model = WhisperModel(
                str(STT_DIR / model_id), device="cpu", compute_type="int8")
            self._loaded_id = model_id
            return self._model

    @staticmethod
    def _wav_to_array(wav_bytes: bytes) -> np.ndarray:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            rate = wf.getframerate()
            channels = wf.getnchannels()
            width = wf.getsampwidth()
            raw = wf.readframes(wf.getnframes())
        if width == 2:
            data = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        elif width == 1:
            data = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32)
                    - 128.0) / 128.0
        elif width == 4:
            data = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
        else:
            raise ValueError(f"unsupported sample width: {width}")
        if channels > 1:
            data = data.reshape(-1, channels).mean(axis=1)
        if rate != 16000:
            # Linear resample (the browser normally sends 16 kHz already).
            duration = len(data) / rate
            n_out = int(round(duration * 16000))
            x_old = np.linspace(0.0, duration, num=len(data), endpoint=False)
            x_new = np.linspace(0.0, duration, num=n_out, endpoint=False)
            data = np.interp(x_new, x_old, data).astype(np.float32)
        return data.astype(np.float32)

    def transcribe(self, wav_bytes: bytes, model_id: str,
                   language: str = "auto") -> str:
        if TEST_MODE:
            return _CANNED
        if not wav_bytes:
            return ""
        audio = self._wav_to_array(wav_bytes)
        if audio.size < 1600:  # < 100 ms of audio
            return ""
        model = self._ensure_model(model_id)
        lang = None if language in ("", "auto") else language
        segments, _info = model.transcribe(
            audio,
            language=lang,
            beam_size=1,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 300},
            without_timestamps=True,
            condition_on_previous_text=False,
        )
        text = " ".join(seg.text.strip() for seg in segments if seg.text.strip())
        return " ".join(text.split())


engine = SttEngine()
