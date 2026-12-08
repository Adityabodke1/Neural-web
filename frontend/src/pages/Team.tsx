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

type NodeId = "plan" | "coding" | "marketing" | "hosting" | "review";
type StageStatus = "pending" | "running" | "done" | "failed" | "skipped";

interface StageState {
  status: StageStatus;
  detail: string;
  model: string;
  elapsedMs?: number;
}

const NODES: {
  id: NodeId;
  title: string;
  subtitle: string;
  icon: string;
  x: number;
  y: number;
}[] = [
  { id: "plan", title: "Project Manager", subtitle: "Plan the build", icon: "◆", x: 50, y: 12 },
  { id: "coding", title: "Coding", subtitle: "Build & verify", icon: "⌘", x: 50, y: 38 },
  { id: "marketing", title: "Marketing", subtitle: "Launch assets", icon: "✦", x: 25, y: 63 },
  { id: "hosting", title: "Hosting / DevOps", subtitle: "Deploy config", icon: "▲", x: 75, y: 63 },
  { id: "review", title: "Project Manager", subtitle: "Review & ship", icon: "✔", x: 50, y: 88 },
];
const NODE_BY_ID = Object.fromEntries(NODES.map((n) => [n.id, n])) as Record<NodeId, (typeof NODES)[number]>;

const WIRES: { from: NodeId; to: NodeId }[] = [
  { from: "plan", to: "coding" },
  { from: "coding", to: "marketing" },
  { from: "coding", to: "hosting" },
  { from: "marketing", to: "review" },
  { from: "hosting", to: "review" },
];

const SPEEDS = [
  { id: "fast", label: "Fast", steps: 26, hint: "quick build, fewer verification steps" },
  { id: "balanced", label: "Balanced", steps: 48, hint: "default depth" },
  { id: "deep", label: "Deep", steps: 90, hint: "thorough, slower" },
] as const;
type SpeedId = (typeof SPEEDS)[number]["id"];

function emptyStages(): Record<NodeId, StageState> {
  return {
    plan: { status: "pending", detail: "", model: "" },
    coding: { status: "pending", detail: "", model: "" },
    marketing: { status: "pending", detail: "", model: "" },
    hosting: { status: "pending", detail: "", model: "" },
    review: { status: "pending", detail: "", model: "" },
  };
}

const STATUS_COLOR: Record<StageStatus, { fg: string; bd: string; bg: string }> = {
  pending: { fg: "var(--faint)", bd: "var(--border)", bg: "transparent" },
  running: { fg: "var(--accent)", bd: "rgba(139,157,255,0.55)", bg: "rgba(139,157,255,0.10)" },
  done: { fg: "var(--ok)", bd: "rgba(108,192,139,0.45)", bg: "rgba(108,192,139,0.10)" },
  failed: { fg: "var(--err)", bd: "rgba(224,108,117,0.45)", bg: "rgba(224,108,117,0.10)" },
  skipped: { fg: "var(--warn)", bd: "rgba(217,164,65,0.40)", bg: "rgba(217,164,65,0.08)" },
};

const STATUS_WORD: Record<StageStatus, string> = {
  pending: "queued",
  running: "running",
  done: "done",
  failed: "failed",
  skipped: "skipped",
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

function fmtMs(ms?: number): string {
  if (!ms || ms < 0) return "";
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

export default function Team() {
  const [meta, setMeta] = useState<TeamMeta | null>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [folders, setFolders] = useState<Folder[]>([]);
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [prompt, setPrompt] = useState("");
  const [ws, setWs] = useState(getWorkspace());
  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<Record<NodeId, StageState>>(emptyStages);
  const [nodeLog, setNodeLog] = useState<Record<string, string[]>>({});
  const [nodeFiles, setNodeFiles] = useState<Record<string, string[]>>({});
  const [live, setLive] = useState<string[]>([]);
  const [inspector, setInspector] = useState<NodeId | null>(null);
  const [planSteps, setPlanSteps] = useState<{ step: string; status: string }[]>([]);
  const [project, setProject] = useState<{ name: string; summary: string; stack: string[] } | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [summary, setSummary] = useState("");
  const [err, setErr] = useState("");
  const [savedMsg, setSavedMsg] = useState("");
  const [newFolder, setNewFolder] = useState("");
  const [speed, setSpeed] = useState<SpeedId>("fast");
  const esRef = useRef<EventSource | null>(null);
  const taskRef = useRef<number | null>(null);
  const runningNodeRef = useRef<NodeId | null>(null);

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

  function resolveNode(p: Record<string, unknown>): NodeId {
    const raw = String(p.node || "");
    if (raw in NODE_BY_ID) return raw as NodeId;
    const st = String(p.stage || "");
    if (st === "lead") {
      return String(p.detail || "").toLowerCase().includes("review") ? "review" : "plan";
    }
    if (st in NODE_BY_ID) return st as NodeId;
    return runningNodeRef.current || "coding";
  }

  function push(line: string, node?: NodeId) {
    const n: NodeId = node || runningNodeRef.current || "plan";
    setNodeLog((prev) => ({ ...prev, [n]: [...(prev[n] || []).slice(-249), line] }));
    setLive((prev) => [...prev.slice(-599), line]);
  }

  async function start() {
    if (!prompt.trim() || !ws) return;
    setErr("");
    setSummary("");
    setLive([]);
    setFiles([]);
    setPlanSteps([]);
    setProject(null);
    setNodeLog({});
    setNodeFiles({});
    setInspector(null);
    setStages(emptyStages());
    runningNodeRef.current = null;
    setRunning(true);
    const maxSteps = SPEEDS.find((s) => s.id === speed)?.steps ?? 48;
    try {
      const res = await api.post<{ task_id: number; progress_session: string }>(
        "/computer/team/start",
        { prompt, workspace: ws, max_steps: maxSteps, models: selected }
      );
      taskRef.current = res.task_id;
      setInspector("plan");
      const es = new EventSource(`/api/research/${res.progress_session}/events`);
      esRef.current = es;
      es.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        const p = (msg.payload || {}) as Record<string, unknown>;
        if (msg.type === "team_stage") {
          const node = resolveNode(p);
          const status = (p.status as StageStatus) || "pending";
          if (status === "running") runningNodeRef.current = node;
          if (status === "done" || status === "failed" || status === "skipped") {
            if (runningNodeRef.current === node) runningNodeRef.current = null;
          }
          setStages((prev) => {
            const cur = prev[node] || { status: "pending", detail: "", model: "" };
            return {
              ...prev,
              [node]: {
                status,
                detail: String(p.detail || cur.detail || ""),
                model: String(p.model || cur.model || ""),
                elapsedMs:
                  typeof p.elapsed_ms === "number" ? (p.elapsed_ms as number) : cur.elapsedMs,
              },
            };
          });
          const label = String(p.label || NODE_BY_ID[node].title);
          if (status === "running") push(`◆ ${label} · ${shortRef(String(p.model || ""))} working…`, node);
          else if (status === "done") push(`✔ ${label} done${p.detail ? ` — ${p.detail}` : ""}`, node);
          else if (status === "failed") push(`✖ ${label} failed${p.detail ? ` — ${p.detail}` : ""}`, node);
          else if (status === "skipped") push(`· ${label} skipped${p.detail ? ` — ${p.detail}` : ""}`, node);
        } else if (msg.type === "team_plan" && p.summary) {
          setProject({
            name: String(p.project_name || "project"),
            summary: String(p.summary || ""),
            stack: Array.isArray(p.stack) ? (p.stack as unknown[]).map(String) : [],
          });
          push(`◆ Plan: ${p.project_name || "project"} — ${p.summary}`, "plan");
        } else if (msg.type === "plan_update" && Array.isArray(p.steps)) {
          setPlanSteps(p.steps as { step: string; status: string }[]);
        } else if (msg.type === "team_files" && Array.isArray(p.files)) {
          const node = resolveNode(p);
          const list = (p.files as unknown[]).map(String);
          setFiles((prev) => Array.from(new Set([...prev, ...list])));
          setNodeFiles((prev) => ({
            ...prev,
            [node]: Array.from(new Set([...(prev[node] || []), ...list])),
          }));
          push(`+ ${String(p.stage || node)}: ${list.join(", ")}`, node);
        } else if (msg.type === "note" && p.text) {
          push(`» ${String(p.text).trim()}`, resolveNode(p));
        } else if (msg.type === "tool" && p.tool) {
          const args = (p.args || {}) as Record<string, unknown>;
          const target = args.path ?? args.command ?? args.name ?? "";
          push(`· ${VERB[String(p.tool)] || p.tool} ${String(target).slice(0, 80)}`.trim());
        } else if (msg.type === "command" && p.command) {
          const node = p.node ? resolveNode(p) : "coding";
          push(
            `$ ${p.command}${
              p.exit_code !== undefined && p.exit_code !== null ? `   exit=${p.exit_code}` : ""
            }`,
            node
          );
        } else if (msg.type === "stage_done" && p.status) {
          push(`✔ coding stage: ${p.status}`, "coding");
        } else if (msg.type === "warning" && p.message) {
          push(`⚠ ${String(p.message)}`, resolveNode(p));
        } else if (msg.type === "error" && p.message) {
          push(`[ERROR] ${String(p.message)}`, resolveNode(p));
        } else if (msg.type === "done") {
          if (p.summary) setSummary(String(p.summary));
          if (p.status === "failed") push(`■ failed: ${p.error || p.summary || ""}`, "review");
          else push(`■ ${p.status}`, "review");
          es.close();
          esRef.current = null;
          runningNodeRef.current = null;
          setRunning(false);
          api.get<{ tasks: TaskRow[] }>("/computer/tasks")
            .then((r) => setTasks(r.tasks))
            .catch(() => {});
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
      } catch {
        /* task may already be finished */
      }
      push("■ stop requested");
      api.get<{ tasks: TaskRow[] }>("/computer/tasks")
        .then((r) => setTasks(r.tasks))
        .catch(() => {});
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
  const teamBuilds = tasks.filter((t) => t.prompt.startsWith("[team]"));

  const roles = meta?.roles || [
    { id: "lead", label: "Project Manager", description: "Plans the build and reviews the result" },
    { id: "coding", label: "Coding", description: "Builds and verifies the project" },
    { id: "marketing", label: "Marketing", description: "Writes launch copy and landing assets" },
    { id: "hosting", label: "Hosting / DevOps", description: "Adds deployment configuration" },
  ];

  const activeNode = inspector ? NODE_BY_ID[inspector] : null;
  const activeStage = inspector ? stages[inspector] : null;
  const activeColor = activeStage ? STATUS_COLOR[activeStage.status] : STATUS_COLOR.pending;
  const logs = inspector ? nodeLog[inspector] || [] : live;
  const inspFiles = inspector ? nodeFiles[inspector] || [] : files;
  const doneCount = (Object.keys(stages) as NodeId[]).filter(
    (n) => stages[n].status === "done"
  ).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: "var(--text)" }}>
            Project team
          </h1>
          <p className="mt-1 max-w-3xl text-sm" style={{ color: "var(--muted)" }}>
            A visual build graph: the project manager plans, the coding model builds,
            marketing and hosting run in parallel, then the manager reviews and ships.
          </p>
        </div>
        <div className="ml-auto flex items-center gap-3 text-xs">
          <span style={{ color: savedMsg ? "var(--ok)" : "var(--faint)" }}>
            {savedMsg || (meta ? `${meta.models.length} models available` : "")}
          </span>
          <span
            className="rounded-full border px-2.5 py-1 font-mono"
            style={{
              color: running ? "var(--accent)" : doneCount === 5 ? "var(--ok)" : "var(--faint)",
              borderColor: running
                ? "rgba(139,157,255,0.4)"
                : doneCount === 5
                  ? "rgba(108,192,139,0.4)"
                  : "var(--border)",
            }}
          >
            {running ? "run in progress" : doneCount === 5 ? "run complete" : `${doneCount}/5 nodes done`}
          </span>
        </div>
      </div>

      <Card title="Project brief & controls">
        <div className="flex flex-wrap gap-2">
          {activeFolders.slice(0, 6).map((f) => (
            <div
              key={f.path}
              className="flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs"
              style={{ borderColor: "rgba(139,157,255,0.25)", background: "rgba(139,157,255,0.05)" }}
            >
              <span className="font-mono" style={{ color: "var(--accent)" }}>{f.path}</span>
              <button
                onClick={() => api.del(`/computer/folders?path=${encodeURIComponent(f.path)}`).then(load)}
                style={{ color: "var(--err)" }}
              >
                revoke
              </button>
            </div>
          ))}
          {activeFolders.length > 6 && (
            <span className="self-center text-xs" style={{ color: "var(--faint)" }}>
              +{activeFolders.length - 6} more (manage in Coding agent)
            </span>
          )}
          {activeFolders.length === 0 && (
            <span className="text-xs" style={{ color: "var(--muted)" }}>
              Authorize a folder the team may build in.
            </span>
          )}
        </div>
        <div className="mt-2 flex gap-2">
          <input
            value={newFolder}
            onChange={(e) => setNewFolder(e.target.value)}
            placeholder="/home/user/Projects/my-app"
            className="input flex-1 font-mono text-sm"
          />
          <button onClick={addFolder} className="btn text-xs">
            + Authorize folder
          </button>
        </div>

        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={3}
          placeholder={'e.g. "Build a polished landing page with a waitlist form, then prepare launch copy and Netlify deployment config"'}
          className="input mt-3 w-full resize-none text-sm"
        />

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select
            value={ws}
            onChange={(e) => selectWorkspace(e.target.value)}
            className="input min-w-0 flex-1 text-sm"
          >
            <option value="">— workspace —</option>
            {folders.filter((f) => f.active).map((f) => (
              <option key={f.path} value={f.path}>{f.path}</option>
            ))}
            {ws && !folders.some((f) => f.active && f.path === ws) && (
              <option value={ws}>{ws}</option>
            )}
          </select>

          <div
            className="flex overflow-hidden rounded-lg border"
            style={{ borderColor: "var(--border-strong)" }}
            title="How many reasoning steps the coding model may take"
          >
            {SPEEDS.map((s) => (
              <button
                key={s.id}
                onClick={() => setSpeed(s.id)}
                className="px-3 py-1.5 text-xs transition"
                style={{
                  background: speed === s.id ? "var(--accent-soft)" : "transparent",
                  color: speed === s.id ? "var(--accent)" : "var(--muted)",
                  borderRight: "1px solid var(--border)",
                }}
                title={s.hint}
              >
                <span className="font-semibold">{s.label}</span>
                <span className="ml-1 text-[10px] opacity-70">{s.steps}</span>
              </button>
            ))}
          </div>

          <button disabled={!running} onClick={stop} className="btn text-sm">
            ⏹ Stop
          </button>
          <button
            disabled={running || !prompt.trim() || !ws || (meta?.models.length || 0) === 0}
            onClick={start}
            className="btn btn-primary text-sm"
          >
            ▶ Build with team
          </button>
        </div>
        {err && <div className="mt-2 text-sm" style={{ color: "var(--err)" }}>{err}</div>}
      </Card>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div
          className="overflow-hidden rounded-xl border"
          style={{ borderColor: "var(--border)", background: "var(--panel)" }}
        >
          <div
            className="flex flex-wrap items-center gap-2 border-b px-3 py-2"
            style={{ borderColor: "var(--border)" }}
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: "var(--muted)" }}>
              Blueprint
            </span>
            <span className="text-[11px]" style={{ color: "var(--faint)" }}>
              {project ? project.name : "plan → build → launch → ship"}
            </span>
            <div className="ml-auto flex items-center gap-3 text-[10px]" style={{ color: "var(--faint)" }}>
              {(["running", "done", "failed", "skipped"] as StageStatus[]).map((s) => (
                <span key={s} className="flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[s].fg }} />
                  {STATUS_WORD[s]}
                </span>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <div
              className="team-grid relative h-[600px] min-w-[660px]"
              style={{ background: "radial-gradient(circle at 50% 0%, rgba(139,157,255,0.06), transparent 60%)" }}
            >
              <svg
                className="pointer-events-none absolute inset-0 h-full w-full"
                viewBox="0 0 1000 700"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {WIRES.map(({ from, to }) => {
                  const a = NODE_BY_ID[from];
                  const b = NODE_BY_ID[to];
                  const sx = a.x * 10;
                  const sy = a.y * 7 + 52;
                  const tx = b.x * 10;
                  const ty = b.y * 7 - 52;
                  const mid = (sy + ty) / 2;
                  const d = `M ${sx} ${sy} C ${sx} ${mid}, ${tx} ${mid}, ${tx} ${ty}`;
                  const src = stages[from].status;
                  const dst = stages[to].status;
                  const color = STATUS_COLOR[dst].fg;
                  const flowing = src === "running" || dst === "running";
                  return (
                    <g key={`${from}-${to}`}>
                      <path
                        d={d}
                        fill="none"
                        stroke={color}
                        strokeWidth={flowing ? 6 : 4}
                        strokeOpacity={flowing ? 0.16 : 0.08}
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        d={d}
                        fill="none"
                        stroke={color}
                        strokeWidth={2}
                        strokeOpacity={dst === "pending" ? 0.35 : 0.8}
                        strokeDasharray={flowing ? "7 7" : undefined}
                        className={flowing ? "team-wire-flow" : undefined}
                        vectorEffect="non-scaling-stroke"
                      />
                      <circle cx={tx} cy={ty} r={3} fill={color} opacity={dst === "pending" ? 0.4 : 0.9} />
                    </g>
                  );
                })}
              </svg>

              {NODES.map((n) => {
                const st = stages[n.id];
                const c = STATUS_COLOR[st.status];
                const isSel = inspector === n.id;
                return (
                  <button
                    key={n.id}
                    onClick={() => setInspector(n.id)}
                    className={`absolute w-[184px] -translate-x-1/2 -translate-y-1/2 rounded-xl border px-3 py-2.5 text-left transition ${
                      st.status === "running" ? "team-node-running" : ""
                    }`}
                    style={{
                      left: `${n.x}%`,
                      top: `${n.y}%`,
                      background: st.status === "pending" ? "var(--panel-2)" : c.bg,
                      borderColor: c.bd,
                      boxShadow: isSel ? `0 0 0 2px ${c.fg}` : "0 6px 20px rgba(0,0,0,0.35)",
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[12px]"
                        style={{ background: c.bg, color: c.fg, border: `1px solid ${c.bd}` }}
                      >
                        {n.icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-semibold" style={{ color: "var(--text)" }}>
                          {n.title}
                        </div>
                        <div className="truncate text-[10px]" style={{ color: "var(--faint)" }}>
                          {n.subtitle}
                        </div>
                      </div>
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ background: c.fg, boxShadow: st.status === "running" ? `0 0 8px ${c.fg}` : undefined }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center gap-1 text-[10px] font-mono" style={{ color: "var(--muted)" }}>
                      <span className="truncate">{st.model ? shortRef(st.model) : "auto"}</span>
                      <span className="ml-auto shrink-0" style={{ color: c.fg }}>
                        {st.elapsedMs ? fmtMs(st.elapsedMs) : STATUS_WORD[st.status]}
                      </span>
                    </div>
                    <div className="mt-1 line-clamp-2 text-[10px] leading-snug" style={{ color: c.fg }}>
                      {st.detail || STATUS_WORD[st.status]}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="space-y-5">
          <Card
            title={
              activeNode
                ? `${activeNode.title} · ${activeNode.subtitle}`
                : "Node inspector"
            }
          >
            {!activeNode || !activeStage ? (
              <div className="text-sm" style={{ color: "var(--muted)" }}>
                Click any node in the blueprint to inspect its live log, model and
                artifacts. While a run is active the selected node streams here.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="rounded-full border px-2 py-0.5 text-[11px] font-medium"
                    style={{ color: activeColor.fg, borderColor: activeColor.bd, background: activeColor.bg }}
                  >
                    {STATUS_WORD[activeStage.status]}
                  </span>
                  <span className="font-mono text-[11px]" style={{ color: "var(--muted)" }}>
                    {activeStage.model ? shortRef(activeStage.model) : "auto"}
                  </span>
                  {activeStage.elapsedMs ? (
                    <span className="ml-auto text-[11px]" style={{ color: "var(--faint)" }}>
                      {fmtMs(activeStage.elapsedMs)}
                    </span>
                  ) : null}
                </div>
                {activeStage.detail && (
                  <div className="mt-2 text-xs" style={{ color: "var(--muted)" }}>
                    {activeStage.detail}
                  </div>
                )}
                <div
                  className="mt-3 h-64 overflow-y-auto rounded-lg border p-2 font-mono text-[11px] leading-relaxed"
                  style={{ borderColor: "var(--border)", background: "rgba(0,0,0,0.25)" }}
                >
                  {logs.length === 0 && (
                    <div style={{ color: "var(--faint)" }}>
                      {running ? "waiting for this node…" : "no activity yet"}
                    </div>
                  )}
                  {logs.map((l, i) => (
                    <div key={i} className="slide-in whitespace-pre-wrap" style={{ color: "var(--muted)" }}>
                      {l}
                    </div>
                  ))}
                </div>
                {inspFiles.length > 0 && (
                  <div className="mt-3">
                    <div className="mb-1 text-[10px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>
                      Artifacts
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {inspFiles.map((f) => (
                        <span
                          key={f}
                          className="rounded px-2 py-0.5 font-mono text-[10px]"
                          style={{ background: "var(--panel-3)", color: "var(--text)" }}
                        >
                          {f}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {inspector === "review" && summary && (
                  <div className="mt-3 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border p-2 text-[11px]" style={{ borderColor: "var(--border)", background: "var(--panel-2)", color: "var(--muted)" }}>
                    {summary}
                  </div>
                )}
              </>
            )}
          </Card>

          {project && (
            <Card title="Plan">
              <div className="text-sm font-semibold" style={{ color: "var(--text)" }}>{project.name}</div>
              <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>{project.summary}</div>
              {project.stack.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {project.stack.map((s) => (
                    <span key={s} className="rounded px-2 py-0.5 font-mono text-[10px]" style={{ background: "var(--accent-soft)", color: "var(--accent)" }}>
                      {s}
                    </span>
                  ))}
                </div>
              )}
              {planSteps.length > 0 && (
                <div className="mt-2 space-y-1">
                  {planSteps.map((s, i) => (
                    <div key={i} className="flex items-start gap-2 text-xs">
                      <span
                        style={{
                          color:
                            s.status === "completed"
                              ? "var(--ok)"
                              : s.status === "in_progress"
                                ? "var(--accent)"
                                : "var(--faint)",
                        }}
                      >
                        {s.status === "completed" ? "✔" : s.status === "in_progress" ? "◉" : "○"}
                      </span>
                      <span
                        style={{
                          color: s.status === "completed" ? "var(--faint)" : "var(--muted)",
                          textDecoration: s.status === "completed" ? "line-through" : undefined,
                        }}
                      >
                        {s.step}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>
      </div>

      <Card title="Team roster — choose a model for each role">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {roles.map((role) => {
            const value = selected[role.id] || "";
            return (
              <div
                key={role.id}
                className="rounded-lg p-3"
                style={{ background: "var(--panel-2)", border: "1px solid var(--border)" }}
              >
                <div className="text-sm font-semibold" style={{ color: "var(--text)" }}>
                  {role.label}
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: "var(--faint)" }}>
                  {role.description}
                </div>
                <select
                  value={value}
                  onChange={(e) => saveRole(role.id, e.target.value)}
                  className="input mt-2 w-full text-sm"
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
                <div className="mt-1 font-mono text-[11px]" style={{ color: "var(--faint)" }}>
                  {value ? shortRef(value) : `auto → ${shortRef(meta?.default_model || "")}`}
                </div>
              </div>
            );
          })}
        </div>
        {(meta?.models.length || 0) === 0 && (
          <div className="mt-3 text-sm" style={{ color: "var(--err)" }}>
            No models configured yet. Connect a provider on the Models page first.
          </div>
        )}
      </Card>

      <Card title={`Team builds (${teamBuilds.length})`}>
        <div className="space-y-2">
          {teamBuilds.map((t) => (
            <div
              key={t.id}
              className="rounded-lg p-3 text-sm"
              style={{ background: "var(--panel-2)", border: "1px solid var(--border)" }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold" style={{ color: "var(--text)" }}>#{t.id}</span>
                <Badge status={t.status} />
                <span className="font-mono text-xs" style={{ color: "var(--accent)" }}>{t.workspace}</span>
                <span className="ml-auto text-xs" style={{ color: "var(--faint)" }}>
                  {t.files_touched} files · {t.commands_run} cmds
                </span>
              </div>
              <div className="mt-1 text-xs" style={{ color: "var(--muted)" }}>
                {t.prompt.replace(/^\[team\]\s*/, "")}
              </div>
              {t.summary && (
                <div className="mt-1 line-clamp-3 text-xs" style={{ color: "var(--faint)" }}>
                  {t.summary}
                </div>
              )}
            </div>
          ))}
          {teamBuilds.length === 0 && (
            <div className="text-sm" style={{ color: "var(--muted)" }}>No team builds yet.</div>
          )}
        </div>
      </Card>
    </div>
  );
}
