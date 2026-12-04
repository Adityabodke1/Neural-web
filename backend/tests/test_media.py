"""Media generation: provider registry, file storage and error handling."""
from __future__ import annotations

import httpx
import pytest

from backend.app.media import service


def test_registry_has_free_image_and_video_providers():
    providers = {p["id"]: p for p in service.list_providers()}
    assert {"pollinations", "huggingface", "together"} <= set(providers)
    assert "image" in providers["pollinations"]["kinds"]
    assert "video" in providers["pollinations"]["kinds"]
    assert "video" in providers["huggingface"]["kinds"]
    assert providers["together"]["kinds"] == ["image"]
    assert providers["pollinations"]["free_tier"] is True


def test_start_job_rejects_unsupported_kind():
    with pytest.raises(service.MediaError):
        service.start_job({"kind": "video", "provider": "together", "prompt": "x"})
    with pytest.raises(service.MediaError):
        service.start_job({"kind": "image", "provider": "nope", "prompt": "x"})
    with pytest.raises(service.MediaError):
        service.start_job({"kind": "image", "provider": "pollinations", "prompt": ""})


def test_save_history_and_path_safety(tmp_path, monkeypatch):
    monkeypatch.setattr(service, "GENERATED_DIR", tmp_path)
    job = {
        "id": "abc123", "kind": "image", "provider": "pollinations",
        "model": "m", "prompt": "a circle", "width": 512, "height": 512,
        "duration": 4, "created_at": "2026-01-01T00:00:00+00:00",
    }
    result = service._save(b"\x89PNG\r\n\x1a\npayload", "image/png", job)
    assert result["mime"] == "image/png"
    assert result["url"].endswith(result["file"])
    assert service.file_path(result["file"]).is_file()
    assert service.file_path("../secret") is None
    assert service.file_path("missing.png") is None

    rows = service.history()
    assert rows and rows[0]["file"] == result["file"]
    assert rows[0]["prompt"] == "a circle"


def test_extension_sniffs_magic_bytes():
    assert service._extension("", "image", b"\xff\xd8\xff\xe0") == "jpg"
    assert service._extension("", "image", b"\x89PNG\r\n\x1a\n") == "png"
    assert service._extension("", "video", b"\x00\x00\x00\x18ftypmp42") == "mp4"


def test_provider_errors_are_readable():
    resp = httpx.Response(
        402, json={"error": {"message": "payment required"}},
        request=httpx.Request("GET", "https://example.test"),
    )
    assert service._response_error(resp) == "payment required"
    resp2 = httpx.Response(
        503, text="try later",
        request=httpx.Request("GET", "https://example.test"),
    )
    assert service._response_error(resp2) == "try later"
