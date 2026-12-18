"""Streaming download helpers shared by the STT / TTS model fetchers."""
from __future__ import annotations

import bz2
import shutil
import tarfile
from pathlib import Path
from typing import Callable, Optional

import httpx

ProgressFn = Callable[[dict], None]

_CONNECT = httpx.Timeout(connect=10.0, read=30.0, write=30.0, pool=30.0)


async def head_size(url: str) -> int:
    try:
        async with httpx.AsyncClient(timeout=_CONNECT, follow_redirects=True) as c:
            r = await c.head(url)
            if r.status_code < 400:
                return int(r.headers.get("content-length") or 0)
    except Exception:  # noqa: BLE001
        pass
    return 0


async def download_file(url: str, dest: Path, progress: Optional[ProgressFn] = None,
                        label: str = "") -> int:
    """Stream url → dest (atomic: writes .part first). Returns bytes written."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    written = 0
    async with httpx.AsyncClient(timeout=_CONNECT, follow_redirects=True) as client:
        async with client.stream("GET", url) as resp:
            resp.raise_for_status()
            total = int(resp.headers.get("content-length") or 0)
            with open(part, "wb") as fh:
                async for chunk in resp.aiter_bytes(chunk_size=1 << 16):
                    fh.write(chunk)
                    written += len(chunk)
                    if progress:
                        progress({"received": written, "total": total,
                                  "label": label or dest.name})
    if written == 0:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"empty download: {url}")
    part.replace(dest)
    return written


async def download_with_fallback(urls: list[str], dest: Path,
                                 progress: Optional[ProgressFn] = None) -> None:
    """Try each url in order until one works."""
    errors: list[str] = []
    for url in urls:
        try:
            await download_file(url, dest, progress)
            return
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{url}: {exc}")
            dest.unlink(missing_ok=True)
    raise RuntimeError("all mirrors failed:\n" + "\n".join(errors))


def extract_voice_archive(archive: Path, dest_dir: Path, voice_id: str) -> tuple[Path, Path]:
    """Extract the .onnx + .onnx.json from a sherpa/piper tarball into dest_dir.

    Returns (onnx_path, json_path) named after voice_id.
    """
    dest_dir.mkdir(parents=True, exist_ok=True)
    onnx_out = dest_dir / f"{voice_id}.onnx"
    json_out = dest_dir / f"{voice_id}.onnx.json"
    with tarfile.open(archive, "r:bz2") as tf:
        members = tf.getmembers()
        onnx_members = [m for m in members
                        if m.name.endswith(".onnx") and not m.name.endswith(".json")]
        json_members = [m for m in members if m.name.endswith(".onnx.json")]
        if not onnx_members or not json_members:
            raise RuntimeError(
                f"archive missing voice files (found: {[m.name for m in members]})")
        # extract to temp names then move (tar members can have arbitrary names)
        tmp_onnx = dest_dir / "_tmp_model.onnx"
        tmp_json = dest_dir / "_tmp_model.onnx.json"
        for member, tmp in ((onnx_members[0], tmp_onnx), (json_members[0], tmp_json)):
            with tf.extractfile(member) as src, open(tmp, "wb") as out:
                shutil.copyfileobj(src, out)  # type: ignore[arg-type]
        tmp_onnx.replace(onnx_out)
        tmp_json.replace(json_out)
    archive.unlink(missing_ok=True)
    return onnx_out, json_out


def verify_bz2(path: Path) -> bool:
    """Cheap sanity check that a .bz2 is valid (raises on corrupt data)."""
    with open(path, "rb") as fh, bz2.BZ2File(fh) as zf:
        zf.read(64)
    return True
