"""Providers / models / quotas / benchmarks API."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..benchmarks import harness
from ..providers import manager as pm
from ..quotas.tracker import quota_tracker

router = APIRouter(prefix="/api", tags=["providers"])


# ---------------- providers ----------------

class ProviderUpdate(BaseModel):
    base_url: str | None = None
    enabled: bool | None = None
    api_key: str | None = Field(default=None, max_length=400)
    name: str | None = None


@router.get("/providers")
async def list_providers():
    return pm.list_providers()


@router.patch("/providers/{provider_id}")
async def update_provider(provider_id: str, req: ProviderUpdate):
    try:
        p = pm.update_provider(provider_id, base_url=req.base_url, enabled=req.enabled,
                               api_key=req.api_key, name=req.name)
    except ValueError as e:
        raise HTTPException(404, str(e))
    return p


class ProviderCreate(BaseModel):
    id: str = Field(min_length=2, max_length=41)
    name: str = Field(default="", max_length=120)
    kind: str = "openai_compat"
    base_url: str = Field(min_length=8, max_length=500)
    api_key: str | None = Field(default=None, max_length=400)
    test: bool = True


@router.post("/providers")
async def create_provider(req: ProviderCreate):
    """Add any OpenAI-compatible or Gemini provider at runtime."""
    try:
        p = pm.create_provider(req.id, req.name or req.id, req.kind,
                               req.base_url, api_key=req.api_key)
    except ValueError as e:
        raise HTTPException(422, str(e))
    result: dict = {"provider": p, "sync": None}
    if req.api_key:
        result["sync"] = await _sync_provider(p["id"], run_test=req.test)
    return result


class CustomProviderCreate(BaseModel):
    base_url: str = Field(min_length=8, max_length=500)
    api_key: str = Field(min_length=1, max_length=400)
    model_id: str = Field(default="", max_length=200)
    name: str = Field(default="", max_length=120)
    kind: str = "openai_compat"
    import_catalog: bool = True


@router.post("/providers/custom")
async def create_custom_provider(req: CustomProviderCreate):
    """One-step custom API: base URL + key, no id/name/protocol needed.

    Works even when the endpoint cannot list models (experimental or private
    labs): the optional ``model_id`` is registered directly, and catalog
    import is best-effort. This is the quick path for "bring your own API".
    """
    try:
        provider = pm.register_custom_provider(
            base_url=req.base_url, api_key=req.api_key, name=req.name,
            kind=req.kind)
    except ValueError as e:
        raise HTTPException(422, str(e))
    pid = provider["id"]
    result: dict = {"provider": provider, "ok": False, "imported": 0,
                    "models": [], "error": ""}
    catalog: list[dict] = []
    if req.import_catalog:
        try:
            catalog = pm.fetch_provider_catalog(pid)
        except Exception as e:                      # noqa: BLE001
            result["error"] = f"Could not list models: {e}"
    if catalog:
        try:
            result["imported"] = pm.import_catalog_models(pid, catalog=catalog)
        except Exception as e:                      # noqa: BLE001
            result["error"] = f"Could not import models: {e}"
    model_id = (req.model_id or "").strip()
    if model_id:
        try:
            pm.add_model(pid, model_id, enrich=False)
        except ValueError as e:
            raise HTTPException(422, str(e))
    result["models"] = pm.list_models(pid)
    result["ok"] = bool(result["models"])
    if not result["ok"]:
        hint = "Add a model id to finish connecting this endpoint."
        result["error"] = (result["error"] + " · " if result["error"] else "") + hint
    return result


@router.delete("/providers/{provider_id}")
async def delete_provider(provider_id: str):
    try:
        removed = pm.delete_provider(provider_id)
    except ValueError as e:
        raise HTTPException(422, str(e))
    if not removed:
        raise HTTPException(404, f"unknown provider {provider_id}")
    return {"removed": True}


@router.delete("/providers/{provider_id}/key")
async def delete_key(provider_id: str):
    pm.remove_provider_key(provider_id)
    return {"deleted": True}


@router.post("/providers/{provider_id}/test")
async def test_provider(provider_id: str, model_id: str = ""):
    return await pm.test_connection(provider_id, model_id)


@router.get("/providers/{provider_id}/catalog")
async def catalog(provider_id: str):
    try:
        return {"models": pm.fetch_provider_catalog(provider_id)}
    except Exception as e:
        raise HTTPException(502, str(e))


class ProviderConnect(BaseModel):
    api_key: str | None = Field(default=None, max_length=400)
    base_url: str | None = None
    name: str | None = None
    test: bool = True


async def _sync_provider(provider_id: str, *, api_key: str | None = None,
                         base_url: str | None = None, name: str | None = None,
                         enabled: bool | None = None,
                         run_test: bool = True) -> dict:
    """Save a key (optional), import the provider's live model catalog and
    activate a sane default. A failing chat test (e.g. no credits / 402) is
    reported as a warning but never discards the imported models."""
    if not pm.get_provider(provider_id):
        raise HTTPException(404, f"unknown provider {provider_id}")

    if api_key or base_url is not None or name is not None or enabled is not None:
        pm.update_provider(provider_id, api_key=api_key, base_url=base_url,
                           name=name, enabled=enabled)

    p = pm.get_provider(provider_id)
    result: dict = {
        "provider": provider_id,
        "ok": False,
        "imported": 0,
        "models": 0,
        "default_model": "",
        "test": None,
        "error": "",
    }
    if not p or not p.get("api_key_present"):
        result["error"] = "No API key saved for this provider."
        return result

    try:
        catalog_models = pm.fetch_provider_catalog(provider_id)
    except Exception as e:
        result["error"] = f"Could not list models: {e}"
        return result

    result["imported"] = pm.import_catalog_models(provider_id, catalog=catalog_models)
    result["models"] = len(pm.list_models(provider_id))
    default_ref = pm.ensure_default_model(provider_id)
    result["default_model"] = default_ref

    if run_test:
        raw_model = default_ref[len(provider_id) + 1:] if default_ref else ""
        test = await pm.test_connection(provider_id, raw_model)
        result["test"] = test
        if test.get("ok"):
            result["ok"] = True
        else:
            # Keep the models: a 402/no-credit or rate-limit reply proves the
            # key and catalog work, it just cannot complete a paid call yet.
            result["error"] = test.get("error") or "Connection test failed."
            result["ok"] = bool(result["models"])
    else:
        result["ok"] = bool(result["models"])
    return result


@router.post("/providers/{provider_id}/connect")
async def connect_provider(provider_id: str, req: ProviderConnect):
    return await _sync_provider(
        provider_id, api_key=req.api_key, base_url=req.base_url, name=req.name,
        enabled=True if req.api_key else None, run_test=req.test)


@router.post("/providers/{provider_id}/sync")
async def sync_provider(provider_id: str, test: bool = True):
    return await _sync_provider(provider_id, run_test=test)


# ---------------- models ----------------

class ModelAdd(BaseModel):
    provider_id: str
    model_id: str = Field(max_length=200)
    label: str = ""
    context_tokens: int | None = None
    is_default: bool = False
    task: str | None = None


@router.get("/models")
async def list_models(provider: str | None = None):
    return pm.list_models(provider)


@router.post("/models")
async def add_model(req: ModelAdd):
    try:
        return pm.add_model(req.provider_id, req.model_id, req.label,
                            req.context_tokens, req.is_default, req.task)
    except ValueError as e:
        raise HTTPException(422, str(e))


@router.delete("/models/{ref:path}")
async def remove_model(ref: str):
    return {"removed": pm.remove_model(ref)}


@router.post("/models/{ref:path}/default")
async def set_default(ref: str):
    try:
        pm.set_default_model(ref)
    except ValueError as e:
        raise HTTPException(404, str(e))
    return {"default": ref}


@router.post("/models/{ref:path}/task")
async def set_task(ref: str, task: str | None = None):
    pm.set_task_model(ref, task)
    return {"model": ref, "task": task}


# ---------------- quotas ----------------

@router.get("/usage")
async def usage(provider: str | None = None, model: str | None = None):
    if model:
        return quota_tracker.get_quota(model)
    return quota_tracker.overview(provider)


@router.post("/usage/set-limit")
async def set_limit(model_ref: str, limit_tokens: int,
                    period: str = "manual", reset_at: str | None = None):
    quota_tracker.set_manual_limit(model_ref, limit_tokens, period, reset_at)
    return quota_tracker.get_quota(model_ref)


@router.delete("/usage/set-limit")
async def clear_limit(model_ref: str):
    quota_tracker.clear_limit(model_ref)
    return {"cleared": model_ref}


@router.post("/usage/refresh")
async def refresh(provider: str = "openrouter"):
    return await quota_tracker.refresh_provider_quota(provider)


# ---------------- benchmarks ----------------

class BenchRequest(BaseModel):
    model: str = "auto"
    capabilities: list[str] | None = None


@router.post("/benchmarks/run")
async def run_benchmarks(req: BenchRequest):
    return await harness.run_benchmark(req.model, req.capabilities)


@router.get("/benchmarks")
async def benchmarks(model: str | None = None):
    return harness.get_benchmarks(model)


@router.get("/benchmarks/{ref:path}/summary")
async def bench_summary(ref: str):
    return harness.summarize(ref)
