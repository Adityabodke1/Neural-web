import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { Badge, Card } from "../components/ui";
import { getWorkspace, setWorkspace } from "../workspace";

interface Role {
  id: string;
  label: string;
  description: string;
}
interface TeamModel {
  ref: string;
  provider: string;
  model: string;
  label: string;
  default: boolean;
}
interface TeamMeta {
  roles: Role[];
  models: TeamModel[];
  selected: Record<string, string>;
  default_model: string;
}
interface Folder {
  path: string;
  os: string;
  active: boolean;
}
interface TaskRow {
  id: number;
  prompt: string;
  workspace: string;
  status: string;
  files_touched: number;
  commands_run: number;
  summary: string | null;
  error: string | null;
  created_at: string;
}
interface StageState {
  status: "pending" | "running" | "done" | "failed" | "skipped";
  detail: string;
  model: string;
}

const EMPTY_STAGES: Record<string, StageState> = {
  lead: { status: "pending", detail: "", model: "" },
  coding: { status: "pending", detail: "", model: "" },
  marketing: { status: "pending", detail: "", model: "" },
  hosting: { status: "pending", detail: "", model: "" },
};

const VERB: Record<string, string> = {
  read_file: "Reading", write_file: "Writing", edit_file: "Editing",
  list_directory: "Listing", create_directory: "Creating folder",
  execute_command: "Running", run_tests: "Testing", build_project: "Building",
  install_dependency: "Installing", inspect_project: "Inspecting",
  update_plan: "Planning", git_checkpoint: "Saving checkpoint",
  git_diff: "Checking changes", search_files: "Searching",
  finish_task: "Wrapping up",
};

function shortRef(ref: string): string {
  if (!ref) return "auto";
  const parts = ref.split("/");
  return parts.length > 1 ? parts.slice(1).join("/") : ref;
}

const STAGE_COLOR: Record<StageState["status"], { fg: string; bd: string; bg: string }> = {
  pending: { fg: "var(--faint)", bd: "var(--border)", bg: "transparent" },
  running: { fg: "var(--accent)", bd: "rgba(139,157,255,0.45)", bg: "rgba(139,157,255,0.10)" },
  done: { fg: "var(--ok)", bd: "rgba(108,192,139,0.40)", bg: "rgba(108,192,139,0.10)" },
  failed: { fg: "var(--err)", bd: "rgba(224,108,117,0.40)", bg: "rgba(224,108,117,0.10)" },
  skipped: { fg: "var(--warn)", bd: "rgba(217,164,65,0.35)", bg: "rgba(217,164,65,0.08)" },
};

export default function Team() {
  const [meta, setMeta] = useState<TeamMeta | null>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [folders, setFolders] = useState<Folder[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [prompt, setPrompt] = useState("");
  const [ws, setWs] = useState(getWorkspace());
  const [running, setRunning] = useState(false);
  const [live, setLive] = useState<string[]>([]);
  const [stages, setStages] = useState<Record<string, StageState>>(EMPTY_STAGES);
  const [planSteps, setPlanSteps] = useState<{ step: string; status: string }[]>([]);
  const [project, setProject] = useState<{ name: string; summary: string; stack: string[] } | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [summary, setSummary] = useState("");
  const [err, setErr] = useState("");
  const [savedMsg, setSavedMsg] = useState("");
  const [newFolder, setNewFolder] = useState("");
  const esRef = useRef<EventSource | null>(null);
  const taskRef = useRef<number | null>(null);

  useEffect(() => {
    load();
    return () => esRef.current?.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function load() {
    try {
      const [m, f, t] = await Promise.all([
        api.get<TeamMeta>("/computer/team"),
        api.get<{ folders: Folder[] }>("/computer/folders"),
        api.get<{ tasks: TaskRow[] }>("/computer/tasks"),
      ]);
      setMeta(m);
      setSelected(m.selected || {});
      setFolders(f.folders || []);
      setTasks(t.tasks || []);
      if (!getWorkspace()) {
        const first = (f.folders || []).find((x) => x.active);
        if (first) selectWorkspace(first.path);
      }
    } catch (e) {
      setErr(String(e));
    }
  }

  function selectWorkspace(path: string) {
    setWs(path);
    setWorkspace(path);
  }

  async function saveRole(role: string, ref: string) {
    const next = { ...selected, [role]: ref };
    setSelected(next);
    try {
      const payload = await api.post<TeamMeta>("/computer/team", { models: next });
      setMeta(payload);
      setSelected(payload.selected || next);
      setSavedMsg("saved");
      window.setTimeout(() => setSavedMsg(""), 1400);
    } catch (e) {
      setErr(String(e));
    }
  }

  async function start() {
    if (!prompt.trim() || !ws) return;
    setErr("");
    setSummary("");
    setLive([]);
    setFiles([]);
    setPlanSteps([]);
    setProject(null);
    setStages(EMPTY_STAGES);
    setRunning(true);
    try {
      const res = await api.post<{ task_id: number; progress_session: string }>(
        "/computer/team/start",
        { prompt, workspace: ws, max_steps: 60, models: selected }
      );
      taskRef.current = res.task_id;
      const es = new EventSource(`/api/research/${res.progress_session}/events`);
      esRef.current = es;
      es.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        const p = msg.payload || {};
        const push = (line: string) =>
          setLive((prev) => [...prev.slice(-400), line]);
        if (msg.type === "team_stage") {
          const stage = String(p.stage || "");
          setStages((prev) => ({
            ...prev,
            [stage]: {
              status: (p.status as StageState["status"]) || "pending",
              detail: String(p.detail || ""),
              model: String(p.model || prev[stage]?.model || ""),
            },
          }));
          const label = String(p.label || stage);
          if (p.status === "running") push(`◆ ${label} · ${shortRef(String(p.model || ""))} working…`);
          else if (p.status === "done") push(`✔ ${label} done${p.detail ? ` — ${p.detail}` : ""}`);
          else if (p.status === "failed") push(`✖ ${label} failed${p.detail ? ` — ${p.detail}` : ""}`);
          else if (p.status === "skipped") push(`· ${label} skipped${p.detail ? ` — ${p.detail}` : ""}`);
        } else if (msg.type === "team_plan" && p.summary) {
          setProject({
            name: String(p.project_name || "project"),
            summary: String(p.summary || ""),
            stack: Array.isArray(p.stack) ? p.stack.map(String) : [],
          });
          push(`◆ Plan: ${p.project_name || "project"} — ${p.summary}`);
        } else if (msg.type === "plan_update" && Array.isArray(p.steps)) {
          setPlanSteps(p.steps as { step: string; status: string }[]);
        } else if (msg.type === "team_files" && Array.isArray(p.files)) {
          const list = (p.files as string[]).map(String);
          setFiles((prev) => Array.from(new Set([...prev, ...list])));
          push(`+ ${p.stage}: ${list.join(", ")}`);
        } else if (msg.type === "note" && p.text) {
          push(`» ${String(p.text).trim()}`);
        } else if (msg.type === "tool" && p.tool) {
          const args = (p.args || {}) as Record<string, unknown>;
          const target = args.path ?? args.command ?? args.name ?? "";
          push(`· ${VERB[String(p.tool)] || p.tool} ${String(target).slice(0, 80)}`.trim());
        } else if (msg.type === "command" && p.command) {
          push(`$ ${p.command}${p.exit_code !== undefined && p.exit_code !== null ? `   exit=${p.exit_code}` : ""}`);
        } else if (msg.type === "stage_done" && p.status) {
          push(`✔ coding stage: ${p.status}`);
        } else if (msg.type === "warning" && p.message) {
          push(`⚠ ${String(p.message)}`);
        } else if (msg.type === "error" && p.message) {
          push(`[ERROR] ${String(p.message)}`);
        } else if (msg.type === "done") {
          if (p.summary) setSummary(String(p.summary));
          if (p.status === "failed") push(`■ failed: ${p.error || p.summary || ""}`);
          else push(`■ ${p.status}`);
          es.close();
          esRef.current = null;
          setRunning(false);
          api.get<{ tasks: TaskRow[] }>("/computer/tasks")
            .then((r) => setTasks(r.tasks)).catch(() => {});
        }
      };
      es.onerror = () => {
        // Streams can drop after the run completes; the task list still has
        // the real result, so never fake success here.
        es.close();
        esRef.current = null;
        setRunning(false);
      };
    } catch (e) {
      setErr(String(e));
      setRunning(false);
    }
  }

  async function stop() {
    const id = taskRef.current;
    esRef.current?.close();
    esRef.current = null;
    setRunning(false);
    if (id) {
      try {
        await api.post(`/research/code-${id}/stop`);
      } catch { /* task may already be finished */ }
      setLive((prev) => [...prev, "■ stop requested"]);
      api.get<{ tasks: TaskRow[] }>("/computer/tasks")
        .then((r) => setTasks(r.tasks)).catch(() => {});
    }
  }

  async function addFolder() {
    if (!newFolder.trim()) return;
    try {
      await api.post("/computer/folders", { path: newFolder });
      setNewFolder("");
      await load();
    } catch (e) {
      setErr(String(e));
    }
  }

  const grouped = useMemo(() => {
    const map = new Map<string, TeamModel[]>();
    for (const m of meta?.models || []) {
      const list = map.get(m.provider) || [];
      list.push(m);
      map.set(m.provider, list);
    }
    return Array.from(map.entries());
  }, [meta]);

  const activeFolders = folders.filter((f) => f.active);

  const roles = meta?.roles || [
    { id: "lead", label: "Project Manager", description: "" },
    { id: "coding", label: "Coding", description: "" },
    { id: "marketing", label: "Marketing", description: "" },
    { id: "hosting", label: "Hosting / DevOps", description: "" },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">Project team</h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-400">
            Several models build one project together: the project manager plans and
            reviews, the coding model builds and verifies, marketing writes the launch
            assets, and hosting prepares deployment.
          </p>
        </div>
        <div className="ml-auto text-xs" style={{ color: savedMsg ? "var(--ok)" : "var(--faint)" }}>
          {savedMsg || (meta ? `${meta.models.length} models available` : "")}
        </div>
      </div>

      <Card title="Team roster — choose a model for each role">
        <div className="grid gap-3 md:grid-cols-2">
          {roles.map((role) => {
            const value = selected[role.id] || "";
            return (
              <div key={role.id} className="rounded-lg border border-white/10 bg-black/20 p-3">
                <div className="text-sm font-semibold text-slate-100">{role.label}</div>
                <div className="mt-0.5 text-xs text-slate-500">{role.description}</div>
                <select
                  value={value}
                  onChange={(e) => saveRole(role.id, e.target.value)}
                  className="mt-2 w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm outline-none focus:border-cyan-400/40"
                >
                  <option value="">
                    Auto · {meta?.default_model ? shortRef(meta.default_model) : "default model"}
                  </option>
                  {grouped.map(([provider, list]) => (
                    <optgroup key={provider} label={provider}>
                      {list.map((m) => (
                        <option key={m.ref} value={m.ref}>{m.label || m.model}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <div className="mt-1 text-[11px] font-mono" style={{ color: "var(--faint)" }}>
                  {value ? shortRef(value) : `auto → ${shortRef(meta?.default_model || "")}`}
                </div>
              </div>
            );
          })}
        </div>
        {(meta?.models.length || 0) === 0 && (
          <div className="mt-3 text-sm text-rose-300">
            No models configured yet. Connect a provider on the Models page first.
          </div>
        )}
      </Card>

      <Card title="Workspace & project brief">
        <div className="flex flex-wrap gap-2">
          {activeFolders.slice(0, 6).map((f) => (
            <div key={f.path} className="flex items-center gap-2 rounded-lg border border-cyan-400/20 bg-cyan-400/5 px-3 py-1.5 text-xs">
              <span className="font-mono text-cyan-200">{f.path}</span>
              <button
                onClick={() => api.del(`/computer/folders?path=${encodeURIComponent(f.path)}`).then(load)}
                className="text-rose-300/70 hover:text-rose-300">revoke</button>
            </div>
          ))}
          {activeFolders.length > 6 && (
            <span className="self-center text-xs" style={{ color: "var(--faint)" }}>
              +{activeFolders.length - 6} more (manage in Coding agent)
            </span>
          )}
          {activeFolders.length === 0 && (
            <span className="text-xs text-slate-500">Authorize a folder the team may build in.</span>
          )}
        </div>
        <div className="mt-2 flex gap-2">
          <input
            value={newFolder}
            onChange={(e) => setNewFolder(e.target.value)}
            placeholder="/home/user/Projects/my-app"
            className="flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2 font-mono text-sm outline-none focus:border-cyan-400/40"
          />
          <button
            onClick={addFolder}
            className="rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-4 py-2 text-xs font-semibold text-cyan-200">
            + Authorize folder
          </button>
        </div>

        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={4}
          placeholder={'e.g. "Build a polished landing page with a waitlist form, then prepare launch copy and Netlify deployment config"'}
          className="mt-3 w-full resize-none rounded-lg border border-white/10 bg-black/30 p-3 text-sm outline-none focus:border-cyan-400/40"
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <select
            value={ws}
            onChange={(e) => selectWorkspace(e.target.value)}
            className="flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm outline-none">
            <option value="">— workspace —</option>
            {folders.filter((f) => f.active).map((f) => (
              <option key={f.path} value={f.path}>{f.path}</option>
            ))}
            {ws && !folders.some((f) => f.active && f.path === ws) && (
              <option value={ws}>{ws}</option>
            )}
          </select>
          <button
            disabled={!running}
            onClick={stop}
            className="rounded-lg bg-gray-600 px-4 py-2 text-sm font-medium text-slate-300 disabled:opacity-40">
            ⏹ Stop
          </button>
          <button
            disabled={running || !prompt.trim() || !ws || (meta?.models.length || 0) === 0}
            onClick={start}
            className="rounded-lg bg-gradient-to-r from-fuchsia-500 to-cyan-500 px-6 py-2 text-sm font-bold text-slate-950 disabled:opacity-40">
            ▶ Build with team
          </button>
        </div>
        {err && <div className="mt-2 text-sm text-rose-300">{err}</div>}
      </Card>

      {(running || live.length > 0) && (
        <Card title="Team run">
          <div className="mb-3 flex flex-wrap gap-2">
            {roles.map((r) => {
              const st = stages[r.id] || EMPTY_STAGES[r.id];
              const c = STAGE_COLOR[st.status] || STAGE_COLOR.pending;
              return (
                <span key={r.id}
                  className="rounded-full border px-3 py-1 text-[11px] font-medium"
                  style={{ color: c.fg, borderColor: c.bd, background: c.bg }}>
                  {r.label} · {st.status}
                  {st.model ? ` · ${shortRef(st.model)}` : ""}
                </span>
              );
            })}
          </div>

          {project && (
            <div className="mb-3 rounded-lg border border-white/10 bg-white/[0.03] p-3">
              <div className="text-sm font-semibold text-slate-100">{project.name}</div>
              <div className="mt-1 text-xs text-slate-400">{project.summary}</div>
              {project.stack.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {project.stack.map((s) => (
                    <span key={s} className="rounded bg-cyan-400/10 px-2 py-0.5 font-mono text-[10px] text-cyan-200">{s}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          {planSteps.length > 0 && (
            <div className="mb-3 rounded-lg border border-white/5 bg-black/20 p-3">
              <div className="mb-1 text-[10px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>Plan</div>
              {planSteps.map((s, i) => (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span style={{ color: s.status === "completed" ? "var(--ok)" : s.status === "in_progress" ? "var(--accent)" : "var(--faint)" }}>
                    {s.status === "completed" ? "✔" : s.status === "in_progress" ? "◉" : "○"}
                  </span>
                  <span className={s.status === "completed" ? "text-slate-500 line-through" : "text-slate-300"}>{s.step}</span>
                </div>
              ))}
            </div>
          )}

          <div className="max-h-80 overflow-y-auto rounded-lg border border-white/5 bg-black/40 p-3 font-mono text-xs">
            {live.length === 0 && <div className="text-slate-500">Waiting for the first model…</div>}
            {live.map((l, i) => <div key={i} className="slide-in text-slate-300">{l}</div>)}
          </div>

          {files.length > 0 && (
            <div className="mt-3">
              <div className="mb-1 text-[10px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>Artifacts</div>
              <div className="flex flex-wrap gap-1">
                {files.map((f) => (
                  <span key={f} className="rounded bg-white/5 px-2 py-0.5 font-mono text-[10px] text-slate-300">{f}</span>
                ))}
              </div>
            </div>
          )}

          {summary && (
            <div className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg border border-white/10 bg-white/[0.03] p-3 text-xs text-slate-300">
              {summary}
            </div>
          )}
        </Card>
      )}

      <Card title={`Team builds (${tasks.filter((t) => t.prompt.startsWith("[team]")).length})`}>
        <div className="space-y-2">
          {tasks.filter((t) => t.prompt.startsWith("[team]")).map((t) => (
            <div key={t.id} className="rounded-lg border border-white/5 bg-white/[0.03] p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-100">#{t.id}</span>
                <Badge status={t.status} />
                <span className="font-mono text-xs text-cyan-300/70">{t.workspace}</span>
                <span className="ml-auto text-xs text-slate-500">{t.files_touched} files · {t.commands_run} cmds</span>
              </div>
              <div className="mt-1 text-xs text-slate-400">{t.prompt.replace(/^\[team\]\s*/, "")}</div>
              {t.summary && <div className="mt-1 line-clamp-3 text-xs text-slate-500">{t.summary}</div>}
            </div>
          ))}
          {tasks.filter((t) => t.prompt.startsWith("[team]")).length === 0 && (
            <div className="text-sm text-slate-500">No team builds yet.</div>
          )}
        </div>
      </Card>
    </div>
  );
}
