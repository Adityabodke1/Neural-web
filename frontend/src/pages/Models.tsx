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
          default model is selected automatically.
        </p>
      </div>
      {err && <div className="panel p-3 text-sm" style={{ color: "var(--err)" }}>{err}</div>}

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
                </div>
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
