"""Background download jobs with progress the UI can poll."""
from __future__ import annotations

import asyncio
import time
from typing import Awaitable, Callable

ProgressFn = Callable[[dict], None]
Factory = Callable[[ProgressFn], Awaitable[None]]


class DownloadManager:
    def __init__(self) -> None:
        self._jobs: dict[str, dict] = {}

    def start(self, key: str, kind: str, target: str, factory: Factory) -> dict:
        """Start (or return the running) job for `key` like 'tts:en_US-amy-medium'."""
        job = self._jobs.get(key)
        if job and job["status"] == "running":
            return _public(job)
        job = {
            "id": key, "kind": kind, "target": target, "status": "running",
            "received": 0, "total": 0, "label": "", "error": "",
            "files_done": 0, "files_total": 0, "started": time.time(),
        }
        self._jobs[key] = job

        def progress(fields: dict) -> None:
            job.update(fields)

        async def runner() -> None:
            try:
                await factory(progress)
                job["status"] = "done"
                job["label"] = "complete"
            except asyncio.CancelledError:
                job["status"] = "error"
                job["error"] = "cancelled"
            except Exception as exc:  # noqa: BLE001
                job["status"] = "error"
                job["error"] = str(exc)

        asyncio.create_task(runner())
        return _public(job)

    def snapshot(self) -> list[dict]:
        return [_public(j) for j in self._jobs.values()]

    def is_running(self) -> bool:
        return any(j["status"] == "running" for j in self._jobs.values())


def _public(job: dict) -> dict:
    return {k: v for k, v in job.items() if k != "id" or True}


manager = DownloadManager()
