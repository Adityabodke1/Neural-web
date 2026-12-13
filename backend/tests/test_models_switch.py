"""Model switching must be real: verified and never silently swapped.

Run: .venv/bin/python -m pytest backend/tests/test_models_switch.py -v
"""
from __future__ import annotations

from backend.cli.commands import chat_cmd, models_cmd


MODELS = [
    {"id": "groq/openai/gpt-oss-20b", "provider_id": "groq",
     "model_id": "openai/gpt-oss-20b", "enabled": 1, "is_default": 1},
    {"id": "groq/openai/gpt-oss-120b", "provider_id": "groq",
     "model_id": "openai/gpt-oss-120b", "enabled": 1, "is_default": 0},
    {"id": "openrouter/GLM", "provider_id": "openrouter",
     "model_id": "GLM", "enabled": 1, "is_default": 0},
]


def _patch(monkeypatch, test_result):
    monkeypatch.setattr(models_cmd.pm, "list_models",
                        lambda provider_id=None: list(MODELS))
    changed: dict = {}
    monkeypatch.setattr(models_cmd.pm, "set_default_model",
                        lambda ref: changed.setdefault("ref", ref))
    monkeypatch.setattr(models_cmd, "test_model_ref",
                        lambda ref: test_result)
    return changed


def test_match_20b_does_not_pick_120b(monkeypatch):
    # Keep this deterministic: the live DB may also contain an unrelated model
    # whose id ends in "120b" (e.g. a provider catalog import).
    monkeypatch.setattr(models_cmd.pm, "list_models",
                        lambda provider_id=None: list(MODELS))
    assert [m["id"] for m in models_cmd.match_models("20b")] == [
        "groq/openai/gpt-oss-20b"]
    assert [m["id"] for m in models_cmd.match_models("120b")] == [
        "groq/openai/gpt-oss-120b"]


def test_switch_only_activates_a_model_that_really_works(monkeypatch):
    changed = _patch(monkeypatch, {"ok": True, "latency_ms": 42, "reply": "OK"})
    assert models_cmd.model_switch_ui("120b", "/model") == \
        "groq/openai/gpt-oss-120b"
    assert changed["ref"] == "groq/openai/gpt-oss-120b"


def test_failed_direct_test_keeps_the_previous_model(monkeypatch):
    changed = _patch(monkeypatch, {"ok": False,
                                   "error": "402 Payment Required"})
    assert models_cmd.model_switch_ui("GLM", "/model") == ""
    assert "ref" not in changed


def test_model_note_shows_actual_and_fallback_reason():
    note = chat_cmd.model_note({
        "model_ref": "groq/openai/gpt-oss-120b",
        "requested_model": "openrouter/GLM",
        "fallback": True,
        "fallback_reason": "402 Payment Required",
        "latency_ms": 510,
    })
    assert "groq/openai/gpt-oss-120b" in note
    assert "openrouter/GLM" in note
    assert "402" in note
    assert "510ms" in note


def test_model_note_is_plain_when_no_fallback():
    note = chat_cmd.model_note({
        "model_ref": "groq/openai/gpt-oss-20b", "latency_ms": 120,
        "requested_model": "groq/openai/gpt-oss-20b", "fallback": False,
    })
    assert "groq/openai/gpt-oss-20b" in note
    assert "120ms" in note
    assert "fallback" not in note.lower()
