"""Provider registry + runtime add/remove of arbitrary providers.

Run: .venv/bin/python -m pytest backend/tests/test_provider_registry.py -v
"""
from __future__ import annotations

import asyncio

import pytest

from backend.app import config
from backend.app.api import providers as api
from backend.app.database import database
from backend.app.providers import manager as pm
from backend.app.providers import registry
from backend.app.providers import secrets_store


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    """Isolated sqlite DB so creating/removing providers never touches real data."""
    monkeypatch.setattr(config.settings, "DATABASE_URL",
                        f"sqlite:///{tmp_path / 'providers.db'}")
    monkeypatch.setattr(secrets_store, "_keyring", None)   # force DB key storage
    database.close_thread_conn()
    database.init_db()
    pm.bootstrap_from_env()
    yield
    database.close_thread_conn()


def test_registry_entries_are_unique_and_valid():
    ids = [p["id"] for p in registry.BUILTIN_PROVIDERS]
    assert len(ids) == len(set(ids))
    assert {"openrouter", "groq", "gemini", "ollama", "custom"}.issubset(ids)
    for p in registry.BUILTIN_PROVIDERS:
        assert p["kind"] in {"openai_compat", "gemini"}
        if p["id"] != "custom":
            assert p["base_url"].startswith(("http://", "https://")), p["id"]
        assert p["name"]


def test_local_endpoint_detection():
    assert pm._is_local_url("http://localhost:11434/v1")
    assert pm._is_local_url("http://127.0.0.1:1234/v1")
    assert pm._is_local_url("https://[::1]:8000/v1")
    assert not pm._is_local_url("https://api.groq.com/openai/v1")
    assert not pm._is_local_url("")


def test_create_and_delete_runtime_provider(temp_db):
    p = pm.create_provider("orcarouter", "Orca Router", "openai_compat",
                           "https://api.orcarouter.ai/v1", api_key="sk-orca-test-key")
    assert p["id"] == "orcarouter"
    assert p["builtin"] is False
    assert p["api_key_present"] is True
    assert p["api_key_masked"].startswith("sk-orc")
    assert any(x["id"] == "orcarouter" for x in pm.list_providers())

    assert pm.delete_provider("orcarouter") is True
    assert pm.get_provider("orcarouter") is None


def test_create_provider_validation(temp_db):
    with pytest.raises(ValueError):
        pm.create_provider("Bad Id!", "x", "openai_compat", "https://x/v1")
    with pytest.raises(ValueError):
        pm.create_provider("openrouter", "x", "openai_compat", "https://x/v1")
    with pytest.raises(ValueError):
        pm.create_provider("thing", "x", "not_a_kind", "https://x/v1")
    with pytest.raises(ValueError):
        pm.create_provider("thing", "x", "openai_compat", "ftp://x/v1")
    with pytest.raises(ValueError):
        pm.create_provider("thing", "x", "openai_compat", "")


def test_create_provider_normalises_chat_completions_suffix(temp_db):
    p = pm.create_provider("routerx", "Router X", "openai_compat",
                           "https://router.example/v1/chat/completions")
    assert p["base_url"] == "https://router.example/v1"


def test_builtin_provider_cannot_be_deleted(temp_db):
    with pytest.raises(ValueError):
        pm.delete_provider("groq")


def test_api_add_provider_without_network(temp_db, monkeypatch):
    called: dict = {}

    async def fake_sync(pid, **kwargs):
        called["pid"] = pid
        return {"ok": True, "imported": 0, "models": 0, "error": ""}

    monkeypatch.setattr(api, "_sync_provider", fake_sync)
    r = asyncio.run(api.create_provider(api.ProviderCreate(
        id="newrouter", name="New Router", kind="openai_compat",
        base_url="https://new.example/v1", api_key="sk-test", test=False)))
    assert r["provider"]["id"] == "newrouter"
    assert called["pid"] == "newrouter"


def test_custom_endpoint_mis_paste_is_repaired(temp_db):
    # Simulate a key pasted into the "custom" endpoint field.
    with database.db() as conn:
        conn.execute("UPDATE providers SET base_url='sk-orca-abcdefghijklmnop'"
                     " WHERE id='custom'")
    pm.bootstrap_from_env()
    p = pm.get_provider("custom")
    assert p["base_url"] == ""
    assert p["api_key_present"] is True     # recovered into the key store


def test_register_custom_provider_from_url_only(temp_db):
    """The quick custom path needs no invented id or display name."""
    p = pm.register_custom_provider(
        base_url="https://api.lab.example/v1", api_key="sk-lab-123", name="")

    assert p["id"] == "api-lab-example"
    assert p["builtin"] is False
    assert p["api_key_present"] is True
    assert p["base_url"] == "https://api.lab.example/v1"


def test_register_custom_provider_ids_are_unique(temp_db):
    a = pm.register_custom_provider(
        base_url="https://api.lab.example/v1", api_key="k1")
    b = pm.register_custom_provider(
        base_url="https://api.lab.example/v1", api_key="k2")

    assert a["id"] != b["id"]
    assert {a["id"], b["id"]} == {"api-lab-example", "api-lab-example-2"}


def test_custom_api_works_without_model_catalog(temp_db, monkeypatch):
    """Experimental labs often have no /models endpoint: a typed model id
    must still connect, and the catalog failure is only a warning."""
    def no_catalog(pid):
        raise RuntimeError("404 not found")

    monkeypatch.setattr(pm, "fetch_provider_catalog", no_catalog)

    r = asyncio.run(api.create_custom_provider(api.CustomProviderCreate(
        base_url="https://api.lab.example/v1", api_key="sk-test",
        model_id="lab-1", name="Lab")))

    assert r["ok"] is True
    assert [m["model_id"] for m in r["models"]] == ["lab-1"]
    assert "Could not list models" in r["error"]


def test_custom_api_without_catalog_or_model_reports_clearly(temp_db, monkeypatch):
    monkeypatch.setattr(pm, "fetch_provider_catalog",
                        lambda pid: (_ for _ in ()).throw(RuntimeError("404")))

    r = asyncio.run(api.create_custom_provider(api.CustomProviderCreate(
        base_url="https://api.lab.example/v1", api_key="sk-test")))

    assert r["ok"] is False
    assert "Add a model id" in r["error"]
