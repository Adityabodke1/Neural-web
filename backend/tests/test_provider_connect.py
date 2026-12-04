"""Provider connect/sync flow: saving a key must import the live catalog and
select a default model even when the paid chat test cannot complete.

Run: .venv/bin/python -m pytest backend/tests/test_provider_connect.py -v
"""
from __future__ import annotations

import asyncio

from backend.app.api import providers as api
from backend.app.providers import manager as pm


def test_sync_imports_models_even_when_live_test_fails(monkeypatch):
    calls: dict = {}
    provider = {"id": "openrouter", "api_key_present": True, "enabled": 1}

    monkeypatch.setattr(pm, "get_provider", lambda pid: dict(provider))
    monkeypatch.setattr(
        pm, "fetch_provider_catalog",
        lambda pid: [{"model_id": "free/x:free", "label": "x", "context_tokens": 1000}])
    monkeypatch.setattr(
        pm, "import_catalog_models",
        lambda pid, catalog=None, prefixes=[]:
            calls.__setitem__("imported", len(catalog or [])) or len(catalog or []))
    monkeypatch.setattr(pm, "list_models", lambda pid=None: [{"id": "openrouter/free/x:free"}])
    monkeypatch.setattr(pm, "ensure_default_model", lambda pid=None: "openrouter/free/x:free")

    async def fake_test(pid, mid=""):
        calls["test_model"] = mid
        return {"ok": False, "error": "402 Payment Required"}

    monkeypatch.setattr(pm, "test_connection", fake_test)

    r = asyncio.run(api._sync_provider("openrouter", run_test=True))
    assert r["imported"] == 1
    assert r["models"] == 1
    assert r["default_model"] == "openrouter/free/x:free"
    # The 402 is a warning, not a reason to throw the imported models away.
    assert r["ok"] is True
    assert "402" in r["error"]
    # The test must receive the raw model id, not the provider-prefixed ref.
    assert calls["test_model"] == "free/x:free"


def test_sync_without_key_reports_clearly(monkeypatch):
    monkeypatch.setattr(pm, "get_provider",
                        lambda pid: {"id": pid, "api_key_present": False, "enabled": 1})
    r = asyncio.run(api._sync_provider("openrouter", run_test=False))
    assert r["ok"] is False
    assert "No API key" in r["error"]


def test_connect_stores_key_and_enables_provider(monkeypatch):
    saved: dict = {}
    provider = {"id": "openrouter", "api_key_present": True, "enabled": 1}

    def fake_update(pid, **kw):
        saved.update(kw)
        return provider

    monkeypatch.setattr(pm, "get_provider", lambda pid: dict(provider))
    monkeypatch.setattr(pm, "update_provider", fake_update)
    monkeypatch.setattr(pm, "fetch_provider_catalog", lambda pid: [])
    monkeypatch.setattr(pm, "import_catalog_models", lambda pid, catalog=None, prefixes=[]: 0)
    monkeypatch.setattr(pm, "list_models", lambda pid=None: [])
    monkeypatch.setattr(pm, "ensure_default_model", lambda pid=None: "")

    r = asyncio.run(api.connect_provider(
        "openrouter", api.ProviderConnect(api_key="sk-test", test=False)))
    assert saved["api_key"] == "sk-test"
    assert saved["enabled"] is True
    assert r["ok"] is False  # no catalog models came back
