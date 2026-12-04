"""Chat attachments: files become text, images become vision parts."""
from __future__ import annotations

import base64

import pytest
from fastapi import HTTPException

from backend.app.api.chat import Attachment, _user_content
from backend.app.providers.adapter import _gemini_parts


def _att(name: str, mime: str, raw: bytes) -> Attachment:
    return Attachment(name=name, mime=mime,
                      data=base64.b64encode(raw).decode(), size=len(raw))


def test_text_attachment_is_inlined():
    content = _user_content("summarize", [_att("notes.txt", "text/plain", b"hello")])
    assert isinstance(content, str)
    assert "hello" in content
    assert "notes.txt" in content


def test_image_attachment_becomes_vision_part():
    content = _user_content(
        "what is this", [_att("shot.png", "image/png", b"\x89PNG\r\n\x1a\nxx")])
    assert isinstance(content, list)
    assert content[0] == {"type": "text", "text": "what is this"}
    assert content[1]["type"] == "image_url"
    assert content[1]["image_url"]["url"].startswith("data:image/png;base64,")


def test_invalid_base64_is_rejected():
    bad = Attachment(name="x.txt", mime="text/plain", data="not base64!!")
    with pytest.raises(HTTPException) as exc:
        _user_content("hi", [bad])
    assert exc.value.status_code == 422


def test_oversized_attachment_is_rejected():
    big = Attachment(name="big.bin", mime="application/octet-stream",
                     data=base64.b64encode(b"x" * (8 * 1024 * 1024 + 1)).decode())
    with pytest.raises(HTTPException) as exc:
        _user_content("hi", [big])
    assert exc.value.status_code == 413


def test_gemini_converts_data_url_images():
    parts = _gemini_parts([
        {"type": "text", "text": "look"},
        {"type": "image_url",
         "image_url": {"url": "data:image/jpeg;base64,AAAA"}},
    ])
    assert parts[0] == {"text": "look"}
    assert parts[1] == {"inlineData": {"mimeType": "image/jpeg", "data": "AAAA"}}
