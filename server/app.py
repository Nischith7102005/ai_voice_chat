"""VOX web application: REST API + websocket + static frontend."""
from __future__ import annotations

import asyncio
import json
import time
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel
from starlette.staticfiles import StaticFiles

from . import db, ollama
from .config import (APP_NAME, APP_VERSION, DEFAULT_SETTINGS, TEST_MODE,
                     WEB_DIR, ensure_dirs)
from .downloads import manager as downloads
from .pipeline import VoiceSession
from .stt import STT_LANGUAGES, engine as stt_engine
from .tts import DEFAULT_VOICE, engine as tts_engine


@asynccontextmanager
async def lifespan(_: FastAPI):
    ensure_dirs()
    db.get_conn()
    yield


app = FastAPI(title=APP_NAME, version=APP_VERSION, lifespan=lifespan)


# --------------------------------------------------------------- helpers --
_ollama_cache: dict = {"key": "", "at": 0.0, "data": None}


async def ollama_status(host: str) -> dict:
    key = host.rstrip("/")
    now = time.monotonic()
    if _ollama_cache["data"] is not None and _ollama_cache["key"] == key \
            and now - _ollama_cache["at"] < 3.0:
        return _ollama_cache["data"]
    data = await ollama.check(key)
    _ollama_cache.update(key=key, at=now, data=data)
    return data


def system_payload() -> dict:
    settings = db.get_settings()
    stt_model = settings.get("stt_model") or ""
    tts_voice = settings.get("tts_voice") or ""
    stt_ready = stt_engine.available and stt_engine.installed(stt_model)
    tts_ready = tts_engine.available and tts_engine.installed(tts_voice)
    if TEST_MODE:
        stt_ready = stt_ready or bool(stt_model) or True
        tts_ready = tts_ready or bool(tts_voice) or True
    return {
        "app": APP_NAME,
        "version": APP_VERSION,
        "test_mode": TEST_MODE,
        "settings": settings,
        "stt": {
            "available": stt_engine.available,
            "ready": bool(stt_ready),
            "selected": stt_model,
            "catalog": stt_engine.catalog(),
            "languages": [list(x) for x in STT_LANGUAGES],
        },
        "tts": {
            "available": tts_engine.available,
            "ready": bool(tts_ready),
            "selected": tts_voice,
            "default_voice": DEFAULT_VOICE,
            "catalog": tts_engine.catalog(),
        },
        "downloads": downloads.snapshot(),
    }


class SettingsPatch(BaseModel):
    model_config = {"extra": "allow"}


class ConversationCreate(BaseModel):
    title: Optional[str] = "New session"


class PreviewBody(BaseModel):
    voice_id: str
    text: Optional[str] = None


class ChatBody(BaseModel):
    text: str
    convo_id: Optional[str] = None


# ------------------------------------------------------------------ API ---
@app.get("/api/health")
async def health() -> dict:
    return {"ok": True, "app": APP_NAME, "version": APP_VERSION}


@app.get("/api/system")
async def get_system() -> dict:
    payload = system_payload()
    payload["ollama"] = await ollama_status(
        payload["settings"].get("ollama_host") or DEFAULT_SETTINGS["ollama_host"])
    return payload


@app.get("/api/settings")
async def get_settings() -> dict:
    return db.get_settings()


@app.put("/api/settings")
async def put_settings(body: SettingsPatch) -> dict:
    return db.update_settings(body.model_dump(exclude_unset=True))


@app.get("/api/conversations")
async def list_conversations() -> list[dict]:
    return db.list_conversations()


@app.post("/api/conversations")
async def create_conversation(body: ConversationCreate) -> dict:
    return db.create_conversation(body.title or "New session")


@app.get("/api/conversations/{cid}")
async def get_conversation(cid: str) -> dict:
    convo = db.get_conversation(cid)
    if not convo:
        return JSONResponse({"detail": "not found"}, status_code=404)
    return {"conversation": convo, "messages": db.get_messages(cid)}


@app.delete("/api/conversations/{cid}")
async def delete_conversation(cid: str) -> dict:
    ok = db.delete_conversation(cid)
    if not ok:
        return JSONResponse({"detail": "not found"}, status_code=404)
    return {"deleted": cid}


@app.delete("/api/conversations")
async def delete_all_conversations() -> dict:
    n = db.delete_all_conversations()
    return {"deleted": n}


@app.get("/api/downloads")
async def get_downloads() -> dict:
    return {"jobs": downloads.snapshot()}


# ---- STT -----------------------------------------------------------------
@app.post("/api/stt/models/{model_id}/download")
async def download_stt(model_id: str) -> dict:
    if not stt_engine.available:
        return JSONResponse(
            {"detail": "faster-whisper is not installed — "
                       "run: pip install -r requirements.txt"},
            status_code=409)
    key = f"stt:{model_id}"
    if downloads.snapshot() and any(
            j["id"] == key and j["status"] == "running"
            for j in downloads.snapshot()):
        return {"job": key, "status": "running"}
    job = downloads.start(key, "stt", model_id,
                          lambda progress: stt_engine.download(model_id, progress))
    return {"job": job["id"], "status": job["status"]}


@app.delete("/api/stt/models/{model_id}")
async def uninstall_stt(model_id: str) -> dict:
    ok = await asyncio.to_thread(stt_engine.uninstall, model_id)
    if db.get_settings().get("stt_model") == model_id:
        db.update_settings({"stt_model": ""})
    return {"removed": ok}


@app.post("/api/stt/transcribe")
async def transcribe_debug(request: Request,
                           model: str = "base",
                           language: str = "auto") -> dict:
    """Debug endpoint: POST raw WAV bytes → {"text": ...}."""
    if not stt_engine.available:
        return JSONResponse({"detail": "stt unavailable"}, status_code=409)
    wav = await request.body()
    text = await asyncio.to_thread(stt_engine.transcribe, wav, model, language)
    return {"text": text}


# ---- TTS -----------------------------------------------------------------
@app.post("/api/tts/voices/{voice_id}/download")
async def download_tts(voice_id: str) -> dict:
    if not tts_engine.available:
        return JSONResponse(
            {"detail": "piper-tts is not installed — "
                       "run: pip install -r requirements.txt"},
            status_code=409)
    key = f"tts:{voice_id}"
    running = [j for j in downloads.snapshot()
               if j["id"] == key and j["status"] == "running"]
    if running:
        return {"job": key, "status": "running"}
    job = downloads.start(key, "tts", voice_id,
                          lambda progress: tts_engine.download(voice_id, progress))
    return {"job": job["id"], "status": job["status"]}


@app.delete("/api/tts/voices/{voice_id}")
async def uninstall_tts(voice_id: str) -> dict:
    ok = await asyncio.to_thread(tts_engine.uninstall, voice_id)
    if db.get_settings().get("tts_voice") == voice_id:
        db.update_settings({"tts_voice": ""})
    return {"removed": ok}


@app.post("/api/tts/preview")
async def tts_preview(body: PreviewBody) -> Response:
    if not tts_engine.available:
        return JSONResponse({"detail": "tts unavailable"}, status_code=409)
    try:
        wav = await asyncio.to_thread(tts_engine.preview, body.voice_id, body.text)
    except Exception as exc:  # noqa: BLE001 - not-installed / bad voice id
        return JSONResponse({"detail": str(exc)}, status_code=409)
    if not wav:
        return JSONResponse({"detail": "empty preview"}, status_code=422)
    return Response(content=wav, media_type="audio/wav")


# ---- text fallback (no websocket) ---------------------------------------
@app.post("/api/chat")
async def chat_rest(body: ChatBody) -> dict:
    cfg = db.get_settings()
    text = body.text.strip()
    if not text:
        return JSONResponse({"detail": "empty text"}, status_code=400)
    convo_id = body.convo_id or ""
    if not convo_id or not db.get_conversation(convo_id):
        convo_id = db.create_conversation()["id"]
    status = await ollama_status(cfg.get("ollama_host", ""))
    model = cfg.get("ollama_model") or (
        status["models"][0] if status.get("models") else "")
    if not status.get("connected") or not model:
        return JSONResponse(
            {"detail": "Ollama not reachable / no model selected"},
            status_code=409)
    user_id = db.add_message(convo_id, "user", text)
    history = []
    if cfg.get("system_prompt"):
        history.append({"role": "system", "content": cfg["system_prompt"]})
    history += db.get_history(convo_id, limit=24)
    reply = await ollama.chat_once(
        cfg["ollama_host"], model, history,
        float(cfg.get("temperature") or 0.7))
    assistant_id = db.add_message(convo_id, "assistant", reply)
    return {"convo_id": convo_id, "user_id": user_id,
            "assistant_id": assistant_id, "reply": reply}


# ------------------------------------------------------------------ WS ----
@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    outbox: asyncio.Queue = asyncio.Queue()
    pump_done = asyncio.Event()

    async def pump() -> None:
        while True:
            item = await outbox.get()
            if item is None:
                break
            try:
                await ws.send_text(json.dumps(item))
            except Exception:  # noqa: BLE001 - socket went away
                break
        pump_done.set()

    pump_task = asyncio.create_task(pump())

    async def send(obj: dict) -> None:
        await outbox.put(obj)

    session = VoiceSession(send)
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await send({"type": "error", "message": "bad JSON frame"})
                continue
            if not isinstance(msg, dict):
                continue
            await session.handle(msg)
    except WebSocketDisconnect:
        pass
    finally:
        await session.cancel_turn()
        await outbox.put(None)
        try:
            await asyncio.wait_for(pump_task, timeout=3)
        except (asyncio.TimeoutError, Exception):  # noqa: BLE011
            pump_task.cancel()


# -------------------------------------------------------------- static -----
app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")
