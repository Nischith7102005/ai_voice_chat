"""Turn orchestration: audio/text in → STT → Ollama → sentence-wise TTS out.

Designed for low perceived latency:
  * the reply streams to the UI token by token
  * each completed sentence is synthesized immediately and queued for playback
    while the model keeps generating the next one
  * a barge-in `cancel` tears the whole turn down (LLM stream + TTS queue)
"""
from __future__ import annotations

import asyncio
import base64
import re
from typing import Awaitable, Callable

from . import db, ollama
from .stt import engine as stt_engine
from .tts import DEFAULT_VOICE, engine as tts_engine

SendFn = Callable[[dict], Awaitable[None]]

_SENT_RE = re.compile(r'[.!?:…]["\')\]]?(?=\s|$)')
_MIN_SENT = 12
_FORCE_SPLIT = 260


def pop_sentence(buf: str) -> "tuple[str, str] | None":
    """Return (sentence, rest) when buf starts a speakable sentence."""
    if not buf.strip():
        return None
    nl = buf.find("\n")
    if 0 < nl and nl >= 8:
        return buf[:nl].strip(), buf[nl + 1:].lstrip()
    m_end = None
    for m in _SENT_RE.finditer(buf):
        if m.end() >= _MIN_SENT:
            m_end = m.end()
            break
    if m_end is not None:
        return buf[:m_end].strip(), buf[m_end:].lstrip()
    if len(buf) >= _FORCE_SPLIT:
        cut = max(buf.rfind(" "), buf.rfind(","), buf.rfind(";"), buf.rfind("·"))
        if cut < _MIN_SENT:
            cut = _FORCE_SPLIT  # no whitespace to split on — hard cut
        return buf[:cut].strip(), buf[cut:].lstrip()
    return None


class VoiceSession:
    """One websocket connection's state."""

    def __init__(self, send: SendFn) -> None:
        self.send = send
        self._turn: asyncio.Task | None = None

    # ------------------------------------------------------------ dispatch --
    async def handle(self, msg: dict) -> None:
        kind = msg.get("type")
        if kind == "ping":
            await self.send({"type": "pong"})
        elif kind in ("text", "audio"):
            await self._start_turn(msg)
        elif kind == "cancel":
            await self.cancel_turn()
        else:
            await self.send({"type": "error",
                             "message": f"unknown message type: {kind!r}"})

    async def cancel_turn(self) -> None:
        task = self._turn
        if task and not task.done():
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # noqa: BLE011
                pass

    async def _start_turn(self, msg: dict) -> None:
        await self.cancel_turn()
        self._turn = asyncio.create_task(self._run_turn(msg))

    # --------------------------------------------------------------- turn --
    async def _run_turn(self, msg: dict) -> None:
        full: list[str] = []
        tts_task: asyncio.Task | None = None
        convo_id = str(msg.get("convo_id") or "")
        try:
            cfg = db.get_settings()
            if not convo_id or not db.get_conversation(convo_id):
                convo_id = db.create_conversation()["id"]

            # ---- readiness checks --------------------------------------
            if msg.get("type") == "audio":
                stt_ok = (stt_engine.available
                          and stt_engine.installed(cfg.get("stt_model") or "base"))
                if not stt_ok:
                    await self._fail(
                        "Ears not ready — download a speech model in SETUP first.")
                    return

            host = cfg.get("ollama_host", "http://localhost:11434")
            model = cfg.get("ollama_model") or ""
            status = await ollama.check(host)
            if not status["connected"]:
                await self._fail(
                    "Can't reach Ollama. Start it with `ollama serve`, then RECHECK in SETUP.")
                return
            if not model:
                model = status["models"][0] if status["models"] else ""
            if not model:
                await self._fail(
                    "No local models found. Run `ollama pull llama3.2` first.")
                return

            await self.send({"type": "status", "state": "thinking"})

            # ---- input → text ------------------------------------------
            if msg.get("type") == "audio":
                wav = base64.b64decode(msg.get("wav_b64") or "")
                text = await asyncio.to_thread(
                    stt_engine.transcribe, wav,
                    cfg.get("stt_model") or "base",
                    cfg.get("stt_language", "auto"))
                text = text.strip()
                if not text:
                    await self.send({"type": "error",
                                     "message": "Didn't catch that — try again."})
                    await self.send({"type": "status", "state": "idle"})
                    await self.send({"type": "turn_end"})
                    return
            else:
                text = str(msg.get("text") or "").strip()
                if not text:
                    return

            user_id = db.add_message(convo_id, "user", text)
            await self.send({"type": "user_msg", "id": user_id,
                             "convo_id": convo_id, "text": text})

            # ---- conversation context ----------------------------------
            history: list[dict] = []
            if cfg.get("system_prompt"):
                history.append({"role": "system",
                                "content": cfg["system_prompt"]})
            history += db.get_history(convo_id, limit=24)

            # ---- TTS worker (runs while the LLM streams) ---------------
            voice = cfg.get("tts_voice") or DEFAULT_VOICE
            tts_ready = tts_engine.available and tts_engine.installed(voice)
            queue: asyncio.Queue = asyncio.Queue(maxsize=8)
            if tts_ready:
                tts_task = asyncio.create_task(
                    self._tts_worker(queue, voice,
                                     float(cfg.get("tts_speed") or 1.0)))
            else:
                await self.send({
                    "type": "error",
                    "message": "Voice not downloaded — reply will be text-only "
                               "(pick one in SETUP → VOICE)."})

            # ---- stream the brain --------------------------------------
            buffer = ""
            try:
                async for delta in ollama.chat_stream(
                    host, model, history,
                    float(cfg.get("temperature") or 0.7),
                ):
                    full.append(delta)
                    buffer += delta
                    await self.send({"type": "assistant_delta", "text": delta})
                    while True:
                        got = pop_sentence(buffer)
                        if not got:
                            break
                        sentence, buffer = got
                        if tts_task is not None and sentence:
                            await queue.put(sentence)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - surfaced to the UI
                if not full:
                    await self._fail(f"Brain error: {exc}")
                    return
                full.append(f"\n[connection lost: {exc}]")

            if tts_task is not None:
                if buffer.strip():
                    await queue.put(buffer.strip())
                await queue.put(None)      # sentinel: flush + finish
                await tts_task

            # ---- persist + wrap up -------------------------------------
            assistant_text = "".join(full).strip()
            if assistant_text:
                aid = db.add_message(convo_id, "assistant", assistant_text)
                await self.send({"type": "assistant_msg", "id": aid,
                                 "convo_id": convo_id, "text": assistant_text})
            await self.send({"type": "audio_end"})
            await self.send({"type": "turn_end"})
            await self.send({"type": "status", "state": "idle"})

        except asyncio.CancelledError:
            # Barge-in: keep whatever was already said in the transcript.
            partial = "".join(full).strip()
            if partial:
                try:
                    aid = db.add_message(convo_id, "assistant", partial,
                                         meta={"cancelled": True})
                    await self.send({"type": "assistant_msg", "id": aid,
                                     "convo_id": convo_id, "text": partial,
                                     "cancelled": True})
                except Exception:  # noqa: BLE001
                    pass
            for payload in ({"type": "audio_end"},
                            {"type": "turn_end"},
                            {"type": "status", "state": "idle"}):
                try:
                    await self.send(payload)
                except Exception:  # noqa: BLE001
                    pass
            raise
        except Exception as exc:  # noqa: BLE001
            await self._fail(str(exc))
        finally:
            if tts_task is not None and not tts_task.done():
                tts_task.cancel()
                try:
                    await tts_task
                except (asyncio.CancelledError, Exception):  # noqa: BLE011
                    pass

    # ----------------------------------------------------------- helpers --
    async def _tts_worker(self, queue: asyncio.Queue, voice: str,
                          speed: float) -> None:
        while True:
            sentence = await queue.get()
            if sentence is None:
                break
            try:
                wav = await asyncio.to_thread(
                    tts_engine.synthesize, sentence, voice, speed)
            except Exception as exc:  # noqa: BLE001
                await self.send({"type": "error",
                                 "message": f"Voice error: {exc}"})
                continue
            if wav:
                await self.send({"type": "audio",
                                 "wav_b64": base64.b64encode(wav).decode()})

    async def _fail(self, message: str) -> None:
        await self.send({"type": "error", "message": message})
        await self.send({"type": "audio_end"})
        await self.send({"type": "turn_end"})
        await self.send({"type": "status", "state": "idle"})
