"""Thin async client for a locally running Ollama server."""
from __future__ import annotations

import json
from typing import AsyncIterator, Optional

import httpx

# Short connect timeout so a missing Ollama fails fast in the UI.
_CONNECT_TIMEOUT = httpx.Timeout(connect=3.0, read=10.0, write=10.0, pool=3.0)
_STREAM_TIMEOUT = httpx.Timeout(connect=3.0, read=None, write=10.0, pool=3.0)


async def check(host: str) -> dict:
    """Probe /api/version + /api/tags. Never raises; returns a status dict."""
    host = host.rstrip("/")
    try:
        async with httpx.AsyncClient(timeout=_CONNECT_TIMEOUT) as client:
            ver = await client.get(f"{host}/api/version")
            ver.raise_for_status()
            version = ver.json().get("version", "")
            tags = await client.get(f"{host}/api/tags")
            tags.raise_for_status()
            models = [m.get("name", "") for m in tags.json().get("models", [])]
            models.sort()
            return {"connected": True, "version": version, "models": models}
    except Exception as exc:  # noqa: BLE001 - any failure means "not reachable"
        return {"connected": False, "version": "", "models": [],
                "error": f"{type(exc).__name__}: {exc}"}


async def chat_stream(
    host: str,
    model: str,
    messages: list[dict],
    temperature: float = 0.7,
) -> AsyncIterator[str]:
    """Stream assistant tokens from Ollama's /api/chat (NDJSON)."""
    host = host.rstrip("/")
    payload = {
        "model": model,
        "messages": messages,
        "stream": True,
        "options": {"temperature": temperature},
    }
    async with httpx.AsyncClient(timeout=_STREAM_TIMEOUT) as client:
        async with client.stream(
            "POST", f"{host}/api/chat", json=payload
        ) as resp:
            resp.raise_for_status()
            async for line in resp.aiter_lines():
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if obj.get("error"):
                    raise RuntimeError(str(obj["error"]))
                msg = obj.get("message") or {}
                chunk = msg.get("content") or ""
                if chunk:
                    yield chunk
                if obj.get("done"):
                    break


async def chat_once(host: str, model: str, messages: list[dict],
                    temperature: float = 0.7) -> str:
    """Non-streaming helper (used by the REST fallback + tests)."""
    host = host.rstrip("/")
    payload = {
        "model": model,
        "messages": messages,
        "stream": False,
        "options": {"temperature": temperature},
    }
    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0)) as client:
        r = await client.post(f"{host}/api/chat", json=payload)
        r.raise_for_status()
        return (r.json().get("message") or {}).get("content") or ""
