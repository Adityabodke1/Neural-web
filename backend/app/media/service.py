"""Image & video generation service.

Long jobs run in a background thread so the HTTP request returns immediately.
Generated files live in ``<data_dir>/generated`` and are served by the API.
API keys are stored with the same secret store as chat providers, namespaced
with a ``media_`` prefix so they never appear in the chat model list.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import random
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from ..config import settings
from ..providers import secrets_store
from .registry import BY_ID, MEDIA_PROVIDERS

log = logging.getLogger("neuralweb.media")

GENERATED_DIR = settings.data_dir / "generated"

_ENV_KEYS = {
    "pollinations": ("POLLINATIONS_API_KEY",),
    "huggingface": ("HF_TOKEN", "HUGGINGFACE_API_KEY", "HUGGING_FACE_HUB_TOKEN"),
    "together": ("TOGETHER_API_KEY",),
}

_DEFAULT_IMAGE = {
    "pollinations": "black-forest-labs/flux.1-schnell",
    "huggingface": "stabilityai/stable-diffusion-3-medium-diffusers",
    "together": "black-forest-labs/FLUX.1-schnell-Free",
}
_DEFAULT_VIDEO = {
    "pollinations": "google/veo-3.1-fast",
    "huggingface": "Wan-AI/Wan2.2-TI2V-5B",
}

_JOBS: dict[str, dict] = {}
_MAX_JOBS = 60


class MediaError(Exception):
    pass


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------- keys

def _env_key(provider_id: str) -> str:
    for name in _ENV_KEYS.get(provider_id, ()):
        value = os.environ.get(name, "").strip()
        if value:
            return value
    return ""


def _key(provider_id: str) -> str:
    env = _env_key(provider_id)
    if env:
        return env
    return secrets_store.get_key(f"media_{provider_id}")


def _key_source(provider_id: str) -> str:
    if _env_key(provider_id):
        return "env"
    key = secrets_store.get_key(f"media_{provider_id}")
    if not key:
        return "none"
    # get_key prefers keyring, then the DB fallback.
    return "keyring" if secrets_store.keyring_available() else "database"


def _require_key(provider_id: str) -> str:
    key = _key(provider_id)
    if not key:
        name = BY_ID.get(provider_id, {}).get("name", provider_id)
        raise MediaError(
            f"{name} needs an API key. Paste a free key in the Create page first."
        )
    return key


def save_key(provider_id: str, api_key: str) -> dict:
    if provider_id not in BY_ID:
        raise MediaError(f"unknown media provider {provider_id}")
    source = secrets_store.store_key(f"media_{provider_id}", api_key.strip())
    return {"provider": provider_id, "key_source": source}


def delete_key(provider_id: str) -> None:
    secrets_store.delete_key(f"media_{provider_id}")


def list_providers() -> list[dict]:
    out = []
    for p in MEDIA_PROVIDERS:
        key = _key(p["id"])
        out.append({
            **p,
            "api_key_present": bool(key),
            "api_key_masked": secrets_store.mask(key),
            "key_source": _key_source(p["id"]),
        })
    return out


# ---------------------------------------------------------------- jobs

def start_job(payload: dict) -> dict:
    kind = payload.get("kind", "image")
    provider_id = payload.get("provider", "")
    if kind not in ("image", "video"):
        raise MediaError("kind must be 'image' or 'video'")
    provider = BY_ID.get(provider_id)
    if not provider:
        raise MediaError(f"unknown media provider {provider_id}")
    if kind not in provider["kinds"]:
        raise MediaError(f"{provider['name']} does not support {kind}")

    prompt = (payload.get("prompt") or "").strip()
    if not prompt:
        raise MediaError("prompt is required")
    if len(prompt) > 4000:
        raise MediaError("prompt is too long (max 4000 characters)")

    model = (payload.get("model") or "").strip()
    if not model:
        model = (_DEFAULT_IMAGE if kind == "image" else _DEFAULT_VIDEO).get(
            provider_id, "")

    job = {
        "id": uuid.uuid4().hex[:12],
        "kind": kind,
        "provider": provider_id,
        "model": model,
        "prompt": prompt,
        "width": _clamp(int(payload.get("width") or 1024), 256, 1536),
        "height": _clamp(int(payload.get("height") or 1024), 256, 1536),
        "duration": _clamp(int(payload.get("duration") or 4), 2, 8),
        "status": "queued",
        "error": "",
        "result": None,
        "created_at": utcnow(),
        "finished_at": "",
        "elapsed_ms": 0,
    }
    _JOBS[job["id"]] = job
    _prune_jobs()
    try:
        loop = asyncio.get_running_loop()
        loop.create_task(_run_job(job))
    except RuntimeError:  # pragma: no cover - only outside an event loop
        asyncio.run(_run_job(job))
    return public_job(job)


async def _run_job(job: dict) -> None:
    started = time.monotonic()
    job["status"] = "running"
    try:
        result = await asyncio.to_thread(_generate_sync, job)
        job["result"] = result
        job["status"] = "done"
    except Exception as e:
        log.warning("media job %s failed: %s", job["id"], str(e)[:300])
        job["error"] = str(e)[:500]
        job["status"] = "error"
    finally:
        job["elapsed_ms"] = int((time.monotonic() - started) * 1000)
        job["finished_at"] = utcnow()


def get_job(job_id: str) -> dict | None:
    job = _JOBS.get(job_id)
    return public_job(job) if job else None


def public_job(job: dict) -> dict:
    return {k: v for k, v in job.items() if not k.startswith("_")}


def _prune_jobs() -> None:
    if len(_JOBS) <= _MAX_JOBS:
        return
    finished = sorted(
        (j for j in _JOBS.values() if j["status"] in ("done", "error")),
        key=lambda j: j["created_at"],
    )
    for job in finished[: len(_JOBS) - _MAX_JOBS]:
        _JOBS.pop(job["id"], None)


# ---------------------------------------------------------------- generation

def _generate_sync(job: dict) -> dict:
    if job["kind"] == "image":
        if job["provider"] == "pollinations":
            return _pollinations_image(job)
        if job["provider"] == "huggingface":
            return _huggingface_image(job)
        if job["provider"] == "together":
            return _together_image(job)
    else:
        if job["provider"] == "pollinations":
            return _pollinations_video(job)
        if job["provider"] == "huggingface":
            return _huggingface_video(job)
    raise MediaError(f"{job['provider']} cannot generate {job['kind']}")


def _pollinations_image(job: dict) -> dict:
    prompt = quote(job["prompt"], safe="")
    key = _key("pollinations")
    if key:
        url = f"https://gen.pollinations.ai/image/{prompt}"
        params = {
            "model": job["model"],
            "width": job["width"],
            "height": job["height"],
            "seed": random.randint(1, 2_000_000_000),
            "nologo": "true",
        }
        headers = {"Authorization": f"Bearer {key}"}
        data, mime = _get_binary(url, headers=headers, params=params, timeout=300)
        return _save(data, mime, job)

    # No key: the classic endpoint is free but heavily rate-limited.
    url = f"https://image.pollinations.ai/prompt/{prompt}"
    params = {
        "width": min(job["width"], 768),
        "height": min(job["height"], 768),
        "seed": random.randint(1, 2_000_000_000),
        "nologo": "true",
    }
    data, mime = _get_binary(url, headers={}, params=params, timeout=180)
    return _save(data, mime, job)


def _pollinations_video(job: dict) -> dict:
    key = _require_key("pollinations")
    url = f"https://gen.pollinations.ai/video/{quote(job['prompt'], safe='')}"
    params = {"model": job["model"], "duration": job["duration"]}
    headers = {"Authorization": f"Bearer {key}"}
    data, mime = _get_binary(url, headers=headers, params=params, timeout=900)
    return _save(data, mime or "video/mp4", job)


def _huggingface_image(job: dict) -> dict:
    key = _require_key("huggingface")
    url = ("https://router.huggingface.co/hf-inference/models/"
           + quote(job["model"], safe="/"))
    payload = {
        "inputs": job["prompt"],
        "parameters": {"width": job["width"], "height": job["height"]},
    }
    data, mime = _post_binary(url, key, payload, timeout=600)
    return _save(data, mime, job)


def _huggingface_video(job: dict) -> dict:
    key = _require_key("huggingface")
    url = ("https://router.huggingface.co/hf-inference/models/"
           + quote(job["model"], safe="/"))
    payload = {"inputs": job["prompt"]}
    data, mime = _post_binary(url, key, payload, timeout=900)
    return _save(data, mime or "video/mp4", job)


def _together_image(job: dict) -> dict:
    key = _require_key("together")
    payload = {
        "model": job["model"],
        "prompt": job["prompt"],
        "width": job["width"],
        "height": job["height"],
        "steps": 4,
        "n": 1,
        "response_format": "b64_json",
    }
    try:
        resp = httpx.post(
            "https://api.together.xyz/v1/images/generations",
            json=payload,
            headers={"Authorization": f"Bearer {key}"},
            timeout=600,
        )
    except Exception as e:
        raise MediaError(f"Together request failed: {e}") from e
    if resp.status_code >= 400:
        raise MediaError(_response_error(resp))
    try:
        item = (resp.json().get("data") or [])[0]
    except Exception as e:
        raise MediaError(f"Together returned an unexpected response: {e}") from e
    if item.get("b64_json"):
        data = base64.b64decode(item["b64_json"])
        return _save(data, "image/png", job)
    if item.get("url"):
        data, mime = _get_binary(item["url"], headers={}, timeout=180)
        return _save(data, mime, job)
    raise MediaError("Together returned no image")


# ---------------------------------------------------------------- HTTP helpers

def _get_binary(url: str, *, headers: dict, params: dict | None = None,
                timeout: float = 300) -> tuple[bytes, str]:
    try:
        with httpx.Client(follow_redirects=True, timeout=timeout) as client:
            resp = client.get(url, headers=headers, params=params)
    except Exception as e:
        raise MediaError(f"request failed: {e}") from e
    return _binary_or_error(resp)


def _post_binary(url: str, key: str, payload: dict,
                 timeout: float = 600) -> tuple[bytes, str]:
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    last_error = ""
    for attempt in range(2):
        try:
            resp = httpx.post(url, json=payload, headers=headers, timeout=timeout)
        except Exception as e:
            raise MediaError(f"request failed: {e}") from e
        if resp.status_code < 400 and _is_media(resp.headers.get("content-type", "")):
            return resp.content, resp.headers.get("content-type", "")
        last_error = _response_error(resp)
        # Hugging Face returns 503 + estimated_time while a cold model loads.
        if resp.status_code == 503 and attempt == 0:
            wait = 10.0
            try:
                wait = min(float(resp.json().get("estimated_time", 10)), 30.0)
            except Exception:
                pass
            time.sleep(wait)
            continue
        raise MediaError(last_error)
    raise MediaError(last_error or "provider returned no media")


def _binary_or_error(resp: httpx.Response) -> tuple[bytes, str]:
    mime = resp.headers.get("content-type", "").split(";")[0].strip().lower()
    if resp.status_code >= 400 or not _is_media(mime):
        raise MediaError(_response_error(resp))
    return resp.content, mime


def _is_media(mime: str) -> bool:
    mime = (mime or "").split(";")[0].strip().lower()
    return mime.startswith("image/") or mime.startswith("video/") or \
        mime in ("application/octet-stream", "binary/octet-stream")


def _response_error(resp: httpx.Response) -> str:
    try:
        data = resp.json()
    except Exception:
        text = (resp.text or "").strip()
        return text[:300] or f"HTTP {resp.status_code}"
    if isinstance(data, dict):
        for key in ("error", "message", "detail", "error_message"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value[:300]
            if isinstance(value, dict):
                msg = value.get("message") or value.get("detail")
                if isinstance(msg, str) and msg.strip():
                    return msg[:300]
    return json.dumps(data)[:300]


# ---------------------------------------------------------------- files

def _save(data: bytes, mime: str, job: dict) -> dict:
    if not data:
        raise MediaError("provider returned an empty file")
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    ext = _extension(mime, job["kind"], data)
    name = f"{job['kind']}-{int(time.time())}-{job['id']}.{ext}"
    path = GENERATED_DIR / name
    path.write_bytes(data)
    meta = {
        "file": name,
        "kind": job["kind"],
        "provider": job["provider"],
        "model": job["model"],
        "prompt": job["prompt"],
        "width": job["width"],
        "height": job["height"],
        "duration": job["duration"],
        "mime": mime,
        "bytes": len(data),
        "created_at": job["created_at"],
    }
    (GENERATED_DIR / f"{name}.json").write_text(json.dumps(meta, indent=2))
    return {
        "file": name,
        "url": f"/api/media/file/{name}",
        "mime": mime,
        "bytes": len(data),
    }


def _extension(mime: str, kind: str, data: bytes) -> str:
    mime = (mime or "").split(";")[0].strip().lower()
    known = {
        "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png",
        "image/webp": "webp", "image/gif": "gif", "image/avif": "avif",
        "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
    }
    if mime in known:
        return known[mime]
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[4:8] == b"ftyp":
        return "mp4"
    return "mp4" if kind == "video" else "png"


def file_path(name: str) -> Path | None:
    if not name or "/" in name or "\\" in name or ".." in name:
        return None
    path = GENERATED_DIR / name
    return path if path.is_file() else None


def history(limit: int = 60) -> list[dict]:
    if not GENERATED_DIR.is_dir():
        return []
    rows: list[dict] = []
    for meta_file in GENERATED_DIR.glob("*.json"):
        try:
            meta = json.loads(meta_file.read_text())
        except Exception:
            continue
        name = meta.get("file", "")
        if not name or not (GENERATED_DIR / name).is_file():
            continue
        rows.append({**meta, "url": f"/api/media/file/{name}"})
    rows.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    return rows[: max(1, min(limit, 200))]


def _clamp(value: int, low: int, high: int) -> int:
    return max(low, min(high, value))
