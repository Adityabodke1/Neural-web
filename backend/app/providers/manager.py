"""Provider & model manager: runtime CRUD, connection testing, model routing.

All configuration lives in the database (providers + ai_models tables), added
by the user via CLI or dashboard. Nothing is hardcoded except the built-in
provider definitions (which carry no keys and no default model IDs).
"""
from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone
from typing import Optional
from urllib.parse import urlparse

from ..database.database import db, init_db
from .adapter import AdapterError, build_adapter, parse_json_loose
from .registry import BUILTIN_BY_ID
from . import secrets_store

log = logging.getLogger("neuralweb.providers")


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------- providers

def bootstrap_from_env() -> None:
    """Ensure built-in providers exist and register any keys present in .env."""
    init_db()
    for pid, meta in BUILTIN_BY_ID.items():
        base_url = meta["base_url"]
        with db() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO providers (id, name, kind, base_url, enabled,"
                " key_source, created_at) VALUES (?,?,?,?,1,'none',?)",
                (pid, meta["name"], meta["kind"], base_url, utcnow()))
        env_key = secrets_store.key_from_env(pid)
        if env_key:
            with db() as conn:
                conn.execute(
                    "UPDATE providers SET key_source='env' WHERE id=? AND key_source='none'",
                    (pid,))
    # Bootstrap a default model from env vars (user-configurable, nothing hardcoded
    # in code: these come from settings → .env).
    from ..config import settings as cfg
    if cfg.has_groq() and not _any_model():
        add_model("groq", cfg.GROQ_MODEL, label=cfg.GROQ_MODEL, is_default=True)
        add_model("groq", cfg.GROQ_FALLBACK_MODEL, label=cfg.GROQ_FALLBACK_MODEL)
    _repair_custom_endpoint()


def _repair_custom_endpoint() -> None:
    """Fix a common mis-paste: an API key entered as the "custom" base URL.

    A key can never be a URL, so the endpoint is cleared. If no key was saved
    yet, the pasted value is moved into the key store instead of being lost.
    """
    p = get_provider("custom")
    if not p:
        return
    url = (p.get("base_url") or "").strip()
    if not url or url.startswith(("http://", "https://")):
        return
    if not p.get("api_key_present") and "://" not in url and len(url) >= 20:
        try:
            update_provider("custom", api_key=url)
        except Exception:                     # noqa: BLE001 - repair is best-effort
            pass
    with db() as conn:
        conn.execute("UPDATE providers SET base_url='' WHERE id='custom'")
    log.warning("cleared invalid 'custom' endpoint (it was not a URL)")


def _any_model() -> bool:
    with db() as conn:
        return conn.execute("SELECT COUNT(*) c FROM ai_models").fetchone()["c"] > 0


def _decorate_provider(d: dict) -> dict:
    key = _provider_key(d)
    meta = BUILTIN_BY_ID.get(d["id"], {})
    d["api_key_present"] = bool(key)
    d["api_key_masked"] = secrets_store.mask(key)
    d["builtin"] = d["id"] in BUILTIN_BY_ID
    d["notes"] = meta.get("notes", "")
    d["keys_url"] = meta.get("keys_url", "")
    d["local"] = bool(meta.get("local"))
    d.pop("_db_row", None)
    return d


def list_providers() -> list[dict]:
    with db() as conn:
        rows = conn.execute("SELECT * FROM providers ORDER BY id").fetchall()
    return [_decorate_provider(dict(r)) for r in rows]


def get_provider(provider_id: str) -> Optional[dict]:
    with db() as conn:
        row = conn.execute("SELECT * FROM providers WHERE id=?", (provider_id,)).fetchone()
    if not row:
        return None
    return _decorate_provider(dict(row))


_PROVIDER_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{1,40}$")
_PROVIDER_KINDS = {"openai_compat", "gemini"}


def create_provider(provider_id: str, name: str, kind: str, base_url: str,
                    *, notes: str = "", api_key: Optional[str] = None) -> dict:
    """Add a provider at runtime (any OpenAI-compatible router or Gemini).

    This is what makes "any provider" possible without editing code: the user
    supplies the id, display name and base URL from the provider's docs.
    """
    pid = (provider_id or "").strip().lower()
    if not _PROVIDER_ID.match(pid):
        raise ValueError(
            "provider id must be 2-41 chars: lowercase letters, digits, '-' or '_'")
    if pid in BUILTIN_BY_ID:
        raise ValueError(f"provider {pid} already exists")
    if get_provider(pid):
        raise ValueError(f"provider {pid} already exists")
    kind = (kind or "openai_compat").strip()
    if kind not in _PROVIDER_KINDS:
        raise ValueError(f"unsupported provider kind: {kind}")
    base_url = (base_url or "").strip()
    if not base_url:
        raise ValueError("base_url is required")
    if not re.match(r"^https?://", base_url):
        raise ValueError("base_url must start with http:// or https://")
    if base_url.endswith("/chat/completions"):
        base_url = base_url[: -len("/chat/completions")]
    with db() as conn:
        conn.execute(
            "INSERT INTO providers (id, name, kind, base_url, enabled, key_source,"
            " created_at) VALUES (?,?,?,?,1,'none',?)",
            (pid, (name or pid).strip()[:120], kind, base_url, utcnow()))
    if api_key:
        update_provider(pid, api_key=api_key)
    log.info("added provider %s (%s)", pid, base_url)
    return get_provider(pid) or {}


def _slugify_provider_id(name: str, base_url: str) -> str:
    """Pick a readable, unique id for a quick custom endpoint."""
    host = ""
    try:
        host = (urlparse(base_url).hostname or "").replace(".", "-")
    except ValueError:
        host = ""
    raw = (name or host or "custom").strip().lower()
    slug = re.sub(r"[^a-z0-9_-]+", "-", raw).strip("-_")[:30] or "custom"
    if not re.match(r"^[a-z0-9]", slug):
        slug = f"custom-{slug}"
    pid = slug
    n = 2
    while pid in BUILTIN_BY_ID or get_provider(pid):
        pid = f"{slug}-{n}"
        n += 1
    return pid


def register_custom_provider(*, base_url: str, api_key: str, name: str = "",
                             kind: str = "openai_compat") -> dict:
    """Add an arbitrary endpoint from just a base URL + key.

    Unlike ``create_provider`` the user never has to invent an id or display
    name: a unique one is derived from the host/name. This is the "custom API"
    path for experimental/private endpoints that are not in the registry.
    """
    pid = _slugify_provider_id(name, base_url)
    return create_provider(pid, name or pid, kind, base_url, api_key=api_key)


def delete_provider(provider_id: str) -> bool:
    """Remove a user-added provider, its key and its imported models.

    Built-in providers cannot be deleted (they can be disabled instead).
    """
    if provider_id in BUILTIN_BY_ID:
        raise ValueError(f"built-in provider {provider_id} cannot be deleted")
    if not get_provider(provider_id):
        return False
    secrets_store.delete_key(provider_id)
    with db() as conn:
        refs = [r["id"] for r in conn.execute(
            "SELECT id FROM ai_models WHERE provider_id=?", (provider_id,))]
        if refs:
            marks = ",".join("?" * len(refs))
            conn.execute(f"DELETE FROM quotas WHERE model_ref IN ({marks})", refs)
            conn.execute(f"DELETE FROM benchmarks WHERE model_ref IN ({marks})", refs)
        conn.execute("DELETE FROM usage_log WHERE provider=?", (provider_id,))
        conn.execute("DELETE FROM ai_models WHERE provider_id=?", (provider_id,))
        cur = conn.execute("DELETE FROM providers WHERE id=?", (provider_id,))
        return cur.rowcount > 0


def update_provider(provider_id: str, *, base_url: Optional[str] = None,
                    enabled: Optional[bool] = None, api_key: Optional[str] = None,
                    name: Optional[str] = None) -> dict:
    with db() as conn:
        row = conn.execute("SELECT * FROM providers WHERE id=?", (provider_id,)).fetchone()
        if not row:
            raise ValueError(f"unknown provider {provider_id}")
        if name is not None:
            conn.execute("UPDATE providers SET name=? WHERE id=?", (name, provider_id))
        if base_url is not None:
            conn.execute("UPDATE providers SET base_url=? WHERE id=?", (base_url, provider_id))
        if enabled is not None:
            conn.execute("UPDATE providers SET enabled=? WHERE id=?", (int(enabled), provider_id))
    if api_key:
        source = secrets_store.store_key(provider_id, api_key)
        with db() as conn:
            conn.execute("UPDATE providers SET key_source=? WHERE id=?", (source, provider_id))
    return get_provider(provider_id)


def remove_provider_key(provider_id: str) -> None:
    secrets_store.delete_key(provider_id)
    with db() as conn:
        conn.execute("UPDATE providers SET key_source='none' WHERE id=?", (provider_id,))


def _provider_key(provider_row: dict) -> str:
    if provider_row.get("key_source") == "env":
        return secrets_store.key_from_env(provider_row["id"])
    return secrets_store.get_key(provider_row["id"], db_value="")


def _is_local_url(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return host in {"localhost", "127.0.0.1", "0.0.0.0", "::1"}


def _adapter_for(provider_id: str):
    p = get_provider(provider_id)
    if not p:
        raise AdapterError(f"unknown provider {provider_id}")
    if not p.get("enabled"):
        raise AdapterError(f"provider {provider_id} is disabled")
    key = _provider_key(p)
    if not key and _is_local_url(p.get("base_url", "")):
        key = "local"          # Ollama / LM Studio / vLLM ignore the key
    if not key:
        raise AdapterError(f"provider {provider_id} has no API key configured")
    return build_adapter(p, key)


# ---------------------------------------------------------------- models

def add_model(provider_id: str, model_id: str, label: str = "",
              context_tokens: int | None = None, is_default: bool = False,
              task: str | None = None, source: str = "manual",
              enrich: bool = True) -> dict:
    if not get_provider(provider_id):
        raise ValueError(f"unknown provider {provider_id}")
    # Enrich with the official context window from the provider's live catalog
    # when the caller didn't specify one (best-effort; stays None if the
    # catalog is unavailable — never guessed). Callers that already hold the
    # catalog (bulk import) pass enrich=False to avoid one fetch per model.
    if context_tokens is None and enrich:
        try:
            for entry in fetch_provider_catalog(provider_id):
                if entry.get("model_id") == model_id and entry.get("context_tokens"):
                    context_tokens = int(entry["context_tokens"])
                    break
        except Exception:
            pass  # catalog fetch failed; context stays unknown, not invented
    ref = f"{provider_id}/{model_id}"
    if is_default:
        with db() as conn:
            conn.execute("UPDATE ai_models SET is_default=0")
    with db() as conn:
        conn.execute(
            "INSERT INTO ai_models (id, provider_id, model_id, label, enabled, is_default,"
            " task, context_tokens, source, created_at) VALUES (?,?,?,?,1,?,?,?,?,?)"
            " ON CONFLICT(id) DO UPDATE SET label=excluded.label, enabled=1,"
            " is_default=excluded.is_default, task=excluded.task,"
            " context_tokens=COALESCE(excluded.context_tokens, ai_models.context_tokens)",
            (ref, provider_id, model_id, label or model_id, int(is_default), task,
             context_tokens, source, utcnow()))
    return get_model(ref)


def list_models(provider_id: str | None = None) -> list[dict]:
    from ..quotas.tracker import quota_tracker
    with db() as conn:
        if provider_id:
            rows = conn.execute(
                "SELECT * FROM ai_models WHERE provider_id=? ORDER BY is_default DESC, id",
                (provider_id,)).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM ai_models ORDER BY is_default DESC, id").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        q = quota_tracker.get_quota(d["id"])
        d["quota"] = q
        out.append(d)
    return out


def get_model(ref: str) -> Optional[dict]:
    with db() as conn:
        row = conn.execute("SELECT * FROM ai_models WHERE id=?", (ref,)).fetchone()
    return dict(row) if row else None


def remove_model(ref: str) -> bool:
    with db() as conn:
        cur = conn.execute("DELETE FROM ai_models WHERE id=?", (ref,))
        return cur.rowcount > 0


def set_default_model(ref: str) -> None:
    if not get_model(ref):
        raise ValueError(f"unknown model {ref}")
    with db() as conn:
        conn.execute("UPDATE ai_models SET is_default=0")
        conn.execute("UPDATE ai_models SET is_default=1, enabled=1 WHERE id=?", (ref,))


def set_model_enabled(ref: str, enabled: bool) -> None:
    with db() as conn:
        conn.execute("UPDATE ai_models SET enabled=? WHERE id=?", (int(enabled), ref))


def set_task_model(ref: str, task: str | None) -> None:
    with db() as conn:
        conn.execute("UPDATE ai_models SET task=? WHERE id=?", (task, ref))


def resolve_model(model_spec: str = "", task: str = "") -> Optional[dict]:
    """Resolve a model reference.

    model_spec:
      - ''            → task-specific model, else default, else first enabled
      - 'auto'        → default model (best available)
      - 'provider/model' → exact ref
      - 'model-id'    → match any provider's model_id
    """
    if model_spec and model_spec != "auto":
        if "/" in model_spec:
            m = get_model(model_spec)
            if m and m.get("enabled"):
                return m
            raise ValueError(f"model {model_spec} is not configured/enabled")
        with db() as conn:
            row = conn.execute(
                "SELECT * FROM ai_models WHERE model_id=? AND enabled=1", (model_spec,)
            ).fetchone()
        if row:
            return dict(row)
        raise ValueError(f"model {model_spec} is not configured")
    if task:
        with db() as conn:
            row = conn.execute(
                "SELECT * FROM ai_models WHERE task=? AND enabled=1", (task,)).fetchone()
        if row:
            return dict(row)
    with db() as conn:
        row = conn.execute(
            "SELECT * FROM ai_models WHERE is_default=1 AND enabled=1").fetchone()
        if not row:
            row = conn.execute(
                "SELECT * FROM ai_models WHERE enabled=1 ORDER BY id LIMIT 1").fetchone()
    return dict(row) if row else None


# ---------------------------------------------------------------- testing

async def test_connection(provider_id: str, model_id: str = "") -> dict:
    """Real connection test: sends a tiny prompt. Never fakes success."""
    try:
        adapter = _adapter_for(provider_id)
    except AdapterError as e:
        return {"ok": False, "error": str(e)}
    mid = model_id or ""
    if not mid:
        try:
            models = adapter.list_models()
        except AdapterError as e:
            return {"ok": False, "error": str(e)}
        # test with a real CHAT model — guard/TTS/embedding models produce
        # meaningless replies and would make a working key look broken
        import re as _re
        skip = _re.compile(
            r"safeguard|prompt-guard|guard-2|whisper|orpheus|tts|embed|"
            r"moderation|distil-whisper|playai", _re.IGNORECASE)
        chat_models = [m["model_id"] for m in models if not skip.search(m["model_id"])]
        mid = chat_models[0] if chat_models else \
            (models[0]["model_id"] if models else "")
    if not mid:
        return {"ok": False, "error": "no model specified and catalog listing returned none"}
    try:
        budget = 512
        try:
            result = adapter.chat(mid, [
                {"role": "user", "content": "Reply with exactly: OK"}],
                temperature=0.0, max_tokens=budget)
        except AdapterError as e:
            # OpenRouter's 402 names the affordable output-token budget; other
            # 402s only say the maximum cost is too high, so try a tiny budget.
            err = str(e)
            m = re.search(r"can only afford\s+(\d+)", err, re.IGNORECASE)
            if m:
                budget = max(32, int(m.group(1)) - 16)
            elif "402" in err or "credit" in err.lower():
                budget = 128
            else:
                raise
            result = adapter.chat(mid, [
                {"role": "user", "content": "Reply with exactly: OK"}],
                temperature=0.0, max_tokens=budget)
        ok = "ok" in (result["content"] or "").lower() or \
            bool((result["content"] or "").strip()) or \
            (result["usage"]["completion_tokens"] > 0 and not result.get("tool_calls"))
        return {"ok": ok, "model": mid, "reply": (result["content"] or "")[:50],
                "latency_ms": result["latency_ms"],
                "usage": result["usage"], "model_ref": result["model_ref"]}
    except AdapterError as e:
        return {"ok": False, "model": mid, "error": str(e)}


def fetch_provider_catalog(provider_id: str) -> list[dict]:
    """List models directly from the provider's API."""
    adapter = _adapter_for(provider_id)
    return adapter.list_models()


def import_catalog_models(provider_id: str, prefixes: list[str] = [],
                          catalog: list[dict] | None = None) -> int:
    """Import provider catalog entries matching prefixes ('' = all).
    Skips known non-chat models (guardrails, TTS, ASR, embeddings) — they
    would only pollute the failover chain. Pass ``catalog`` to reuse a list
    that was already fetched (avoids a second network round-trip)."""
    import re as _re
    skip = _re.compile(
        r"safeguard|prompt-guard|guard-2|whisper|orpheus|tts|embed|moderation|"
        r"distil-whisper|playai", _re.IGNORECASE)
    models = catalog if catalog is not None else fetch_provider_catalog(provider_id)
    n = 0
    for m in models:
        mid = m["model_id"]
        if prefixes and not any(mid.startswith(p) for p in prefixes):
            continue
        if skip.search(mid):
            continue
        add_model(provider_id, mid, label=m.get("label") or mid,
                  context_tokens=m.get("context_tokens"), source="catalog",
                  enrich=False)
        n += 1
    return n


def free_model_ids(provider_id: str) -> set[str]:
    """Verified zero-cost model ids for a provider (currently OpenRouter).

    Uses OpenRouter's public pricing metadata; returns an empty set when the
    provider has no per-model pricing data or the fetch fails. Never guesses.
    """
    if provider_id != "openrouter":
        return set()
    try:
        return {m["model_id"] for m in _openrouter_free_models() if m.get("model_id")}
    except Exception:
        return set()


def ensure_default_model(provider_id: str | None = None) -> str:
    """Make sure an enabled default model exists; return its ref (or '').

    Prefers a verified free model when the provider publishes per-model
    pricing, so a fresh OpenRouter connection does not default to a paid model
    the account cannot afford.
    """
    models = list_models(provider_id)
    for m in models:
        if m.get("is_default") and m.get("enabled"):
            return m["id"]
    enabled = [m for m in models if m.get("enabled")]
    if not enabled:
        return ""
    free_ids = free_model_ids(provider_id) if provider_id else set()
    choice = next((m for m in enabled if m.get("model_id") in free_ids), enabled[0])
    set_default_model(choice["id"])
    return choice["id"]


# ---------------------------------------------------------------- free models

def _openrouter_free_models() -> list[dict]:
    """OpenRouter publishes per-model pricing on its PUBLIC /models endpoint.
    prompt+completion == "0" is authoritative zero-cost API access."""
    import httpx
    try:
        resp = httpx.get("https://openrouter.ai/api/v1/models", timeout=20)
        resp.raise_for_status()
        data = resp.json().get("data", [])
    except Exception as e:
        log.warning("openrouter free-model fetch failed: %s", e)
        return []
    out = []
    for m in data:
        pricing = m.get("pricing") or {}
        try:
            prompt = float(pricing.get("prompt", "1") or "1")
            completion = float(pricing.get("completion", "1") or "1")
        except (TypeError, ValueError):
            continue
        if prompt == 0.0 and completion == 0.0:
            out.append({"provider": "openrouter", "model_id": m.get("id", ""),
                        "context_tokens": m.get("context_length"),
                        "source": "pricing=0/0 (OpenRouter API)"})
    return out


def list_free_models() -> dict:
    """Models with officially verified zero-cost API usage. Auto-refreshed by
    a live fetch on every call — never cached, never guessed.
    Excluded: paid models, trial-credit-only models, and anything whose
    pricing/free eligibility is unknown. Free CONTEXT windows count for
    nothing here — only zero-cost API usage."""
    out: list[dict] = []
    excluded_providers: list[str] = []
    for p in list_providers():
        meta = BUILTIN_BY_ID.get(p["id"], {})
        pid = p["id"]
        if meta.get("pricing_metadata"):
            out.extend(_openrouter_free_models())
        elif meta.get("free_tier") and p["api_key_present"]:
            try:
                models = fetch_provider_catalog(pid)
            except Exception:
                excluded_providers.append(pid)
                continue
            import re as _re
            skip = _re.compile(
                r"safeguard|prompt-guard|guard-2|whisper|orpheus|tts|embed|"
                r"moderation|distil-whisper|playai", _re.IGNORECASE)
            for m in models:
                if skip.search(m["model_id"]):
                    continue
                out.append({"provider": pid, "model_id": m["model_id"],
                            "context_tokens": m.get("context_tokens"),
                            "source": f"{meta.get('free_tier_source', '')} "
                                      f"(provider free tier, rate-limited)"})
        else:
            # no pricing metadata and no verified free tier → hidden entirely
            if p["api_key_present"]:
                excluded_providers.append(pid)
    return {"free": out, "excluded_unknown": excluded_providers}


# bootstrap on import
try:
    bootstrap_from_env()
except Exception as e:  # pragma: no cover
    log.warning("provider bootstrap failed: %s", e)


provider_manager = type("ProviderManager", (), {})  # namespace alias
