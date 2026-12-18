"""SQLite persistence: conversations, messages, settings.

Everything the user creates (sessions, transcripts, preferences) lives in
data/vox.db so closing and reopening the app restores the full state.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from typing import Any, Optional

from .config import DB_PATH, DEFAULT_SETTINGS, ensure_dirs

_lock = threading.RLock()
_conn: Optional[sqlite3.Connection] = None


def _now() -> float:
    return time.time()


def get_conn() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is None:
            ensure_dirs()
            _conn = sqlite3.connect(DB_PATH, check_same_thread=False)
            _conn.row_factory = sqlite3.Row
            _conn.execute("PRAGMA journal_mode=WAL")
            _conn.execute("PRAGMA foreign_keys=ON")
            _init_schema(_conn)
        return _conn


def _init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS conversations (
            id         TEXT PRIMARY KEY,
            title      TEXT NOT NULL DEFAULT 'New session',
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
            id         TEXT PRIMARY KEY,
            convo_id   TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            role       TEXT NOT NULL,
            content    TEXT NOT NULL,
            meta       TEXT NOT NULL DEFAULT '{}',
            created_at REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_convo ON messages(convo_id, created_at);
        CREATE TABLE IF NOT EXISTS settings (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )
    conn.commit()


# ---------------------------------------------------------------- settings ---

def get_settings() -> dict[str, Any]:
    conn = get_conn()
    with _lock:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
    out = dict(DEFAULT_SETTINGS)
    for r in rows:
        try:
            out[r["key"]] = json.loads(r["value"])
        except (json.JSONDecodeError, TypeError):
            out[r["key"]] = r["value"]
    return out


def update_settings(patch: dict[str, Any]) -> dict[str, Any]:
    conn = get_conn()
    with _lock:
        for k, v in patch.items():
            if k not in DEFAULT_SETTINGS:
                continue  # ignore unknown keys
            conn.execute(
                "INSERT INTO settings(key, value) VALUES(?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (k, json.dumps(v)),
            )
        conn.commit()
    return get_settings()


# ---------------------------------------------------------- conversations ---

def _row_to_convo(r: sqlite3.Row, preview: str = "", msg_count: int = 0) -> dict:
    return {
        "id": r["id"],
        "title": r["title"],
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
        "preview": preview,
        "msg_count": msg_count,
    }


def list_conversations() -> list[dict]:
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            "SELECT * FROM conversations ORDER BY updated_at DESC"
        ).fetchall()
        out = []
        for r in rows:
            last = conn.execute(
                "SELECT content FROM messages WHERE convo_id=? "
                "ORDER BY created_at DESC LIMIT 1",
                (r["id"],),
            ).fetchone()
            count = conn.execute(
                "SELECT COUNT(*) AS c FROM messages WHERE convo_id=?", (r["id"],)
            ).fetchone()["c"]
            preview = (last["content"][:80] if last else "")
            out.append(_row_to_convo(r, preview, count))
    return out


def create_conversation(title: str = "New session") -> dict:
    cid = uuid.uuid4().hex[:12]
    conn = get_conn()
    now = _now()
    with _lock:
        conn.execute(
            "INSERT INTO conversations(id, title, created_at, updated_at) "
            "VALUES(?, ?, ?, ?)",
            (cid, title, now, now),
        )
        conn.commit()
    return get_conversation(cid)


def get_conversation(cid: str) -> Optional[dict]:
    conn = get_conn()
    with _lock:
        r = conn.execute(
            "SELECT * FROM conversations WHERE id=?", (cid,)
        ).fetchone()
    return _row_to_convo(r) if r else None


def touch_conversation(cid: str, title: Optional[str] = None) -> None:
    conn = get_conn()
    with _lock:
        if title is not None:
            conn.execute(
                "UPDATE conversations SET title=?, updated_at=? WHERE id=?",
                (title, _now(), cid),
            )
        else:
            conn.execute(
                "UPDATE conversations SET updated_at=? WHERE id=?",
                (_now(), cid),
            )
        conn.commit()


def delete_conversation(cid: str) -> bool:
    conn = get_conn()
    with _lock:
        cur = conn.execute("DELETE FROM conversations WHERE id=?", (cid,))
        conn.commit()
        return cur.rowcount > 0


def delete_all_conversations() -> int:
    conn = get_conn()
    with _lock:
        cur = conn.execute("DELETE FROM conversations")
        conn.commit()
        return cur.rowcount


# --------------------------------------------------------------- messages ---

def add_message(convo_id: str, role: str, content: str,
                meta: Optional[dict] = None) -> str:
    mid = uuid.uuid4().hex[:12]
    conn = get_conn()
    now = _now()
    with _lock:
        conn.execute(
            "INSERT INTO messages(id, convo_id, role, content, meta, created_at) "
            "VALUES(?, ?, ?, ?, ?, ?)",
            (mid, convo_id, role, content, json.dumps(meta or {}), now),
        )
        if role == "user":
            # Auto-title from the first thing the user says.
            row = conn.execute(
                "SELECT title FROM conversations WHERE id=?", (convo_id,)
            ).fetchone()
            if row and row["title"] in ("New session", ""):
                title = " ".join(content.split())[:48]
                if title:
                    conn.execute(
                        "UPDATE conversations SET title=? WHERE id=?",
                        (title.rstrip(" ,.;:-") or title, convo_id),
                    )
        conn.execute(
            "UPDATE conversations SET updated_at=? WHERE id=?", (now, convo_id)
        )
        conn.commit()
    return mid


def get_messages(convo_id: str) -> list[dict]:
    conn = get_conn()
    with _lock:
        rows = conn.execute(
            "SELECT * FROM messages WHERE convo_id=? ORDER BY created_at ASC",
            (convo_id,),
        ).fetchall()
    out = []
    for r in rows:
        try:
            meta = json.loads(r["meta"])
        except json.JSONDecodeError:
            meta = {}
        out.append({
            "id": r["id"],
            "role": r["role"],
            "content": r["content"],
            "meta": meta,
            "created_at": r["created_at"],
        })
    return out


def get_history(convo_id: str, limit: int = 24) -> list[dict]:
    """Last N messages as [{"role","content"}] for the LLM context."""
    msgs = get_messages(convo_id)
    return [{"role": m["role"], "content": m["content"]} for m in msgs[-limit:]]
