import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as RMouseEvent, PointerEvent as RPointerEvent } from "react";
import { api } from "../api";
import { getWorkspace, setWorkspace } from "../workspace";

// ---------------------------------------------------------------- types

type NodeKind = "plan" | "coding" | "marketing" | "hosting" | "review" | "task";
type StageStatus = "pending" | "running" | "done" | "failed" | "skipped";

interface GraphNode {
  id: string;
  kind: NodeKind;
  title: string;
  prompt: string;
  model: string;
  x: number; // percent of canvas width
  y: number; // percent of canvas height
}
interface GraphEdge {
  id: string;
  from: string;
  to: string;
}
interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}
interface NodeState {
  status: StageStatus;
  detail: string;
  model: string;
  elapsedMs?: number;
}
interface LogLine {
  node: string;
  text: string;
}
interface Menu {
  x: number;
  y: number;
  at?: { x: number; y: number };
  nodeId?: string;
  edgeId?: string;
}
interface TeamModel {
  ref: string;
  provider: string;
  model: string;
  label: string;
  default: boolean;
}
interface TeamMeta {
  roles: { id: string; label: string; description: string }[];
  models: TeamModel[];
  selected: Record<string, string>;
  default_model: string;
}
interface Folder {
  path: string;
  os: string;
  active: boolean;
}
interface OutputFile {
  path: string;
  name: string;
  size: number;
}
interface OutputManifest {
  workspace: string;
  entries: OutputFile[];
  sources: OutputFile[];
  primary_entry: string | null;
  primary_source: string | null;
  file_count: number;
  updated_at: string | null;
  empty: boolean;
}
type OutputTab = "preview" | "code" | "log";

// ---------------------------------------------------------------- constants

const KIND_META: Record<NodeKind, { label: string; icon: string; color: string }> = {
  plan: { label: "Plan", icon: "◆", color: "var(--accent)" },
  coding: { label: "Coding", icon: "⌘", color: "#6fb7ff" },
  marketing: { label: "Marketing", icon: "✦", color: "#d7a6ff" },
  hosting: { label: "Hosting", icon: "▲", color: "#5eead4" },
  review: { label: "Review", icon: "✔", color: "var(--ok)" },
  task: { label: "Task", icon: "●", color: "var(--warn)" },
};
const KINDS = Object.keys(KIND_META) as NodeKind[];

const STATUS_COLOR: Record<StageStatus, { fg: string; bd: string; bg: string }> = {
  pending: { fg: "var(--faint)", bd: "var(--border)", bg: "var(--panel-2)" },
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

const SPEEDS = [
  { id: "fast", label: "Fast", steps: 26 },
  { id: "balanced", label: "Balanced", steps: 48 },
  { id: "deep", label: "Deep", steps: 90 },
] as const;
type SpeedId = (typeof SPEEDS)[number]["id"];

const STORAGE_KEY = "nw.team.graph.v1";
const MAX_NODES = 24;
const MAX_EDGES = 64;
function newId(kind: string): string {
  return `${kind}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

const DEFAULT_GRAPH: Graph = {
  nodes: [
    { id: "plan", kind: "plan", title: "Plan", prompt: "", model: "", x: 16, y: 50 },
    {
      id: "coding", kind: "coding", title: "Coding", model: "", x: 48.5, y: 16,
      prompt: "Build the complete, runnable project in the workspace and verify it with real commands.",
    },
    {
      id: "marketing", kind: "marketing", title: "Marketing", model: "", x: 48.5, y: 84,
      prompt: "Write accurate launch copy, a README pitch and landing content.",
    },
    {
      id: "hosting", kind: "hosting", title: "Hosting", model: "", x: 82, y: 16,
      prompt: "Add deployment configuration that fits the detected stack.",
    },
    {
      id: "review", kind: "review", title: "Review", model: "", x: 82, y: 84,
      prompt: "Review the finished build and write TEAM_REPORT.md.",
    },
  ],
  edges: [
    { id: "plan->coding", from: "plan", to: "coding" },
    { id: "coding->marketing", from: "coding", to: "marketing" },
    { id: "coding->hosting", from: "coding", to: "hosting" },
    { id: "marketing->review", from: "marketing", to: "review" },
    { id: "hosting->review", from: "hosting", to: "review" },
  ],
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

// ---------------------------------------------------------------- helpers

function shortRef(ref: string): string {
  if (!ref) return "auto";
  const parts = ref.split("/");
  return parts.length > 1 ? parts.slice(1).join("/") : ref;
}
function fmtMs(ms?: number): string {
  if (!ms || ms < 0) return "";
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
function autoRole(kind: NodeKind): "lead" | "coding" | "marketing" | "hosting" {
  if (kind === "plan" || kind === "review" || kind === "task") return "lead";
  return kind;
}
function edgeId(from: string, to: string): string {
  return `${from}->${to}`;
}
function emptyStates(graph: Graph): Record<string, NodeState> {
  const out: Record<string, NodeState> = {};
  for (const n of graph.nodes) {
    out[n.id] = { status: "pending", detail: "", model: "" };
  }
  return out;
}
function titleFor(kind: NodeKind, nodes: GraphNode[]): string {
  const base = KIND_META[kind].label;
  const used = new Set(nodes.map((n) => n.title));
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base} ${i}`)) i += 1;
  return `${base} ${i}`;
}
function sanitizeGraph(value: unknown): Graph | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(raw.nodes) || !raw.nodes.length) return null;
  const nodes: GraphNode[] = [];
  const seen = new Set<string>();
  for (const item of raw.nodes.slice(0, 24)) {
    if (!item || typeof item !== "object") continue;
    const n = item as Record<string, unknown>;
    const id = String(n.id || "");
    const kind = String(n.kind || "task") as NodeKind;
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || seen.has(id) || !KINDS.includes(kind)) continue;
    seen.add(id);
    nodes.push({
      id,
      kind,
      title: String(n.title || KIND_META[kind].label).slice(0, 80),
      prompt: String(n.prompt || "").slice(0, 4000),
      model: String(n.model || "").slice(0, 200),
      x: clamp(Number(n.x) || 50, 4, 96),
      y: clamp(Number(n.y) || 50, 4, 96),
    });
  }
  if (!nodes.length) return null;
  const edges: GraphEdge[] = [];
  const pairs = new Set<string>();
  if (Array.isArray(raw.edges)) {
    for (const item of raw.edges.slice(0, 64)) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      const from = String(e.from || "");
      const to = String(e.to || "");
      const id = edgeId(from, to);
      if (!seen.has(from) || !seen.has(to) || from === to || pairs.has(id)) continue;
      pairs.add(id);
      edges.push({ id, from, to });
    }
  }
  return { nodes, edges };
}
// The default pipeline used to sit at 21/55.5/84% — too wide for the
// side-by-side canvas. Pull untouched default nodes inward once.
const LEGACY_X: Record<string, number> = {
  plan: 21, coding: 55.5, marketing: 55.5, hosting: 84, review: 84,
};
const DEFAULT_X: Record<string, number> = {
  plan: 16, coding: 48.5, marketing: 48.5, hosting: 82, review: 82,
};
const DEFAULT_Y: Record<string, number> = {
  coding: 16, hosting: 16, marketing: 84, review: 84,
};
const LEGACY_Y: Record<string, number> = {
  coding: 22, hosting: 22, marketing: 70, review: 70,
};
function migrateGraph(g: Graph): Graph {
  if (g.nodes.length !== 5 || !g.nodes.every((n) => DEFAULT_X[n.id] !== undefined)) return g;
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      let next = n;
      const oldX = LEGACY_X[n.id];
      if (oldX !== undefined && Math.abs((Number(next.x) || 0) - oldX) <= 0.01) {
        next = { ...next, x: DEFAULT_X[n.id] };
      }
      const oldY = LEGACY_Y[n.id];
      if (oldY !== undefined && Math.abs((Number(next.y) || 0) - oldY) <= 0.01) {
        next = { ...next, y: DEFAULT_Y[n.id] };
      }
      return next;
    }),
  };
}
function loadGraph(): Graph {
  try {
    const saved = sanitizeGraph(JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"));
    if (saved) return migrateGraph(saved);
  } catch {
    /* ignore corrupt local storage */
  }
  return {
    nodes: DEFAULT_GRAPH.nodes.map((n) => ({ ...n })),
    edges: DEFAULT_GRAPH.edges.map((e) => ({ ...e })),
  };
}

interface StoredRun {
  taskId: number;
  session: string;
  workspace: string;
  startedAt: number;
  seenDone?: boolean;
}
interface TaskRow {
  id: number;
  prompt: string;
  workspace: string;
  status: string;
  summary?: string | null;
  progress?: Record<string, unknown>;
}
const RUN_KEY = "nw.team.run.v1";
function readRun(): StoredRun | null {
  try {
    const v = JSON.parse(localStorage.getItem(RUN_KEY) || "null");
    if (v && Number.isFinite(v.taskId) && typeof v.session === "string") {
      return v as StoredRun;
    }
  } catch {
    /* ignore corrupt local storage */
  }
  return null;
}
function writeRun(run: StoredRun | null): void {
  try {
    if (run) localStorage.setItem(RUN_KEY, JSON.stringify(run));
    else localStorage.removeItem(RUN_KEY);
  } catch {
    /* storage may be unavailable */
  }
}

// ---------------------------------------------------------------- page

export default function Team() {
  const [graph, setGraph] = useState<Graph>(loadGraph);
  const [states, setStates] = useState<Record<string, NodeState>>(() => emptyStates(graph));
  const [meta, setMeta] = useState<TeamMeta | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [ws, setWs] = useState(getWorkspace());
  const [speed, setSpeed] = useState<SpeedId>("fast");
  const [council, setCouncil] = useState(() => {
    try { return localStorage.getItem("nw.team.council.v1") !== "0"; } catch { return true; }
  });
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [filter, setFilter] = useState<string>("all");
  const [summary, setSummary] = useState("");
  const [err, setErr] = useState("");
  const [outTab, setOutTab] = useState<OutputTab>("preview");
  const [manifest, setManifest] = useState<OutputManifest | null>(null);
  const [outTaskId, setOutTaskId] = useState<number | null>(null);
  const [outLoading, setOutLoading] = useState(false);
  const [entryRel, setEntryRel] = useState("");
  const [sourceRel, setSourceRel] = useState("");
  const [sourceCode, setSourceCode] = useState("");
  const [sourceLoading, setSourceLoading] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [split, setSplit] = useState(46);
  const splitRef = useRef<HTMLDivElement>(null);
  const outRef = useRef<HTMLElement>(null);
  // Divider drags update the DOM directly (rAF-throttled) and only commit the
  // state on release, so dragging never re-renders the graph or preview.
  const resizingRef = useRef(false);
  const splitRaf = useRef<number | null>(null);
  const splitTarget = useRef(46);
  const outRefreshAt = useRef(0);

  const canvasRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const connectRef = useRef<string | null>(null);
  const [connectPos, setConnectPos] = useState<{ x: number; y: number } | null>(null);
  const runningNodeRef = useRef<string | null>(null);
  const codingRef = useRef<string | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const taskRef = useRef<number | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const briefRef = useRef<HTMLTextAreaElement | null>(null);
  const [canvasSize, setCanvasSize] = useState({ w: 1000, h: 600 });
  const [nodeSizes, setNodeSizes] = useState<Record<string, { w: number; h: number }>>({});
  const nodeKey = graph.nodes.map((n) => n.id).join("|");

  useEffect(() => {
    let alive = true;
    // On narrow windows the graph needs the width: fold the nav on arrival
    // (the burger or Ctrl+B brings it back).
    if (window.innerWidth < 1200) {
      window.setTimeout(() => window.dispatchEvent(
        new CustomEvent("nw:nav-open", { detail: false })), 0);
    }
    load().finally(() => { if (alive) resumeRun(); });
    return () => {
      alive = false;
      esRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      // Ignore the flood of resize events while the divider is being dragged;
      // the final size is measured once on pointer-up instead.
      if (resizingRef.current) return;
      const box = entries[0]?.contentRect;
      if (box) setCanvasSize({ w: Math.max(1, box.width), h: Math.max(1, box.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Track each card's real size so wires stay glued to the handles while a
  // node grows (prompt editor, long output) or shrinks.
  useEffect(() => {
    const root = canvasRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      setNodeSizes((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const id = el.dataset.nodeId;
          if (!id) continue;
          const w = el.offsetWidth;
          const h = el.offsetHeight;
          const cur = next[id];
          if (!cur || Math.abs(cur.w - w) > 0.5 || Math.abs(cur.h - h) > 0.5) {
            next[id] = { w, h };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    root.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [nodeKey, editing]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(graph));
    } catch {
      /* storage may be unavailable */
    }
    setStates((prev) => {
      const next: Record<string, NodeState> = {};
      for (const n of graph.nodes) {
        next[n.id] = prev[n.id] || { status: "pending", detail: "", model: "" };
      }
      return next;
    });
  }, [graph]);

  useEffect(() => {
    try { localStorage.setItem("nw.team.council.v1", council ? "1" : "0"); } catch {
      /* storage may be unavailable */
    }
  }, [council]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  async function load() {
    try {
      const [m, f] = await Promise.all([
        api.get<TeamMeta>("/computer/team"),
        api.get<{ folders: Folder[] }>("/computer/folders"),
      ]);
      setMeta(m);
      setFolders(f.folders || []);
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

  async function addFolder() {
    const path = window.prompt("Folder the team may build in (absolute path):");
    if (!path || !path.trim()) return;
    try {
      await api.post("/computer/folders", { path: path.trim() });
      await load();
      selectWorkspace(path.trim());
    } catch (e) {
      setErr(String(e));
    }
  }

  // ------------------------------------------------ graph mutation

  function updateNode(id: string, patch: Partial<GraphNode>) {
    setGraph((g) => ({
      ...g,
      nodes: g.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)),
    }));
  }

  function addNode(kind: NodeKind, at: { x: number; y: number }) {
    if (running) return;
    if (graph.nodes.length >= MAX_NODES) {
      setErr(`A graph holds at most ${MAX_NODES} nodes.`);
      return;
    }
    const id = newId(kind);
    const title = titleFor(kind, graph.nodes);
    const node: GraphNode = {
      id,
      kind,
      title,
      prompt: "",
      model: "",
      x: at.x,
      y: at.y,
    };
    const from = selected && graph.nodes.some((n) => n.id === selected) ? selected : null;
    setGraph((g) => ({
      nodes: [...g.nodes, node],
      edges: from
        ? [...g.edges, { id: edgeId(from, id), from, to: id }]
        : g.edges,
    }));
    setStates((s) => ({ ...s, [id]: { status: "pending", detail: "", model: "" } }));
    setSelected(id);
    setEditing(id);
    pushLog(id, `node added${from ? `, connected from ${graph.nodes.find((n) => n.id === from)?.title || from}` : " as a starting node"}`);
  }

  function addEdge(from: string, to: string) {
    if (running || from === to) return;
    if (graph.edges.length >= MAX_EDGES) {
      setErr(`A graph holds at most ${MAX_EDGES} connections.`);
      return;
    }
    setGraph((g) => {
      if (g.edges.some((e) => e.from === from && e.to === to)) return g;
      return { ...g, edges: [...g.edges, { id: edgeId(from, to), from, to }] };
    });
  }

  function deleteNode(id: string) {
    if (running) return;
    const node = graph.nodes.find((n) => n.id === id);
    if (node?.kind === "plan") {
      setErr("The Plan node is the permanent project brief. Clear its prompt instead of deleting it.");
      return;
    }
    setGraph((g) => ({
      nodes: g.nodes.filter((n) => n.id !== id),
      edges: g.edges.filter((e) => e.from !== id && e.to !== id),
    }));
    setStates((s) => {
      const next = { ...s };
      delete next[id];
      return next;
    });
    if (selected === id) setSelected(null);
    if (editing === id) setEditing(null);
    if (filter === id) setFilter("all");
    pushLog("output", `deleted node ${node?.title || id}`);
  }

  function deleteEdge(id: string) {
    if (running) return;
    setGraph((g) => ({ ...g, edges: g.edges.filter((e) => e.id !== id) }));
  }

  function duplicateNode(id: string) {
    if (running) return;
    if (graph.nodes.length >= MAX_NODES) {
      setErr(`A graph holds at most ${MAX_NODES} nodes.`);
      return;
    }
    const source = graph.nodes.find((n) => n.id === id);
    if (!source) return;
    const cloneId = newId(source.kind);
    const title = titleFor(source.kind, graph.nodes);
    const node: GraphNode = {
      ...source,
      id: cloneId,
      title,
      x: clamp(source.x + 6, 4, 96),
      y: clamp(source.y + 6, 4, 96),
    };
    setGraph((g) => ({ ...g, nodes: [...g.nodes, node] }));
    setStates((s) => ({ ...s, [cloneId]: { status: "pending", detail: "", model: "" } }));
    setSelected(cloneId);
    setEditing(cloneId);
    pushLog(cloneId, `duplicated ${source.title}`);
  }

  function resetGraph() {
    if (running) return;
    setGraph({
      nodes: DEFAULT_GRAPH.nodes.map((n) => ({ ...n })),
      edges: DEFAULT_GRAPH.edges.map((e) => ({ ...e })),
    });
    setStates(emptyStates(DEFAULT_GRAPH));
    setSelected(null);
    setEditing(null);
    setFilter("all");
    pushLog("output", "restored the default pipeline");
  }

  function clearGraph() {
    if (running) return;
    const plan = graph.nodes.find((n) => n.kind === "plan");
    setGraph({ nodes: plan ? [{ ...plan }] : [], edges: [] });
    setStates(plan ? { [plan.id]: { status: "pending", detail: "", model: "" } } : {});
    setSelected(plan?.id ?? null);
    setEditing(null);
    setFilter("all");
    pushLog("output", plan ? "canvas cleared · the project brief stays" : "canvas cleared");
  }

  // ------------------------------------------------ pointer / menu

  function canvasPoint(clientX: number, clientY: number) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 50, y: 50 };
    const mx = (110 / rect.width) * 100;
    const my = (70 / rect.height) * 100;
    return {
      x: clamp(((clientX - rect.left) / rect.width) * 100, mx, 100 - mx),
      y: clamp(((clientY - rect.top) / rect.height) * 100, my, 100 - my),
    };
  }

  function openCanvasMenu(e: RMouseEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: Math.min(e.clientX, window.innerWidth - 230),
      y: Math.min(e.clientY, window.innerHeight - 300),
      at: canvasPoint(e.clientX, e.clientY),
    });
  }

  function openNodeMenu(e: RMouseEvent, id: string) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: Math.min(e.clientX, window.innerWidth - 230),
      y: Math.min(e.clientY, window.innerHeight - 260),
      nodeId: id,
    });
  }

  function openEdgeMenu(e: RMouseEvent<SVGPathElement>, id: string) {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: Math.min(e.clientX, window.innerWidth - 230),
      y: Math.min(e.clientY, window.innerHeight - 140),
      edgeId: id,
    });
  }

  function startDrag(e: RPointerEvent<HTMLDivElement>, node: GraphNode) {
    if (editing === node.id) return;
    e.stopPropagation();
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = rect.left + (node.x / 100) * rect.width;
    const py = rect.top + (node.y / 100) * rect.height;
    dragRef.current = { id: node.id, dx: e.clientX - px, dy: e.clientY - py };
    canvasRef.current?.setPointerCapture(e.pointerId);
    setSelected(node.id);
    setMenu(null);
  }

  function startConnect(e: RPointerEvent<HTMLDivElement>, node: GraphNode) {
    e.stopPropagation();
    e.preventDefault();
    if (running) return;
    connectRef.current = node.id;
    const p = canvasPoint(e.clientX, e.clientY);
    setConnectPos({ x: p.x, y: p.y });
    canvasRef.current?.setPointerCapture(e.pointerId);
    setMenu(null);
  }

  function onCanvasPointerMove(e: RPointerEvent<HTMLDivElement>) {
    if (dragRef.current) {
      const node = graph.nodes.find((n) => n.id === dragRef.current?.id);
      if (!node) return;
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const mx = (110 / rect.width) * 100;
      const my = (70 / rect.height) * 100;
      const x = clamp(((e.clientX - dragRef.current.dx - rect.left) / rect.width) * 100, mx, 100 - mx);
      const y = clamp(((e.clientY - dragRef.current.dy - rect.top) / rect.height) * 100, my, 100 - my);
      updateNode(node.id, { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
    } else if (connectRef.current) {
      setConnectPos(canvasPoint(e.clientX, e.clientY));
    }
  }

  function onCanvasPointerUp(e: RPointerEvent<HTMLDivElement>) {
    if (connectRef.current) {
      const target = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)
        ?.closest("[data-node-id]") as HTMLElement | null;
      const to = target?.dataset.nodeId;
      if (to && to !== connectRef.current) {
        addEdge(connectRef.current, to);
        pushLog("output", `connected ${connectRef.current} → ${to}`);
      }
    }
    dragRef.current = null;
    connectRef.current = null;
    setConnectPos(null);
  }

  // ------------------------------------------------ run

  function pushLog(node: string, text: string) {
    setLog((prev) => [...prev.slice(-799), { node, text }]);
  }

  // While a build runs, the nav is not in use: fold it on narrow windows so
  // the graph gets the room. The burger (or Ctrl+B) reopens it any time.
  function focusCanvas() {
    if (window.innerWidth < 1200) {
      window.dispatchEvent(new CustomEvent("nw:nav-open", { detail: false }));
    }
  }

  // Drag the divider to trade canvas width for output width (or the reverse).
  // Updating the section's basis directly keeps the drag smooth: React state
  // (which re-renders the graph and preview) only updates once, on release.
  function startSplitDrag(e: RPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const panel = splitRef.current;
    const out = outRef.current;
    if (!panel || !out) return;
    const rect = panel.getBoundingClientRect();
    resizingRef.current = true;
    splitTarget.current = split;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.body.classList.add("team-resizing");

    const apply = () => {
      splitRaf.current = null;
      out.style.flexBasis = `${splitTarget.current}%`;
    };
    const move = (ev: PointerEvent) => {
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      // Keep both the preview and the node canvas usable.
      splitTarget.current = Math.min(68, Math.max(30, pct));
      if (splitRaf.current == null) splitRaf.current = requestAnimationFrame(apply);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (splitRaf.current != null) {
        cancelAnimationFrame(splitRaf.current);
        splitRaf.current = null;
      }
      out.style.flexBasis = `${splitTarget.current}%`;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.body.classList.remove("team-resizing");
      resizingRef.current = false;
      setSplit(splitTarget.current);
      // Re-measure the canvas once now that the drag has settled.
      const box = canvasRef.current?.getBoundingClientRect();
      if (box) setCanvasSize({ w: Math.max(1, box.width), h: Math.max(1, box.height) });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  // Pull the generated-site manifest for a team task. Called on resume and
  // whenever the run writes files, so the top output pane stays current.
  async function loadOutput(id: number | null = taskRef.current) {
    if (!id) return;
    setOutTaskId(id);
    setOutLoading(true);
    try {
      const m = await api.get<OutputManifest>(`/computer/tasks/${id}/output`);
      setManifest(m);
      setEntryRel((prev) =>
        prev && m.entries.some((e) => e.path === prev) ? prev : m.primary_entry || "");
      setSourceRel((prev) =>
        prev && m.sources.some((e) => e.path === prev) ? prev : m.primary_source || "");
      setOutTab((tab) =>
        tab === "preview" && !m.primary_entry ? (m.primary_source ? "code" : "log") : tab);
    } catch {
      setManifest(null);
    } finally {
      setOutLoading(false);
    }
  }

  useEffect(() => {
    if (outTab !== "code" || !manifest || !sourceRel) return;
    let alive = true;
    setSourceLoading(true);
    const root = manifest.workspace.replace(/[\\/]+$/, "");
    api.post<{ content: string }>("/computer/files/read", { path: `${root}/${sourceRel}` })
      .then((r) => { if (alive) setSourceCode(r.content || ""); })
      .catch((e) => { if (alive) setSourceCode(`Could not read ${sourceRel}\n\n${String(e)}`); })
      .finally(() => { if (alive) setSourceLoading(false); });
    return () => { alive = false; };
  }, [outTab, manifest, sourceRel]);


  function nodeTitle(id: string): string {
    return graph.nodes.find((n) => n.id === id)?.title || id;
  }

  const speedSteps = SPEEDS.find((s) => s.id === speed)?.steps ?? 48;
  const planNode = graph.nodes.find((n) => n.kind === "plan") || null;
  const planPrompt = useMemo(() => {
    if (planNode) return planNode.prompt.trim();   // the Plan node is the project brief
    const roots = graph.nodes.filter(
      (n) => !graph.edges.some((e) => e.to === n.id) && n.prompt.trim()
    );
    return roots[0]?.prompt.trim() || "";
  }, [graph, planNode]);

  function focusBrief(selectAll = false) {
    const el = briefRef.current;
    if (!el) return;
    if (planNode) setSelected(planNode.id);
    el.focus();
    if (selectAll) el.select();
  }

  function attachStream(taskId: number, session: string, resumed = false) {
    esRef.current?.close();
    const es = new EventSource(`/api/research/${session}/events`);
    esRef.current = es;
    let sawEvent = false;
    es.onmessage = (m) => {
      sawEvent = true;
      const msg = JSON.parse(m.data);
      const p = (msg.payload || {}) as Record<string, unknown>;
      const nodeId = String(p.node || codingRef.current || runningNodeRef.current || "");
      if (msg.type === "team_stage") {
        const id = String(p.node || "");
        if (!id) return;
        const status = (p.status as StageStatus) || "pending";
        const kind = String(p.kind || p.stage || "");
        if (status === "running") {
          runningNodeRef.current = id;
          if (kind === "coding") codingRef.current = id;
        }
        if (status === "done" || status === "failed" || status === "skipped") {
          if (runningNodeRef.current === id) runningNodeRef.current = null;
          if (codingRef.current === id) codingRef.current = null;
        }
        setStates((prev) => {
          const cur = prev[id] || { status: "pending", detail: "", model: "" };
          return {
            ...prev,
            [id]: {
              status,
              detail: String(p.detail || cur.detail || ""),
              model: String(p.model || cur.model || ""),
              elapsedMs: typeof p.elapsed_ms === "number" ? (p.elapsed_ms as number) : cur.elapsedMs,
            },
          };
        });
        const label = String(p.label || nodeTitle(id));
        if (status === "running") pushLog(id, `◆ ${label} · ${shortRef(String(p.model || ""))} working…`);
        else if (status === "done") pushLog(id, `✔ ${label} done${p.detail ? ` — ${p.detail}` : ""}`);
        else if (status === "failed") pushLog(id, `✖ ${label} failed${p.detail ? ` — ${p.detail}` : ""}`);
        else if (status === "skipped") pushLog(id, `· ${label} skipped${p.detail ? ` — ${p.detail}` : ""}`);
      } else if (msg.type === "team_plan" && p.summary) {
        pushLog(nodeId || "output", `plan: ${p.project_name || "project"} — ${p.summary}`);
      } else if (msg.type === "team_files" && Array.isArray(p.files)) {
        const list = (p.files as unknown[]).map(String);
        pushLog(nodeId || "output", `+ ${list.join(", ")}`);
        void loadOutput(taskId);
      } else if (msg.type === "team_output") {
        const entry = p.entry ? String(p.entry) : "";
        if (entry) pushLog(nodeId || "output", `↻ preview: ${entry}`);
        if (p.build_ok === false) {
          pushLog(nodeId || "output", "⚠ preview build failed — see the log");
        }
        void loadOutput(taskId);
      } else if (msg.type === "team_council") {
        const stage = String(p.stage || "");
        const count = Number(p.count || 0);
        const label = stage === "plan" ? "plan proposals" : "review verdicts";
        if (count > 0) pushLog(nodeId || "output", `◆ council: ${count} ${label}`);
      } else if (msg.type === "note" && p.text) {
        pushLog(nodeId || "output", `» ${String(p.text).trim()}`);
      } else if (msg.type === "tool" && p.tool) {
        const args = (p.args || {}) as Record<string, unknown>;
        const target = args.path ?? args.command ?? args.name ?? "";
        pushLog(nodeId || "output",
          `· ${VERB[String(p.tool)] || p.tool} ${String(target).slice(0, 90)}`.trim());
        // Refresh the output pane while the agent writes, at most every 6s, so
        // the preview appears as soon as a site entry exists — not only at the end.
        const tool = String(p.tool);
        if ((tool === "write_file" || tool === "edit_file"
          || tool === "execute_command") && Date.now() - outRefreshAt.current > 6000) {
          outRefreshAt.current = Date.now();
          void loadOutput(taskId);
        }
      } else if (msg.type === "command" && p.command) {
        pushLog(nodeId || "output",
          `$ ${p.command}${p.exit_code !== undefined && p.exit_code !== null ? `   exit=${p.exit_code}` : ""}`);
      } else if (msg.type === "stage_done" && p.status) {
        pushLog(nodeId || "output", `✔ coding stage: ${p.status}`);
      } else if (msg.type === "warning" && p.message) {
        pushLog(nodeId || "output", `⚠ ${String(p.message)}`);
      } else if (msg.type === "error" && p.message) {
        pushLog(nodeId || "output", `[ERROR] ${String(p.message)}`);
      } else if (msg.type === "done") {
        if (p.summary) {
          setSummary(String(p.summary));
          pushLog("output", String(p.summary));
        }
        pushLog("output", `■ run ${p.status}`);
        const rec = readRun();
        if (rec && rec.taskId === taskId) writeRun({ ...rec, seenDone: true });
        es.close();
        esRef.current = null;
        runningNodeRef.current = null;
        codingRef.current = null;
        setRunning(false);
        void loadOutput(taskId);
      }
    };
    es.onerror = () => {
      es.close();
      esRef.current = null;
      runningNodeRef.current = null;
      codingRef.current = null;
      setRunning(false);
      if (resumed && !sawEvent) {
        const rec = readRun();
        if (rec && rec.taskId === taskId) writeRun({ ...rec, seenDone: true });
        pushLog("output", "⚠ previous run history is no longer available");
      } else {
        pushLog("output", "⚠ live stream closed");
      }
    };
  }

  async function resumeRun() {
    const rec = readRun();
    if (!rec) return;
    const stale = Date.now() - rec.startedAt > 12 * 60 * 60 * 1000;
    if (stale) writeRun({ ...rec, seenDone: true });
    let task: TaskRow;
    try {
      task = await api.get<TaskRow>(`/computer/tasks/${rec.taskId}`);
    } catch {
      // Keep the record: a transient backend restart must not erase the run.
      return;
    }
    if (!String(task.prompt || "").startsWith("[team]")) {
      writeRun(null);
      return;
    }
    taskRef.current = task.id;
    setOutTaskId(task.id);
    if (task.workspace) {
      setWs(task.workspace);
      setWorkspace(task.workspace);
    }
    // A finished run only needs its output restored, not a stream reattach.
    if (rec.seenDone || stale) {
      setRunning(false);
      if (task.summary) setSummary(task.summary);
      void loadOutput(task.id);
      return;
    }
    setLog([]);
    setSummary("");
    setFilter("all");
    runningNodeRef.current = null;
    codingRef.current = null;
    setStates(emptyStates(graph));
    if (!task.progress) {
      // Backend restarted: no live event history, but keep the final summary.
      setRunning(false);
      writeRun({ ...rec, seenDone: true });
      if (task.summary) {
        setSummary(task.summary);
        pushLog("output", task.summary);
      }
      pushLog("output", `■ previous run #${task.id} ${task.status}`);
      void loadOutput(task.id);
      return;
    }
    const active = task.status === "running" || task.status === "queued";
    if (active) focusCanvas();
    setRunning(active);
    pushLog("output", `↻ resumed run #${task.id}${active ? " · still running" : ` · ${task.status}`}`);
    void loadOutput(task.id);
    attachStream(task.id, rec.session, true);
  }

  async function start() {
    setErr("");
    if (!ws) {
      setErr("Choose or authorize a workspace first.");
      return;
    }
    if (planPrompt.length < 3) {
      setErr("Write the project brief in the Plan node (double-click it).");
      setEditing(graph.nodes.find((n) => n.kind === "plan")?.id || null);
      return;
    }
    setLog([]);
    setSummary("");
    setFilter("all");
    setManifest(null);
    setOutTaskId(null);
    setEntryRel("");
    setSourceRel("");
    setSourceCode("");
    setOutTab("preview");
    focusCanvas();
    setRunning(true);
    runningNodeRef.current = null;
    codingRef.current = null;
    setStates(emptyStates(graph));
    const payload = {
      nodes: graph.nodes.map((n) => ({
        id: n.id, kind: n.kind, title: n.title,
        prompt: n.prompt, model: n.model,
      })),
      edges: graph.edges.map((e) => ({ from: e.from, to: e.to })),
    };
    try {
      const res = await api.post<{ task_id: number; progress_session: string }>(
        "/computer/team/start",
        {
          prompt: planPrompt,
          workspace: ws,
          max_steps: speedSteps,
          models: {},
          graph: payload,
          council,
        }
      );
      taskRef.current = res.task_id;
      writeRun({
        taskId: res.task_id,
        session: res.progress_session,
        workspace: ws,
        startedAt: Date.now(),
      });
      pushLog("output", `run #${res.task_id} started · ${graph.nodes.length} nodes · ${speedSteps} steps · council ${council ? "on" : "off"}`);
      attachStream(res.task_id, res.progress_session);
    } catch (e) {
      setErr(String(e));
      setRunning(false);
      pushLog("output", `[ERROR] ${String(e)}`);
    }
  }

  async function stop() {
    const id = taskRef.current;
    esRef.current?.close();
    esRef.current = null;
    runningNodeRef.current = null;
    codingRef.current = null;
    setRunning(false);
    const rec = readRun();
    if (rec) writeRun({ ...rec, seenDone: true });
    if (id) {
      try {
        await api.post(`/research/code-${id}/stop`);
      } catch {
        /* task may already be finished */
      }
      pushLog("output", "■ stop requested");
    }
  }

  // ------------------------------------------------ derived

  const grouped = useMemo(() => {
    const map = new Map<string, TeamModel[]>();
    for (const m of meta?.models || []) {
      const list = map.get(m.provider) || [];
      list.push(m);
      map.set(m.provider, list);
    }
    return Array.from(map.entries());
  }, [meta]);

  const doneCount = graph.nodes.filter((n) => states[n.id]?.status === "done").length;
  const failed = graph.nodes.some((n) => states[n.id]?.status === "failed");
  const activeFolders = folders.filter((f) => f.active);
  const logs = filter === "all" ? log : log.filter((l) => l.node === filter);
  const selectedNode = graph.nodes.find((n) => n.id === selected) || null;
  const previewUrl = outTaskId && entryRel
    ? `/api/computer/tasks/${outTaskId}/preview/${entryRel.split("/").map(encodeURIComponent).join("/")}`
    : "";

  // Side-by-side leaves the canvas narrower than a full-width row did, so
  // cards shrink in tiers as the canvas narrows (wires follow real sizes).
  const cw = canvasSize.w;
  const tier = cw > 0 && cw < 460 ? 2 : cw > 0 && cw < 600 ? 1 : 0;
  const widthFor = (n: GraphNode) => {
    const editingThis = editing === n.id;
    if (n.kind === "plan") {
      if (editingThis) return tier === 2 ? 190 : tier === 1 ? 230 : 300;
      return tier === 2 ? 150 : tier === 1 ? 180 : cw > 0 && cw < 760 ? 220 : 260;
    }
    if (editingThis) return tier === 2 ? 150 : tier === 1 ? 200 : 260;
    return tier === 2 ? 130 : tier === 1 ? 140 : cw > 0 && cw < 760 ? 170 : 190;
  };
  const halfWidth = (n: GraphNode) => (nodeSizes[n.id]?.w ?? widthFor(n)) / 2 + 1;
  const halfHeight = (n: GraphNode) =>
    (nodeSizes[n.id]?.h ?? (editing === n.id ? 110 : 84)) / 2;

  // Anchor wires on the side of each node that faces its partner so a
  // backwards edge (right-to-left) curves cleanly instead of looping around
  // the outside of the canvas.
  function wirePath(a: GraphNode, b: GraphNode): {
    sx: number; sy: number; tx: number; ty: number; d: string;
  } {
    const acx = (a.x / 100) * canvasSize.w;
    const acy = (a.y / 100) * canvasSize.h;
    const bcx = (b.x / 100) * canvasSize.w;
    const bcy = (b.y / 100) * canvasSize.h;
    const dx = bcx - acx;
    const dy = bcy - acy;
    if (Math.abs(dx) >= 48) {
      const dir = dx >= 0 ? 1 : -1;
      const sx = acx + dir * halfWidth(a);
      const sy = acy;
      const tx = bcx - dir * halfWidth(b);
      const ty = bcy;
      const bend = Math.max(30, Math.abs(tx - sx) * 0.45);
      return {
        sx, sy, tx, ty,
        d: `M ${sx} ${sy} C ${sx + dir * bend} ${sy}, ${tx - dir * bend} ${ty}, ${tx} ${ty}`,
      };
    }
    const gap = Math.abs(dy) - halfHeight(a) - halfHeight(b);
    if (gap >= 48) {
      const dir = dy >= 0 ? 1 : -1;
      const sx = acx;
      const sy = acy + dir * halfHeight(a);
      const tx = bcx;
      const ty = bcy - dir * halfHeight(b);
      const bend = Math.max(30, Math.abs(ty - sy) * 0.5);
      return {
        sx, sy, tx, ty,
        d: `M ${sx} ${sy} C ${sx} ${sy + dir * bend}, ${tx} ${ty - dir * bend}, ${tx} ${ty}`,
      };
    }
    // Nodes are stacked too closely for a short vertical hop: bow the wire
    // out around the right edge so it stays visible between the two cards.
    const sx = acx + halfWidth(a);
    const sy = acy;
    const tx = bcx + halfWidth(b);
    const ty = bcy;
    const bend = Math.max(42, Math.abs(ty - sy) * 0.4);
    return {
      sx, sy, tx, ty,
      d: `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx + bend} ${ty}, ${tx} ${ty}`,
    };
  }

  const wires = graph.edges.map((e) => {
    const a = graph.nodes.find((n) => n.id === e.from);
    const b = graph.nodes.find((n) => n.id === e.to);
    if (!a || !b) return null;
    return { edge: e, a, b, ...wirePath(a, b) };
  }).filter(Boolean) as {
    edge: GraphEdge; a: GraphNode; b: GraphNode;
    sx: number; sy: number; tx: number; ty: number; d: string;
  }[];

  // ------------------------------------------------ render

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5">
      {/* Slim toolbar — everything else lives in the canvas/output panes. */}
      <div className="flex flex-wrap items-center gap-1.5">
        {running ? (
          <button className="btn text-xs" onClick={stop} style={{ padding: "3px 10px" }}>
            ⏹ Stop
          </button>
        ) : (
          <button
            className="btn btn-primary text-xs"
            onClick={start}
            disabled={graph.nodes.length === 0 || !ws || planPrompt.length < 3}
            title={planPrompt.length < 3 ? "Write the project brief in the Plan node" : "Run the project graph"}
            style={{ padding: "3px 12px", fontWeight: 600 }}
          >
            ▶ Run
          </button>
        )}
        <span className="font-mono text-[10px]"
          style={{
            color: failed ? "var(--err)" : running ? "var(--accent)" : doneCount === graph.nodes.length && doneCount > 0 ? "var(--ok)" : "var(--faint)",
          }}>
          {running ? "running" : `${doneCount}/${graph.nodes.length}`}
        </span>
        <select
          value={ws}
          onChange={(e) => selectWorkspace(e.target.value)}
          className="input"
          style={{ maxWidth: 170, width: "auto", padding: "3px 6px", fontSize: 11 }}
          disabled={running}
          title="Workspace"
        >
          <option value="">— workspace —</option>
          {activeFolders.map((f) => (
            <option key={f.path} value={f.path}>{f.path}</option>
          ))}
          {ws && !activeFolders.some((f) => f.path === ws) && <option value={ws}>{ws}</option>}
        </select>
        <button className="btn" onClick={addFolder} disabled={running}
          title="Choose another folder" style={{ padding: "3px 8px", fontSize: 11 }}>
          ＋
        </button>
        <select
          value={speed}
          onChange={(e) => setSpeed(e.target.value as SpeedId)}
          className="input"
          style={{ width: "auto", padding: "3px 6px", fontSize: 11 }}
          disabled={running}
          title="Step budget"
        >
          {SPEEDS.map((s) => (
            <option key={s.id} value={s.id}>{s.label} · {s.steps}</option>
          ))}
        </select>
        <button
          className="btn"
          onClick={() => setCouncil((v) => !v)}
          disabled={running}
          title={council
            ? "Council on: every team model plans and reviews independently, then the lead merges the best ideas (better, a little slower)"
            : "Council off: only the lead plans and reviews (faster)"}
          style={{
            padding: "3px 8px",
            fontSize: 11,
            borderColor: council ? "var(--accent)" : "var(--border-strong)",
            color: council ? "var(--accent)" : "var(--muted)",
          }}
        >
          ◆ {council ? "Council" : "Solo"}
        </button>
      </div>

      {err && <div className="panel p-2 text-xs" style={{ color: "var(--err)" }}>{err}</div>}

      <div
        ref={splitRef}
        className="flex min-h-0 flex-1 flex-row overflow-hidden"
        style={{
          background: "transparent",
          overflow: editing ? "visible" : "hidden",
          zIndex: editing ? 20 : undefined,
        }}
      >
        {/* left: generated website / code / run log */}
        <section ref={outRef} className="flex min-h-0 min-w-[240px] flex-col overflow-hidden" style={{ flex: `0 0 ${split}%` }}>
          <div className="flex flex-wrap items-center gap-1.5 px-1 py-1">
            <div className="flex overflow-hidden rounded-md border" style={{ borderColor: "var(--border-strong)" }}>
              {(["preview", "code", "log"] as OutputTab[]).map((t) => (
                <button
                  key={t}
                  onClick={() => setOutTab(t)}
                  className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider"
                  style={{
                    background: outTab === t ? "var(--accent-soft)" : "transparent",
                    color: outTab === t ? "var(--accent)" : "var(--muted)",
                    borderRight: t !== "log" ? "1px solid var(--border)" : undefined,
                  }}
                >
                  {t === "preview" ? "Preview" : t === "code" ? "Code" : "Log"}
                </button>
              ))}
            </div>
            <span className="text-[10px]" style={{ color: "var(--faint)" }}>
              {outLoading
                ? "scanning workspace…"
                : manifest
                  ? `${manifest.file_count} file${manifest.file_count === 1 ? "" : "s"}`
                  : running
                    ? "waiting for output…"
                    : "no output yet"}
            </span>
            <div className="ml-auto flex items-center gap-1.5">
              {outTab === "preview" && manifest && manifest.entries.length > 1 && (
                <select
                  value={entryRel}
                  onChange={(e) => setEntryRel(e.target.value)}
                  className="input"
                  style={{ maxWidth: 170, padding: "2px 6px", fontSize: 10, width: "auto" }}
                >
                  {manifest.entries.map((f) => <option key={f.path} value={f.path}>{f.path}</option>)}
                </select>
              )}
              {outTab === "code" && manifest && manifest.sources.length > 1 && (
                <select
                  value={sourceRel}
                  onChange={(e) => setSourceRel(e.target.value)}
                  className="input"
                  style={{ maxWidth: 190, padding: "2px 6px", fontSize: 10, width: "auto" }}
                >
                  {manifest.sources.map((f) => <option key={f.path} value={f.path}>{f.path}</option>)}
                </select>
              )}
              {outTab === "log" && (
                <>
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    className="input"
                    style={{ maxWidth: 170, padding: "2px 6px", fontSize: 10, width: "auto" }}
                  >
                    <option value="all">All nodes</option>
                    {graph.nodes.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
                    <option value="output">System</option>
                  </select>
                  <button className="btn" style={{ padding: "2px 7px", fontSize: 10, lineHeight: 1.2 }} onClick={() => setLog([])} disabled={log.length === 0}>
                    Clear
                  </button>
                </>
              )}
              <button
                className="btn"
                style={{ padding: "3px 8px", fontSize: 11, lineHeight: 1.2 }}
                onClick={() => {
                  if (taskRef.current) void loadOutput(taskRef.current);
                  setPreviewNonce((n) => n + 1);
                }}
                disabled={!taskRef.current || outLoading}
                title="Reload output"
              >
                ↻
              </button>
              {outTab === "preview" && previewUrl && (
                <a
                  className="btn"
                  style={{ padding: "3px 8px", fontSize: 10, lineHeight: 1.2 }}
                  href={`${previewUrl}?v=${previewNonce}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open ↗
                </a>
              )}
            </div>
          </div>

          <div className="relative min-h-0 flex-1 overflow-hidden">
            {outTab === "preview" ? (
              previewUrl ? (
                <iframe
                  key={`${previewUrl}-${previewNonce}`}
                  src={`${previewUrl}?v=${previewNonce}`}
                  title="Generated website preview"
                  className="h-full w-full border-0 bg-white"
                  sandbox="allow-scripts allow-forms allow-modals allow-popups allow-same-origin"
                  onLoad={(e) => {
                    try { e.currentTarget.contentWindow?.scrollTo(0, 0); } catch { /* ignore */ }
                  }}
                />
              ) : (
                <div className="grid h-full place-items-center p-3">
                  <div className="max-w-md text-center">
                    <div className="text-sm font-semibold" style={{ color: "var(--text)" }}>
                      {outLoading
                        ? "Scanning the workspace…"
                        : running
                          ? "Building your project…"
                          : "No website preview yet"}
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed" style={{ color: "var(--faint)" }}>
                      {running
                        ? "Generated files will appear here as the coding node writes them."
                        : manifest?.sources.length
                          ? "This run produced code but no HTML entry file. Open the Code tab to inspect it."
                          : planPrompt.length < 3
                            ? "Write the project brief in the Plan node, then press Run."
                            : "Press Run and the generated website or code will show up here."}
                    </p>
                    {summary && (
                      <p className="mt-2 line-clamp-4 text-[10px] leading-relaxed" style={{ color: "var(--muted)" }}>
                        {summary}
                      </p>
                    )}
                  </div>
                </div>
              )
            ) : outTab === "code" ? (
              <div className="flex h-full flex-col">
                <div className="flex items-center gap-2 border-b px-3 py-1 text-[10px] font-mono" style={{ borderColor: "var(--border)", color: "var(--muted)" }}>
                  <span className="truncate">{sourceRel || "no file selected"}</span>
                  {sourceCode && (
                    <button
                      className="btn ml-auto"
                      style={{ padding: "2px 7px", fontSize: 9, lineHeight: 1.3 }}
                      onClick={() => { void navigator.clipboard?.writeText(sourceCode); }}
                    >
                      Copy
                    </button>
                  )}
                </div>
                <pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed" style={{ color: "var(--text)" }}>
                  <code>{sourceLoading ? "Loading…" : sourceCode || "No source files found yet."}</code>
                </pre>
              </div>
            ) : (
              <div ref={logRef} className="h-full overflow-y-auto p-2 font-mono text-[11px] leading-relaxed">
                {logs.length === 0 && (
                  <div style={{ color: "var(--faint)" }}>
                    {graph.nodes.length === 0
                      ? "Right-click the canvas to add a node."
                      : planPrompt.length < 3
                        ? "Write the project brief in the Plan node, then press Run."
                        : "Streaming output from every node appears here."}
                  </div>
                )}
                {logs.map((l, i) => {
                  const node = graph.nodes.find((n) => n.id === l.node);
                  const color = node ? KIND_META[node.kind].color : "var(--muted)";
                  return (
                    <div key={i} className="slide-in whitespace-pre-wrap break-words">
                      <span style={{ color }}>[{node?.title || (l.node === "output" ? "system" : l.node)}]</span>{" "}
                      <span style={{ color: "var(--muted)" }}>{l.text}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={startSplitDrag}
          className="group relative w-2 shrink-0 cursor-col-resize"
          style={{ background: "transparent" }}
          title="Drag to resize the output and canvas"
        >
          <div
            className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 opacity-0 transition group-hover:opacity-100"
            style={{ background: "var(--border-strong)" }}
          />
          <div
            className="absolute left-1/2 top-1/2 h-12 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0 transition group-hover:opacity-100"
            style={{ background: "var(--border-strong)" }}
          />
        </div>

        {/* right: the node canvas */}
        <section
          ref={canvasRef}
          onContextMenu={openCanvasMenu}
          onPointerMove={onCanvasPointerMove}
          onPointerUp={onCanvasPointerUp}
          onPointerDown={() => { setMenu(null); setLinkFrom(null); }}
          className="team-grid relative min-h-0 min-w-0 touch-none"
          style={{
            flex: "1 1 0%",
            background: "radial-gradient(circle at 50% 0%, rgba(139,157,255,0.06), transparent 55%)",
            overflow: editing ? "visible" : "hidden",
          }}
        >
            <svg
              className="absolute inset-0 h-full w-full"
              viewBox={`0 0 ${canvasSize.w} ${canvasSize.h}`}
              preserveAspectRatio="none"
              style={{ pointerEvents: "none" }}
            >
              {wires.map(({ edge, a, b, d }) => {
                const src = states[a.id]?.status || "pending";
                const dst = states[b.id]?.status || "pending";
                const color = STATUS_COLOR[dst].fg;
                const flowing = src === "running" || dst === "running";
                return (
                  <g key={edge.id}>
                    <path
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth={2}
                      strokeOpacity={dst === "pending" ? 0.28 : 0.72}
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                    {flowing && (
                      <path
                        d={d}
                        fill="none"
                        stroke={color}
                        strokeWidth={3}
                        strokeOpacity={0.95}
                        strokeLinecap="round"
                        strokeDasharray="1.5 10"
                        className="team-wire-flow"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    <path
                      d={d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={16}
                      data-edge-id={edge.id}
                      vectorEffect="non-scaling-stroke"
                      style={{ pointerEvents: "stroke", cursor: "context-menu" }}
                      onContextMenu={(ev) => openEdgeMenu(ev, edge.id)}
                    />
                  </g>
                );
              })}
              {connectRef.current && connectPos && (() => {
                const a = graph.nodes.find((n) => n.id === connectRef.current);
                if (!a) return null;
                const acx = (a.x / 100) * canvasSize.w;
                const acy = (a.y / 100) * canvasSize.h;
                const tx = (connectPos.x / 100) * canvasSize.w;
                const ty = (connectPos.y / 100) * canvasSize.h;
                const dx = tx - acx;
                let d: string;
                if (Math.abs(dx) >= 48) {
                  const dir = dx >= 0 ? 1 : -1;
                  const sx = acx + dir * halfWidth(a);
                  const bend = Math.max(30, Math.abs(tx - sx) * 0.45);
                  d = `M ${sx} ${acy} C ${sx + dir * bend} ${acy}, ${tx - dir * bend} ${ty}, ${tx} ${ty}`;
                } else {
                  const dir = ty >= acy ? 1 : -1;
                  const sy = acy + dir * halfHeight(a);
                  const bend = Math.max(30, Math.abs(ty - sy) * 0.5);
                  d = `M ${acx} ${sy} C ${acx} ${sy + dir * bend}, ${tx} ${ty - dir * bend}, ${tx} ${ty}`;
                }
                return (
                  <path
                    d={d}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    strokeDasharray="5 5"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })()}
            </svg>

            {graph.nodes.map((n) => {
              const st = states[n.id] || { status: "pending" as StageStatus, detail: "", model: "" };
              const c = STATUS_COLOR[st.status];
              const km = KIND_META[n.kind];
              const isSel = selected === n.id;
              const isEdit = editing === n.id;
              return (
                <div
                  key={n.id}
                  data-node-id={n.id}
                  onPointerDown={(e) => startDrag(e, n)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (linkFrom && linkFrom !== n.id) {
                      addEdge(linkFrom, n.id);
                      pushLog("output", `connected ${nodeTitle(linkFrom)} → ${n.title}`);
                      setLinkFrom(null);
                      setMenu(null);
                      return;
                    }
                    setSelected(n.id);
                    setMenu(null);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!running) {
                      setSelected(n.id);
                      setEditing(n.id);
                    }
                  }}
                  onContextMenu={(e) => openNodeMenu(e, n.id)}
                  className={`team-node absolute z-10 -translate-x-1/2 -translate-y-1/2 select-none rounded-xl border text-left shadow-lg ${
                    st.status === "running" ? "team-node-running" : ""
                  }`}
                  style={{
                    left: `${n.x}%`,
                    top: `${n.y}%`,
                    width: widthFor(n),
                    background: c.bg,
                    borderColor: c.bd,
                    boxShadow: isSel ? `0 0 0 2px ${c.fg}, 0 10px 28px rgba(0,0,0,0.45)` : "0 10px 28px rgba(0,0,0,0.45)",
                    cursor: isEdit ? "default" : "grab",
                  }}
                >
                  <div className="flex items-center gap-2 px-3 pt-2">
                    <span
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[12px]"
                      style={{ background: "rgba(0,0,0,0.25)", color: km.color, border: `1px solid ${c.bd}` }}
                    >
                      {km.icon}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-semibold" style={{ color: "var(--text)" }}>
                        {n.title}
                      </div>
                      <div className="text-[9px] uppercase tracking-wider" style={{ color: km.color }}>
                        {km.label}
                      </div>
                    </div>
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: c.fg, boxShadow: st.status === "running" ? `0 0 8px ${c.fg}` : undefined }}
                    />
                  </div>

                  <div className="flex items-center gap-1 px-3 pt-1 text-[10px] font-mono" style={{ color: "var(--muted)" }}>
                    <span className="truncate">
                      {n.model ? shortRef(n.model) : `auto · ${autoRole(n.kind)}`}
                    </span>
                    <span className="ml-auto shrink-0" style={{ color: c.fg }}>
                      {st.elapsedMs ? fmtMs(st.elapsedMs) : STATUS_WORD[st.status]}
                    </span>
                  </div>

                  {isEdit ? (
                    <div className="space-y-1.5 px-3 pb-3 pt-2" onPointerDown={(e) => e.stopPropagation()}>
                      <label className="block text-[9px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>
                        Title
                        <input
                          className="input mt-0.5 w-full text-xs"
                          value={n.title}
                          onChange={(e) => updateNode(n.id, { title: e.target.value })}
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-1.5">
                        <label className="block text-[9px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>
                          Type
                          <select
                            className="input mt-0.5 w-full text-[11px]"
                            value={n.kind}
                            disabled={running || n.kind === "plan"}
                            title={n.kind === "plan" ? "The Plan node is the permanent project brief" : undefined}
                            onChange={(e) => updateNode(n.id, { kind: e.target.value as NodeKind })}
                          >
                            {KINDS.map((k) => <option key={k} value={k}>{KIND_META[k].label}</option>)}
                          </select>
                        </label>
                        <label className="block text-[9px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>
                          Model
                          <select
                            className="input mt-0.5 w-full text-[11px]"
                            value={n.model}
                            onChange={(e) => updateNode(n.id, { model: e.target.value })}
                          >
                            <option value="">Auto · {autoRole(n.kind)}</option>
                            {grouped.map(([provider, list]) => (
                              <optgroup key={provider} label={provider}>
                                {list.map((m) => (
                                  <option key={m.ref} value={m.ref}>{m.label || m.model}</option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                        </label>
                      </div>
                      <label className="block text-[9px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>
                        Prompt
                        <textarea
                          className="input mt-0.5 w-full resize-none text-[11px]"
                          rows={n.kind === "plan" ? 4 : 3}
                          value={n.prompt}
                          placeholder={n.kind === "plan"
                            ? "Describe the project you want built…"
                            : "Instructions for this node…"}
                          onChange={(e) => updateNode(n.id, { prompt: e.target.value })}
                          ref={n.kind === "plan" ? briefRef : undefined}
                          onContextMenu={(e) => {
                            if (n.kind !== "plan") return;
                            e.preventDefault();
                            e.stopPropagation();
                            e.currentTarget.focus();
                            e.currentTarget.select();
                          }}
                        />
                      </label>
                      <div className="flex items-center gap-1.5 pt-0.5">
                        <button className="btn btn-primary text-[11px]" onClick={() => setEditing(null)}>
                          Done
                        </button>
                        {n.kind !== "plan" && (
                          <button className="btn text-[11px]" onClick={() => deleteNode(n.id)} disabled={running}>
                            Delete
                          </button>
                        )}
                        <span className="ml-auto text-[9px]" style={{ color: "var(--faint)" }}>
                          saved automatically
                        </span>
                      </div>
                    </div>
                  ) : n.kind === "plan" ? (
                    <div
                      className="space-y-1.5 px-3 pb-2 pt-1"
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="mr-auto text-[8px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>
                          Input · project brief
                        </span>
                        <span className="text-[9px]" style={{ color: "var(--faint)" }}>
                          {n.prompt.trim().length}
                        </span>
                        <button
                          className="btn btn-primary"
                          style={{ padding: "1px 7px", fontSize: 9, lineHeight: 1.4, borderRadius: 6 }}
                          disabled={running || !ws || planPrompt.length < 3}
                          title={!ws ? "Choose a workspace first" : planPrompt.length < 3 ? "Write the brief first" : "Run the graph"}
                          onClick={(e) => { e.stopPropagation(); void start(); }}
                        >
                          ▶ Run
                        </button>
                      </div>
                      <textarea
                        ref={briefRef}
                        className="input team-brief w-full resize-none text-[11px] leading-snug"
                        rows={canvasSize.h >= 520 ? 3 : 2}
                        value={n.prompt}
                        placeholder="Write the project brief…"
                        disabled={running}
                        title="Right-click to select the whole brief"
                        onChange={(e) => updateNode(n.id, { prompt: e.target.value })}
                        onPointerDown={(e) => e.stopPropagation()}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          e.currentTarget.focus();
                          e.currentTarget.select();
                        }}
                      />
                      {st.status !== "pending" && st.detail && (
                        <div className="rounded-md border px-1.5 py-1" style={{ borderColor: "var(--border)", background: "rgba(0,0,0,0.18)" }}>
                          <div className="text-[8px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>Output</div>
                          <div className="line-clamp-2 text-[10px] leading-tight" style={{ color: c.fg }}>
                            {st.detail}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="px-3 pb-2 pt-1">
                      <div
                        className={`${canvasSize.h > 340 ? "line-clamp-2" : "line-clamp-1"} text-[10px] leading-tight`}
                        style={{ color: st.status !== "pending" && st.detail ? c.fg : n.prompt.trim() ? "var(--muted)" : "var(--faint)" }}
                      >
                        {st.status !== "pending" && st.detail
                          ? st.detail
                          : n.prompt.trim() || "No prompt yet — double-click to edit."}
                      </div>
                    </div>
                  )}

                  {/* connection handles */}
                  <div
                    title="Drag to connect to another node"
                    onPointerDown={(e) => startConnect(e, n)}
                    onContextMenu={(e) => e.stopPropagation()}
                    className="absolute -right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 cursor-crosshair rounded-full border-2 transition hover:scale-125"
                    style={{ background: "var(--panel)", borderColor: km.color }}
                  />
                  <div
                    className="absolute -left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 rounded-full border-2"
                    style={{ background: "var(--panel)", borderColor: "var(--border-strong)" }}
                  />
                </div>
              );
            })}

            {graph.nodes.length === 0 && (
              <div className="absolute inset-0 grid place-items-center">
                <div className="text-center text-sm" style={{ color: "var(--faint)" }}>
                  Right-click anywhere to add your first node.
                </div>
              </div>
            )}
        </section>
      </div>

      {/* context menu */}
      {menu && (
        <div
          className="fixed z-50 min-w-[210px] overflow-hidden rounded-lg border py-1 text-xs shadow-2xl"
          style={{ left: menu.x, top: menu.y, background: "var(--panel-3)", borderColor: "var(--border-strong)" }}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {menu.edgeId ? (
            <MenuItem label="Delete connection" danger onClick={() => { deleteEdge(menu.edgeId!); setMenu(null); }} />
          ) : menu.nodeId ? (
            <>
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>
                {graph.nodes.find((n) => n.id === menu.nodeId)?.title || "Node"}
              </div>
              <MenuItem label="Edit node" onClick={() => { setSelected(menu.nodeId!); setEditing(menu.nodeId!); setMenu(null); }} />
              {graph.nodes.find((n) => n.id === menu.nodeId)?.kind === "plan" && (
                <MenuItem label="Rewrite brief" onClick={() => { setMenu(null); focusBrief(true); }} />
              )}
              <MenuItem label="Duplicate node" onClick={() => { duplicateNode(menu.nodeId!); setMenu(null); }} />
              <MenuItem label="Connect to…" onClick={() => { setLinkFrom(menu.nodeId!); setMenu(null); pushLog("output", "click another node to connect it"); }} />
              <div className="my-1 border-t" style={{ borderColor: "var(--border)" }} />
              {graph.nodes.find((n) => n.id === menu.nodeId)?.kind === "plan" ? (
                <MenuItem label="Clear brief" danger onClick={() => {
                  const id = menu.nodeId!;
                  updateNode(id, { prompt: "" });
                  setMenu(null);
                  pushLog("output", "cleared the project brief");
                }} />
              ) : (
                <MenuItem label="Delete node" danger onClick={() => { deleteNode(menu.nodeId!); setMenu(null); }} />
              )}
            </>
          ) : (
            <>
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider" style={{ color: "var(--faint)" }}>
                Add node
              </div>
              {KINDS.map((k) => (
                <MenuItem
                  key={k}
                  label={`${KIND_META[k].icon}  ${KIND_META[k].label}`}
                  onClick={() => {
                    addNode(k, menu.at || { x: 50, y: 50 });
                    setMenu(null);
                  }}
                />
              ))}
              <div className="my-1 border-t" style={{ borderColor: "var(--border)" }} />
              <MenuItem label="Restore default pipeline" onClick={() => { resetGraph(); setMenu(null); }} />
              <MenuItem label="Clear canvas" danger onClick={() => { clearGraph(); setMenu(null); }} />
            </>
          )}
        </div>
      )}

      {selectedNode && (
        <div className="sr-only">Selected {selectedNode.title}</div>
      )}
      {!running && summary && <div className="sr-only">{summary}</div>}
    </div>
  );
}

function MenuItem({ label, onClick, danger }: { label: string; onClick: () => void; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      className="block w-full px-3 py-1.5 text-left transition hover:bg-white/5"
      style={{ color: danger ? "var(--err)" : "var(--text)" }}
    >
      {label}
    </button>
  );
}
