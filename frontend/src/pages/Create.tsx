import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { desktop } from "../desktop";
import { Card } from "../components/ui";

interface MediaModel {
  id: string;
  label: string;
}
interface MediaProvider {
  id: string;
  name: string;
  kinds: string[];
  base_url: string;
  keys_url: string;
  notes: string;
  free_tier: boolean;
  models: Record<string, MediaModel[]>;
  api_key_present: boolean;
  api_key_masked: string;
  key_source: string;
}
interface MediaJob {
  id: string;
  status: "queued" | "running" | "done" | "error";
  kind: "image" | "video";
  provider: string;
  model: string;
  prompt: string;
  error: string;
  elapsed_ms: number;
  result?: { url: string; file: string; mime: string; bytes: number } | null;
}
interface MediaItem {
  file: string;
  url: string;
  kind: "image" | "video";
  prompt: string;
  provider: string;
  model: string;
  created_at: string;
  mime: string;
}

type Kind = "image" | "video";

export default function Create() {
  const [providers, setProviders] = useState<MediaProvider[]>([]);
  const [history, setHistory] = useState<MediaItem[]>([]);
  const [kind, setKind] = useState<Kind>("image");
  const [providerId, setProviderId] = useState("");
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const [width, setWidth] = useState(1024);
  const [height, setHeight] = useState(1024);
  const [duration, setDuration] = useState(4);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState("");
  const [job, setJob] = useState<MediaJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const timer = useRef<number | null>(null);

  useEffect(() => {
    void load();
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, []);

  async function load() {
    try {
      const [p, h] = await Promise.all([
        api.get<MediaProvider[]>("/media/providers"),
        api.get<{ items: MediaItem[] }>("/media/history?limit=24"),
      ]);
      setProviders(p);
      setHistory(h.items || []);
      setErr("");
      if (!providerId) {
        const first = p.find((x) => x.kinds.includes(kind)) || p[0];
        if (first) {
          setProviderId(first.id);
          setModel(first.models[kind]?.[0]?.id || "");
        }
      }
    } catch (e) {
      setErr(String(e));
    }
  }

  const available = useMemo(
    () => providers.filter((p) => p.kinds.includes(kind)),
    [providers, kind]
  );
  const provider = providers.find((p) => p.id === providerId);
  const models = provider?.models[kind] || [];

  function chooseKind(next: Kind) {
    setKind(next);
    setJob(null);
    const first = providers.find((p) => p.kinds.includes(next));
    if (first) {
      setProviderId(first.id);
      setModel(first.models[next]?.[0]?.id || "");
    }
  }

  function chooseProvider(id: string) {
    setProviderId(id);
    const p = providers.find((x) => x.id === id);
    setModel(p?.models[kind]?.[0]?.id || "");
    setNotice("");
  }

  async function saveKey(id: string) {
    const key = (keys[id] || "").trim();
    if (!key) return;
    setSavingKey(id);
    try {
      await api.post(`/media/providers/${id}/key`, { api_key: key });
      setKeys((k) => ({ ...k, [id]: "" }));
      setNotice(`Key saved for ${providers.find((p) => p.id === id)?.name || id}.`);
      await load();
    } catch (e) {
      setErr(String(e));
    } finally {
      setSavingKey("");
    }
  }

  async function generate() {
    if (!prompt.trim() || !providerId || busy) return;
    setErr("");
    setNotice("");
    setBusy(true);
    try {
      const created = await api.post<MediaJob>("/media/generate", {
        kind,
        provider: providerId,
        model,
        prompt: prompt.trim(),
        width,
        height,
        duration,
      });
      setJob(created);
      poll(created.id);
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  }

  function poll(id: string) {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(async () => {
      try {
        const j = await api.get<MediaJob>(`/media/jobs/${id}`);
        setJob(j);
        if (j.status === "done" || j.status === "error") {
          if (timer.current) window.clearInterval(timer.current);
          timer.current = null;
          setBusy(false);
          if (j.status === "done") void load();
        }
      } catch {
        /* keep polling on transient errors */
      }
    }, 2500);
  }

  const running = busy && job && (job.status === "queued" || job.status === "running");

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold" style={{ color: "var(--text)" }}>
          Create — images &amp; video
        </h1>
        <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
          Free-tier providers. Paste a free key once, then generate. Files are saved in{" "}
          <span className="mono">~/.neuralweb/generated</span>.
        </p>
      </div>
      {err && <div className="panel p-3 text-sm" style={{ color: "var(--err)" }}>{err}</div>}
      {notice && <div className="panel p-3 text-sm" style={{ color: "var(--ok)" }}>{notice}</div>}

      <Card title="Providers — free keys">
        <div className="space-y-3">
          {providers.map((p) => (
            <div
              key={p.id}
              className="rounded-lg p-3 text-sm"
              style={{ background: "var(--panel-2)", border: "1px solid var(--border)" }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold" style={{ color: "var(--text)" }}>{p.name}</span>
                <span className="text-[11px]" style={{ color: "var(--faint)" }}>
                  {p.kinds.join(" + ")}
                </span>
                {p.free_tier && (
                  <span
                    className="rounded-full px-2 py-0.5 text-[10px]"
                    style={{ background: "rgba(108,192,139,0.12)", color: "var(--ok)" }}
                  >
                    free tier
                  </span>
                )}
                <span className="text-[11px]" style={{ color: p.api_key_present ? "var(--ok)" : "var(--faint)" }}>
                  {p.api_key_present ? p.api_key_masked : "no key"}
                </span>
                {p.keys_url && (
                  <button
                    className="btn btn-ghost text-[11px]"
                    onClick={() => {
                      if (desktop) void desktop.openExternal(p.keys_url);
                      else window.open(p.keys_url, "_blank", "noopener,noreferrer");
                    }}
                  >
                    get a free key ↗
                  </button>
                )}
                <div className="flex-1" />
                <input
                  type="password"
                  className="input w-56 text-xs"
                  placeholder={p.api_key_present ? "replace key…" : "paste free API key…"}
                  value={keys[p.id] || ""}
                  onChange={(e) => setKeys((k) => ({ ...k, [p.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveKey(p.id);
                  }}
                />
                <button
                  className="btn btn-primary text-xs"
                  disabled={savingKey === p.id || !(keys[p.id] || "").trim()}
                  onClick={() => void saveKey(p.id)}
                >
                  {savingKey === p.id ? "Saving…" : "Save key"}
                </button>
              </div>
              <div className="mt-1.5 text-[11px]" style={{ color: "var(--faint)" }}>{p.notes}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card title="Generate">
        <div className="mb-4 flex gap-1">
          {(["image", "video"] as Kind[]).map((k) => (
            <button
              key={k}
              className={`btn text-xs ${kind === k ? "btn-primary" : ""}`}
              onClick={() => chooseKind(k)}
            >
              {k === "image" ? "Image" : "Video"}
            </button>
          ))}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-xs" style={{ color: "var(--muted)" }}>
            Provider
            <select
              className="input mt-1 w-full text-sm"
              value={providerId}
              onChange={(e) => chooseProvider(e.target.value)}
            >
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.api_key_present ? "" : " (key needed)"}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs" style={{ color: "var(--muted)" }}>
            Model
            <select
              className="input mt-1 w-full text-sm"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            >
              {models.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </label>
        </div>

        <label className="mt-3 block text-xs" style={{ color: "var(--muted)" }}>
          Prompt
          <textarea
            className="input mt-1 w-full resize-none text-sm"
            rows={3}
            placeholder={kind === "image"
              ? "A minimal blue circle logo on a dark background, flat vector…"
              : "A paper boat drifting down a river at sunrise, cinematic…"}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>

        <div className="mt-3 flex flex-wrap items-end gap-3">
          {kind === "image" ? (
            <>
              <label className="text-xs" style={{ color: "var(--muted)" }}>
                Width
                <input
                  type="number" min={256} max={1536} step={64}
                  className="input mt-1 w-24 text-sm"
                  value={width}
                  onChange={(e) => setWidth(Number(e.target.value) || 1024)}
                />
              </label>
              <label className="text-xs" style={{ color: "var(--muted)" }}>
                Height
                <input
                  type="number" min={256} max={1536} step={64}
                  className="input mt-1 w-24 text-sm"
                  value={height}
                  onChange={(e) => setHeight(Number(e.target.value) || 1024)}
                />
              </label>
              {[["1:1", 1024, 1024], ["16:9", 1280, 720], ["9:16", 720, 1280]].map(
                ([label, w, h]) => (
                  <button
                    key={label as string}
                    className="btn text-xs"
                    onClick={() => { setWidth(w as number); setHeight(h as number); }}
                  >
                    {label}
                  </button>
                )
              )}
            </>
          ) : (
            <label className="text-xs" style={{ color: "var(--muted)" }}>
              Duration
              <select
                className="input mt-1 w-28 text-sm"
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
              >
                {[4, 6, 8].map((d) => <option key={d} value={d}>{d} seconds</option>)}
              </select>
            </label>
          )}
          <button
            className="btn btn-primary ml-auto text-sm"
            disabled={!prompt.trim() || !providerId || busy}
            onClick={() => void generate()}
          >
            {running ? "Generating…" : `Generate ${kind}`}
          </button>
        </div>

        {job && (
          <div className="mt-4 rounded-lg p-3" style={{ background: "var(--panel-2)", border: "1px solid var(--border)" }}>
            <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--muted)" }}>
              <span
                className="rounded-full px-2 py-0.5"
                style={{
                  background: job.status === "error" ? "rgba(224,108,117,0.12)" : "var(--accent-soft)",
                  color: job.status === "error" ? "var(--err)" : "var(--accent)",
                }}
              >
                {job.status}
              </span>
              <span>{job.provider} · {job.model}</span>
              {job.status === "done" && <span>{(job.elapsed_ms / 1000).toFixed(1)}s</span>}
            </div>
            {job.status === "error" && (
              <div className="mt-2 text-xs" style={{ color: "var(--err)" }}>{job.error}</div>
            )}
            {job.status === "done" && job.result && (
              <div className="mt-3">
                {job.kind === "image" ? (
                  <img
                    src={job.result.url}
                    alt={job.prompt}
                    className="max-h-[520px] w-auto rounded-lg"
                    style={{ border: "1px solid var(--border)" }}
                  />
                ) : (
                  <video
                    src={job.result.url}
                    controls
                    autoPlay
                    loop
                    className="max-h-[520px] w-full rounded-lg"
                    style={{ border: "1px solid var(--border)" }}
                  />
                )}
                <div className="mt-2 flex gap-2">
                  <a className="btn text-xs" href={job.result.url} download={job.result.file}>
                    Download
                  </a>
                  <a className="btn text-xs" href={job.result.url} target="_blank" rel="noreferrer">
                    Open
                  </a>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card title="Recent generations">
        {history.length === 0 ? (
          <div className="text-sm" style={{ color: "var(--muted)" }}>
            Nothing generated yet.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {history.map((item) => (
              <a
                key={item.file}
                href={item.url}
                target="_blank"
                rel="noreferrer"
                className="group overflow-hidden rounded-lg"
                style={{ background: "var(--panel-2)", border: "1px solid var(--border)" }}
                title={item.prompt}
              >
                {item.kind === "image" ? (
                  <img src={item.url} alt={item.prompt} className="h-36 w-full object-cover" />
                ) : (
                  <video src={item.url} muted loop className="h-36 w-full object-cover" />
                )}
                <div className="p-2">
                  <div className="truncate text-[11px]" style={{ color: "var(--muted)" }}>
                    {item.prompt}
                  </div>
                  <div className="truncate text-[10px]" style={{ color: "var(--faint)" }}>
                    {item.provider} · {item.kind}
                  </div>
                </div>
              </a>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
