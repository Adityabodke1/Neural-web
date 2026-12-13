import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { Badge, Bar, Card, Spinner } from "../components/ui";

interface ModelRow {
  model_ref: string;
  provider: string;
  label: string;
  is_default: boolean;
  enabled: boolean;
  quota: {
    limit_tokens: number | null;
    used_tokens: number;
    remaining_tokens: number | null;
    percent_used: number | null;
    period: string;
    source: string;
    used_calls: number;
  };
}
interface ProviderRow {
  id: string;
  name: string;
  kind: string;
  base_url: string;
  enabled: boolean;
  api_key_masked: string;
  api_key_present: boolean;
  key_source: string;
  builtin?: boolean;
  notes?: string;
  keys_url?: string;
  local?: boolean;
}
interface Bench {
  model_ref: string;
  capability: string;
  score: number;
  source: string;
  tested_at: string;
}
interface SyncResult {
  provider: string;
  ok: boolean;
  imported: number;
  models: number;
  default_model: string;
  error: string;
  test: { ok: boolean; model?: string; latency_ms?: number; error?: string } | null;
}
interface Status {
  kind: "info" | "ok" | "warn" | "err";
  msg: string;
}

const statusColor: Record<Status["kind"], string> = {
  info: "var(--muted)",
  ok: "var(--ok)",
  warn: "var(--warn)",
  err: "var(--err)",
};

export default function Models() {
  const [models, setModels] = useState<ModelRow[]>([]);
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [bench, setBench] = useState<Bench[]>([]);
  const [err, setErr] = useState("");
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState("all");
  const [newModel, setNewModel] = useState({ provider: "groq", model_id: "" });
  const [newProvider, setNewProvider] = useState({
    id: "",
    name: "",
    kind: "openai_compat",
    base_url: "",
    api_key: "",
  });
  const [addingProvider, setAddingProvider] = useState(false);
  const [endpoints, setEndpoints] = useState<Record<string, string>>({});
  // Quick "bring your own API": only a base URL + key (+ optional model id).
  const [quick, setQuick] = useState({ name: "", base_url: "", api_key: "", model_id: "" });
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickMsg, setQuickMsg] = useState<Status | null>(null);

  const autoSynced = useRef<Set<string>>(new Set());

  useEffect(() => { load(); }, []);

  async function load() {
    try {
      const [p, u, b] = await Promise.all([
        api.get<ProviderRow[]>("/providers"),
        api.get<{ models: ModelRow[] }>("/usage"),
        api.get<Bench[]>("/benchmarks"),
      ]);
      setProviders(p);
      setModels(u.models);
      setBench(b);
      setErr("");

      // A saved key with zero imported models is the exact state that leaves
      // Chat without a model picker. Import automatically (no paid test).
      const counts = new Map<string, number>();
      for (const m of u.models) counts.set(m.provider, (counts.get(m.provider) || 0) + 1);
      for (const prov of p) {
        if (
          prov.api_key_present &&
          prov.enabled &&
          !!prov.base_url &&
          (counts.get(prov.id) || 0) === 0 &&
          !autoSynced.current.has(prov.id)
        ) {
          autoSynced.current.add(prov.id);
          void syncProvider(prov.id, false);
        }
      }
    } catch (e) {
      setErr(String(e));
    }
  }

  function setProviderStatus(id: string, s: Status) {
    setStatus((prev) => ({ ...prev, [id]: s }));
  }

  function applyResult(id: string, r: SyncResult) {
    if (r.ok) {
      const testFailed = r.test && !r.test.ok;
      const test = r.test?.ok
        ? ` · test ok${r.test.latency_ms ? ` (${r.test.latency_ms}ms)` : ""}`
        : "";
      setProviderStatus(id, {
        kind: testFailed ? "warn" : "ok",
        msg:
          `Imported ${r.imported} models · ${r.models} total` +
          `${r.default_model ? ` · default ${r.default_model}` : ""}` +
          (testFailed ? ` · live test failed: ${r.error}` : test),
      });
    } else if (r.models > 0) {
      setProviderStatus(id, {
        kind: "warn",
        msg: `Imported ${r.models} models, but the live test failed: ${r.error}`,
      });
    } else {
      setProviderStatus(id, { kind: "err", msg: r.error || "Sync failed." });
    }
  }

  async function connectProvider(id: string, withTest: boolean) {
    const key = (keys[id] || "").trim();
    setBusy((b) => ({ ...b, [id]: true }));
    setProviderStatus(id, {
      kind: "info",
      msg: key ? "Saving key and importing models…" : "Importing models…",
    });
    try {
      const r = await api.post<SyncResult>(`/providers/${id}/connect`, {
        api_key: key || undefined,
        test: withTest,
      });
      if (key && r.ok !== undefined) setKeys((k) => ({ ...k, [id]: "" }));
      applyResult(id, r);
    } catch (e) {
      setProviderStatus(id, { kind: "err", msg: `Save failed: ${e}` });
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
      await load();
    }
  }

  async function syncProvider(id: string, withTest: boolean) {
    setBusy((b) => ({ ...b, [id]: true }));
    setProviderStatus(id, {
      kind: "info",
      msg: withTest ? "Importing models and testing…" : "Importing models…",
    });
    try {
      const r = await api.post<SyncResult>(`/providers/${id}/sync?test=${withTest}`);
      applyResult(id, r);
    } catch (e) {
      setProviderStatus(id, { kind: "err", msg: `Sync failed: ${e}` });
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
      await load();
    }
  }

  async function addProvider() {
    const p = newProvider;
    if (!p.id.trim() || !p.base_url.trim()) {
      setErr("Provider id and base URL are required.");
      return;
    }
    setAddingProvider(true);
    setErr("");
    try {
      const res = await api.post<{ provider: ProviderRow; sync: SyncResult | null }>(
        "/providers",
        {
          id: p.id.trim().toLowerCase(),
          name: p.name.trim() || p.id.trim(),
          kind: p.kind,
          base_url: p.base_url.trim(),
          api_key: p.api_key.trim() || undefined,
          test: true,
        }
      );
      if (res.sync) applyResult(res.provider.id, res.sync);
      else setProviderStatus(res.provider.id, {
        kind: "warn",
        msg: "Provider added. Paste its API key and press Save & sync.",
      });
      setNewProvider({ id: "", name: "", kind: "openai_compat", base_url: "", api_key: "" });
      await load();
    } catch (e) {
      setErr(`Could not add provider: ${e}`);
    } finally {
      setAddingProvider(false);
    }
  }

  async function addCustomApi() {
    if (!quick.base_url.trim() || !quick.api_key.trim()) {
      setErr("Custom API needs a base URL and an API key.");
      return;
    }
    setQuickBusy(true);
    setErr("");
    setQuickMsg({ kind: "info", msg: "Connecting to your endpoint…" });
    // Protocol is inferred — no extra field to fill in.
    const kind = /generativelanguage\.googleapis\.com|gemini/i.test(quick.base_url)
      ? "gemini"
      : "openai_compat";
    try {
      const r = await api.post<{
        provider: ProviderRow;
        ok: boolean;
        imported: number;
        models: ModelRow[];
        error: string;
      }>("/providers/custom", {
        base_url: quick.base_url.trim(),
        api_key: quick.api_key.trim(),
        model_id: quick.model_id.trim(),
        name: quick.name.trim(),
        kind,
      });
      const n = r.models.length;
      setQuickMsg({
        kind: r.ok ? "ok" : "warn",
        msg: r.ok
          ? `Connected ${r.provider.name} · ${n} model${n === 1 ? "" : "s"} ready` +
            (r.error ? ` · ${r.error}` : "")
          : `Endpoint saved, but no models yet` +
            (r.error ? ` · ${r.error}` : "") +
            ". Add the model id below and press “+ Add model manually”.",
      });
      setQuick({ name: "", base_url: "", api_key: "", model_id: "" });
      await load();
    } catch (e) {
      setQuickMsg({ kind: "err", msg: `Could not add custom API: ${e}` });
    } finally {
      setQuickBusy(false);
    }
  }

  async function saveEndpoint(id: string) {
    const url = (endpoints[id] ?? "").trim();
    if (!url) return;
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      await api.patch(`/providers/${id}`, { base_url: url });
      setProviderStatus(id, { kind: "ok", msg: "Endpoint saved." });
      setEndpoints((e) => ({ ...e, [id]: "" }));
      await load();
    } catch (e) {
      setProviderStatus(id, { kind: "err", msg: `Endpoint save failed: ${e}` });
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
    }
  }

  async function removeProvider(id: string) {
    if (!window.confirm(`Remove provider "${id}" and its imported models?`)) return;
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      await api.del(`/providers/${id}`);
      await load();
    } catch (e) {
      setProviderStatus(id, { kind: "err", msg: `Remove failed: ${e}` });
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
    }
  }

  const modelCount = useMemo(() => {
    const c = new Map<string, number>();
    for (const m of models) c.set(m.provider, (c.get(m.provider) || 0) + 1);
    return c;
  }, [models]);

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((m) => {
      if (providerFilter !== "all" && m.provider !== providerFilter) return false;
      if (!q) return true;
      return (
        m.model_ref.toLowerCase().includes(q) ||
        (m.label || "").toLowerCase().includes(q)
      );
    });
  }, [models, query, providerFilter]);

  const byModel: Record<string, Bench[]> = {};
  for (const b of bench) (byModel[b.model_ref] ??= []).push(b);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold" style={{ color: "var(--text)" }}>
          Models, Providers &amp; Quotas
        </h1>
        <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
          Paste a key, then Save &amp; sync — the provider&apos;s live catalog is imported and a
          default model is selected automatically. Your provider isn&apos;t listed? Add any
          OpenAI-compatible or Gemini endpoint at the top.
        </p>
      </div>
      {err && <div className="panel p-3 text-sm" style={{ color: "var(--err)" }}>{err}</div>}

      <Card title="Custom API — just paste a base URL and key">
        <p className="mb-3 text-xs" style={{ color: "var(--muted)" }}>
          Bring any experimental or private endpoint. Only the base URL and API
          key are required — the provider id and name are generated for you.
          If the endpoint cannot list its models, type the model id and it is
          registered directly (no catalog needed).
        </p>
        <div className="grid gap-2 md:grid-cols-2">
          <label className="text-xs md:col-span-2" style={{ color: "var(--muted)" }}>
            Base URL
            <input
              className="input mt-1 w-full text-xs"
              placeholder="https://api.your-lab.ai/v1"
              value={quick.base_url}
              onChange={(e) => setQuick({ ...quick, base_url: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !quickBusy) void addCustomApi();
              }}
            />
          </label>
          <label className="text-xs" style={{ color: "var(--muted)" }}>
            API key
            <input
              type="password"
              className="input mt-1 w-full text-xs"
              placeholder="paste key…"
              value={quick.api_key}
              onChange={(e) => setQuick({ ...quick, api_key: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !quickBusy) void addCustomApi();
              }}
            />
          </label>
          <label className="text-xs" style={{ color: "var(--muted)" }}>
            Model id (optional)
            <input
              className="input mt-1 w-full text-xs"
              placeholder="e.g. your-experimental-model"
              value={quick.model_id}
              onChange={(e) => setQuick({ ...quick, model_id: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !quickBusy) void addCustomApi();
              }}
            />
          </label>
          <label className="text-xs md:col-span-2" style={{ color: "var(--muted)" }}>
            Display name (optional)
            <input
              className="input mt-1 w-full text-xs"
              placeholder="e.g. My lab"
              value={quick.name}
              onChange={(e) => setQuick({ ...quick, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !quickBusy) void addCustomApi();
              }}
            />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            className="btn btn-primary text-xs"
            disabled={quickBusy}
            onClick={() => void addCustomApi()}
          >
            {quickBusy ? "Connecting…" : "Add custom API"}
          </button>
          <span className="text-xs" style={{ color: "var(--faint)" }}>
            Keys stay server-side and are only ever shown masked.
          </span>
        </div>
        {quickMsg && (
          <div className="mt-2 text-xs" style={{ color: statusColor[quickMsg.kind] }}>
            {quickMsg.msg}
          </div>
        )}
      </Card>

      <Card title="Advanced — add a named provider with a custom id">
        <p className="mb-3 text-xs" style={{ color: "var(--muted)" }}>
          Not in the list? Add it here using the base URL from the provider&apos;s docs
          (usually ending in <code>/v1</code>). The live catalog is imported and a
          default model is chosen automatically. For local servers (Ollama, LM Studio,
          vLLM) any placeholder key works.
        </p>
        <div className="grid gap-2 md:grid-cols-2">
          <label className="text-xs" style={{ color: "var(--muted)" }}>
            Provider id
            <input
              className="input mt-1 w-full text-xs"
              placeholder="e.g. orcarouter"
              value={newProvider.id}
              onChange={(e) => setNewProvider({ ...newProvider, id: e.target.value })}
            />
          </label>
          <label className="text-xs" style={{ color: "var(--muted)" }}>
            Display name
            <input
              className="input mt-1 w-full text-xs"
              placeholder="e.g. Orca Router"
              value={newProvider.name}
              onChange={(e) => setNewProvider({ ...newProvider, name: e.target.value })}
            />
          </label>
          <label className="text-xs md:col-span-2" style={{ color: "var(--muted)" }}>
            Base URL
            <input
              className="input mt-1 w-full text-xs"
              placeholder="https://api.example.com/v1"
              value={newProvider.base_url}
              onChange={(e) =>
                setNewProvider({ ...newProvider, base_url: e.target.value })
              }
            />
          </label>
          <label className="text-xs" style={{ color: "var(--muted)" }}>
            API key (optional now)
            <input
              type="password"
              className="input mt-1 w-full text-xs"
              placeholder="paste key…"
              value={newProvider.api_key}
              onChange={(e) =>
                setNewProvider({ ...newProvider, api_key: e.target.value })
              }
            />
          </label>
          <label className="text-xs" style={{ color: "var(--muted)" }}>
            Protocol
            <select
              className="input mt-1 w-full text-xs"
              value={newProvider.kind}
              onChange={(e) => setNewProvider({ ...newProvider, kind: e.target.value })}
            >
              <option value="openai_compat">OpenAI-compatible</option>
              <option value="gemini">Google Gemini (native)</option>
            </select>
          </label>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <button
            className="btn btn-primary text-xs"
            disabled={addingProvider}
            onClick={() => void addProvider()}
          >
            {addingProvider ? "Adding…" : "Add provider & import models"}
          </button>
          <span className="text-xs" style={{ color: "var(--faint)" }}>
            Keys are stored server-side and only ever shown masked.
          </span>
        </div>
      </Card>

      <Card title="Providers (keys stay server-side — masked here)">
        <div className="space-y-3">
          {providers.map((p) => {
            const count = modelCount.get(p.id) || 0;
            const isBusy = !!busy[p.id];
            const st = status[p.id];
            return (
              <div
                key={p.id}
                className="rounded-lg p-3 text-sm"
                style={{ background: "var(--panel-2)", border: "1px solid var(--border)" }}
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-semibold" style={{ color: "var(--text)" }}>{p.name}</span>
                  <span className="text-xs" style={{ color: "var(--faint)" }}>{p.kind}</span>
                  <span className="truncate text-xs" style={{ color: "var(--faint)" }}>
                    {p.base_url || "(custom endpoint)"}
                  </span>
                  {p.api_key_present ? (
                    <Badge status="ok" />
                  ) : (
                    <Badge status="missing" />
                  )}
                  <span className="text-xs" style={{ color: "var(--muted)" }}>
                    {p.api_key_masked || "no key"}
                  </span>
                  <span className="text-[10px] uppercase" style={{ color: "var(--faint)" }}>
                    {p.key_source}
                  </span>
                  <span
                    className="rounded-full px-2 py-0.5 text-[11px]"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    {count} model{count === 1 ? "" : "s"}
                  </span>
                  <div className="flex-1" />
                  <input
                    type="password"
                    placeholder={p.api_key_present ? "replace API key…" : "paste API key…"}
                    className="input w-52 text-xs"
                    value={keys[p.id] || ""}
                    onChange={(e) => setKeys((k) => ({ ...k, [p.id]: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !isBusy) void connectProvider(p.id, true);
                    }}
                  />
                  <button
                    className="btn btn-primary text-xs"
                    disabled={isBusy}
                    onClick={() => void connectProvider(p.id, true)}
                    title="Save the key (if any), import the live catalog and run a real test"
                  >
                    {isBusy ? "Working…" : "Save & sync"}
                  </button>
                  <button
                    className="btn text-xs"
                    disabled={isBusy || !p.api_key_present}
                    onClick={() => void syncProvider(p.id, false)}
                    title="Re-import the provider catalog using the saved key"
                  >
                    Sync models
                  </button>
                  <button
                    className="btn text-xs"
                    disabled={isBusy || !p.api_key_present}
                    onClick={() => void syncProvider(p.id, true)}
                    title="Import the catalog and run a real chat test"
                  >
                    Test
                  </button>
                  {!p.builtin && (
                    <button
                      className="btn text-xs"
                      style={{ color: "var(--err)", borderColor: "rgba(224,108,117,0.3)" }}
                      disabled={isBusy}
                      onClick={() => void removeProvider(p.id)}
                      title="Delete this provider, its key and its imported models"
                    >
                      Remove
                    </button>
                  )}
                </div>
                {(p.id === "custom" || !p.builtin) && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-[10px] uppercase" style={{ color: "var(--faint)" }}>
                      endpoint
                    </span>
                    <input
                      className="input flex-1 text-xs"
                      placeholder={p.base_url || "https://your-provider.example/v1"}
                      value={endpoints[p.id] ?? ""}
                      onChange={(e) =>
                        setEndpoints((prev) => ({ ...prev, [p.id]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !isBusy) void saveEndpoint(p.id);
                      }}
                    />
                    <button
                      className="btn text-xs"
                      disabled={isBusy || !(endpoints[p.id] || "").trim()}
                      onClick={() => void saveEndpoint(p.id)}
                    >
                      Save endpoint
                    </button>
                  </div>
                )}
                {p.notes && (
                  <div className="mt-1 text-[11px]" style={{ color: "var(--faint)" }}>
                    {p.notes}
                  </div>
                )}
                {isBusy && (
                  <div className="mt-2">
                    <Spinner label="Talking to the provider…" />
                  </div>
                )}
                {st && !isBusy && (
                  <div className="mt-2 text-xs" style={{ color: statusColor[st.kind] }}>
                    {st.msg}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      <Card title="Models — token quotas (bars update after every API request)">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input
            className="input flex-1 text-xs"
            placeholder="Search models by id or label…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="input !w-auto text-xs"
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
          >
            <option value="all">All providers</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <span className="text-xs" style={{ color: "var(--faint)" }}>
            {filteredModels.length} of {models.length}
          </span>
        </div>

        <div className="max-h-[460px] space-y-2 overflow-y-auto pr-1">
          {filteredModels.map((m) => (
            <div
              key={m.model_ref}
              className="rounded-lg p-3"
              style={{ background: "var(--panel-2)", border: "1px solid var(--border)" }}
            >
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold" style={{ color: "var(--text)" }}>{m.model_ref}</span>
                {m.is_default && (
                  <span
                    className="rounded px-2 py-0.5 text-[10px] font-bold"
                    style={{ background: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    DEFAULT
                  </span>
                )}
                <span className="text-xs" style={{ color: "var(--faint)" }}>
                  {m.provider} · {m.quota.used_calls} calls · {m.quota.source}
                </span>
              </div>
              <div className="mt-2"><Bar used={m.quota.used_tokens} limit={m.quota.limit_tokens} /></div>
              <div className="mt-2 flex gap-2">
                {!m.is_default && (
                  <button
                    className="btn text-xs"
                    onClick={() => api.post(`/models/${m.model_ref}/default`).then(load)}
                  >
                    set default
                  </button>
                )}
                <button
                  className="btn text-xs"
                  style={{ color: "var(--err)", borderColor: "rgba(224,108,117,0.3)" }}
                  onClick={() => api.del(`/models/${m.model_ref}`).then(load)}
                >
                  remove
                </button>
              </div>
            </div>
          ))}
          {filteredModels.length === 0 && (
            <div className="text-sm" style={{ color: "var(--muted)" }}>
              {models.length === 0
                ? "No models yet — paste a key above and press Save & sync."
                : "No models match this search."}
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          <select
            value={newModel.provider}
            onChange={(e) => setNewModel({ ...newModel, provider: e.target.value })}
            className="input !w-auto text-xs"
          >
            {providers.map((p) => <option key={p.id} value={p.id}>{p.id}</option>)}
          </select>
          <input
            value={newModel.model_id}
            onChange={(e) => setNewModel({ ...newModel, model_id: e.target.value })}
            placeholder="model id (e.g. openai/gpt-oss-120b)"
            className="input flex-1 text-xs"
          />
          <button
            className="btn btn-primary text-xs"
            onClick={() => api.post("/models", { ...newModel, is_default: true }).then(() => {
              setNewModel({ ...newModel, model_id: "" });
              load();
            })}
          >
            + Add model manually
          </button>
        </div>
      </Card>

      <Card title="Capability benchmarks (measured)">
        {Object.keys(byModel).length === 0 ? (
          <div className="text-sm" style={{ color: "var(--muted)" }}>
            No benchmarks yet — run <code style={{ color: "var(--accent)" }}>neural-web benchmarks --run provider/model</code>
          </div>
        ) : (
          Object.entries(byModel).map(([ref, rows]) => (
            <div key={ref} className="mb-4">
              <div className="mb-1 text-sm font-semibold" style={{ color: "var(--text)" }}>{ref}</div>
              {rows.map((b) => (
                <div key={b.capability} className="flex items-center gap-3 py-1 text-xs">
                  <span className="w-52" style={{ color: "var(--muted)" }}>{b.capability}</span>
                  <div className="flex-1"><Bar used={b.score} limit={10} /></div>
                  <Badge status={b.source} />
                </div>
              ))}
            </div>
          ))
        )}
      </Card>
    </div>
  );
}
