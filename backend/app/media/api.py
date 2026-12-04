"""Image & video generation API."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from . import service as media

router = APIRouter(prefix="/api/media", tags=["media"])


class MediaKey(BaseModel):
    api_key: str = Field(min_length=1, max_length=400)


class GenerateRequest(BaseModel):
    kind: Literal["image", "video"] = "image"
    provider: str = Field(min_length=1, max_length=60)
    model: str = ""
    prompt: str = Field(min_length=1, max_length=4000)
    width: int = 1024
    height: int = 1024
    duration: int = 4


@router.get("/providers")
async def list_providers():
    return media.list_providers()


@router.post("/providers/{provider_id}/key")
async def save_key(provider_id: str, req: MediaKey):
    try:
        return media.save_key(provider_id, req.api_key)
    except media.MediaError as e:
        raise HTTPException(404, str(e))


@router.delete("/providers/{provider_id}/key")
async def delete_key(provider_id: str):
    media.delete_key(provider_id)
    return {"deleted": True}


@router.post("/generate")
async def generate(req: GenerateRequest):
    try:
        return media.start_job(req.model_dump())
    except media.MediaError as e:
        raise HTTPException(422, str(e))


@router.get("/jobs/{job_id}")
async def job(job_id: str):
    found = media.get_job(job_id)
    if not found:
        raise HTTPException(404, "job not found")
    return found


@router.get("/history")
async def history(limit: int = 60):
    return {"items": media.history(limit)}


@router.get("/file/{name}")
async def file(name: str):
    path = media.file_path(name)
    if not path:
        raise HTTPException(404, "file not found")
    suffix = path.suffix.lower()
    media_type = {
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
        ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
        ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
    }.get(suffix)
    return FileResponse(path, media_type=media_type)
