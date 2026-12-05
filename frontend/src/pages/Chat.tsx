import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { desktop } from "../desktop";
import { getWorkspace, onWorkspace, setWorkspace, shortPath } from "../workspace";

interface Turn {
  ts: string;
  role: "user" | "assistant";
  content: string;
  session?: string;
}

interface Attachment {
  name: string;
  mime: string;
  data: string;      // base64, no data: prefix
  size: number;
  preview?: string;  // data URL for image thumbnails
}

interface Msg {
  id: number;
  role: "user" | "assistant" | "error";
  text: string;
  model?: string;
  fallbackFrom?: string;
  fallbackReason?: string;
  attachments?: Attachment[];
}

interface ChatReply {
  reply: string;
  model?: string;
  requested?: string;
  fallback?: boolean;
  fallback_reason?: string;
}

interface ModelRef {
  ref: string;
  provider: string;
  model: string;
  default?: boolean;
}

interface Step {
  step: string;
  status: "pending" | "in_progress" | "completed";
}

interface Line {
  kind: "note" | "tool" | "cmd" | "warn" | "err";
  text: string;
}

interface Run {
  lines: Line[];
  plan: Step[];
  running: boolean;
}

interface BrowseData {
  path: string;
  parent: string;
  dirs: { name: string; path: string }[];
  roots: { name: string; path: string }[];
  authorized: string[];
}

const MODEL_KEY = "nw.model";

const VERB: Record<string, string> = {
  read_file: "Reading", write_file: "Writing", edit_file: "Editing",
  list_directory: "Listing", create_directory: "Creating folder",
  execute_command: "Running", run_tests: "Testing", build_project: "Building",
  install_dependency: "Installing", inspect_project: "Inspecting",
  update_plan: "Planning", git_checkpoint: "Saving checkpoint",
  git_diff: "Checking changes", search_files: "Searching",
  finish_task: "Wrapping up",
};

function target(args: Record<string, unknown> = {}): string {
  for (const k of ["path", "command", "app", "url", "name"]) {
    const v = args[k];
    if (v) return String(v).replace(/\n/g, " ").slice(0, 70);
  }
  return "";
}

export default function Chat() {
  const navigate = useNavigate();
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"chat" | "agent">("chat");
  const [workspace, setWsState] = useState(getWorkspace());
  const [models, setModels] = useState<ModelRef[]>([]);
  const [model, setModel] = useState(() => localStorage.getItem(MODEL_KEY) || "");
  const [checking, setChecking] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [picker, setPicker] = useState(false);
  const [notice, setNotice] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [termOpen, setTermOpen] = useState(false);
  const [termCmd, setTermCmd] = useState("");
  const [termOut, setTermOut] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const idRef = useRef(1);

  useEffect(() => {
    const off = onWorkspace((p) => setWsState(p));
    load();
    return off;
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, run?.lines.length, run?.plan.length]);

  async function load() {
    try {
      const h = await api.get<{ turns: Turn[] }>("/chat/history?limit=40");
      setMessages(
        (h.turns || []).map((t) => ({
          id: idRef.current++,
          role: t.role,
          text: t.content,
        }))
      );
    } catch { /* first run */ }
    try {
      const m = await api.get<{ model: string; models: ModelRef[] }>("/chat/meta");
      const list = m.models || [];
      setModels(list);
      const saved = localStorage.getItem(MODEL_KEY) || "";
      setModel(list.some((x) => x.ref === saved) ? saved : m.model || "");
    } catch { /* ignore */ }
    if (!getWorkspace()) {
      try {
        const f = await api.get<{ folders: { path: string; active: boolean }[] }>("/computer/folders");
        const first = f.folders?.find((x) => x.active);
        if (first) setWorkspace(first.path);
      } catch { /* ignore */ }
    }
  }

  function push(role: Msg["role"], text: string, modelRef?: string,
                extra?: { fallbackFrom?: string; fallbackReason?: string; attachments?: Attachment[] }) {
    setMessages((m) => [...m, {
      id: idRef.current++, role, text, model: modelRef,
      fallbackFrom: extra?.fallbackFrom, fallbackReason: extra?.fallbackReason,
      attachments: extra?.attachments,
    }]);
  }

  function readFile(file: File): Promise<Attachment | null> {
    return new Promise((resolve) => {
      if (file.size > 8 * 1024 * 1024) {
        setNotice(`${file.name} is larger than 8 MB.`);
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        if (comma < 0) { resolve(null); return; }
        const header = result.slice(0, comma);
        const mime = header.match(/data:([^;]+)/)?.[1] || file.type ||
          "application/octet-stream";
        const data = result.slice(comma + 1);
        resolve({
          name: file.name || "file",
          mime,
          data,
          size: file.size,
          preview: mime.startsWith("image/") ? result : undefined,
        });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  async function addFiles(files: FileList | File[]) {
    if (mode === "agent") {
      setNotice("Attachments are available in Chat mode.");
      return;
    }
    const list = Array.from(files);
    const room = Math.max(0, 8 - attachments.length);
    const next: Attachment[] = [];
    for (const file of list.slice(0, room)) {
      const att = await readFile(file);
      if (att) next.push(att);
    }
    if (next.length) setAttachments((cur) => [...cur, ...next].slice(0, 8));
  }

  function removeAttachment(index: number) {
    setAttachments((cur) => cur.filter((_, i) => i !== index));
  }

  async function browserScreenshot(): Promise<string> {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    try {
      const video = document.createElement("video");
      video.srcObject = stream;
      await video.play();
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d")?.drawImage(video, 0, 0);
      return canvas.toDataURL("image/png");
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  }

  async function captureScreen() {
    if (mode === "agent") {
      setNotice("Screenshots are available in Chat mode.");
      return;
    }
    try {
      const dataUrl = desktop?.captureScreen
        ? await desktop.captureScreen()
        : await browserScreenshot();
      if (!dataUrl) throw new Error("empty screenshot");
      const comma = dataUrl.indexOf(",");
      if (comma < 0) throw new Error("unexpected image data");
      const header = dataUrl.slice(0, comma);
      const mime = header.match(/data:([^;]+)/)?.[1] || "image/png";
      const data = dataUrl.slice(comma + 1);
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      setAttachments((cur) => [...cur, {
        name: `screenshot-${stamp}.png`,
        mime,
        data,
        size: Math.round(data.length * 0.75),
        preview: dataUrl,
      }].slice(0, 8));
    } catch (e) {
      setNotice(`Screenshot failed: ${String(e)}`);
    }
  }

  function switchModel(ref: string) {
    setModel(ref);
    localStorage.setItem(MODEL_KEY, ref);
    setNotice("");
  }

  async function checkModel() {
    if (!model || checking) return;
    setChecking(true);
    setNotice(`Testing ${model} with a real call…`);
    try {
      const r = await api.post<{ ok: boolean; latency_ms?: number; error?: string }>(
        "/chat/models/check", { ref: model });
      if (r.ok) {
        setNotice(`✔ ${model} works — real reply in ${r.latency_ms ?? 0}ms`);
      } else {
        setNotice(`✗ ${model} failed: ${r.error || "unknown error"}`);
      }
    } catch (e) {
      setNotice(`✗ test failed: ${String(e)}`);
    } finally {
      setChecking(false);
    }
  }

  async function ensureWorkspace(): Promise<string> {
    if (workspace) return workspace;
    const browse = await api.get<{ path: string }>("/computer/browse");
    const target = `${browse.path}/NeuralWeb Projects`;
    try {
      await api.post("/computer/browse/mkdir", { path: target });
    } catch {
      /* folder may already exist */
    }
    await api.post("/computer/folders", { path: target, label: "NeuralWeb Projects" });
    setWorkspace(target);
    return target;
  }

  async function runTerminal() {
    const command = termCmd.trim();
    if (!command || busy) return;
    if (!workspace) {
      setNotice("Choose a folder first (folder button below) so the command has a safe workspace.");
      setPicker(true);
      return;
    }
    setNotice("");
    setBusy(true);
    setTermOut(`$ ${command}\n…`);
    try {
      const r = await api.post<{
        exit_code: number | null;
        stdout: string;
        timed_out: boolean;
        sandbox_mode?: string;
      }>("/computer/terminal/execute", {
        workspace,
        command,
        timeout_seconds: 120,
      });
      const body = (r.stdout || "").trim() || "(no output)";
      const status = r.timed_out ? "timed out" : `exit ${r.exit_code ?? "?"}`;
      setTermOut(
        `$ ${command}\n${body}\n\n[${status}${r.sandbox_mode ? ` · ${r.sandbox_mode}` : ""}]`
      );
      setTermCmd("");
    } catch (e) {
      setTermOut(`$ ${command}\n${String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    const text = input.trim();
    const outgoing = attachments;
    if ((!text && outgoing.length === 0) || busy) return;
    if (mode === "agent" && outgoing.length > 0) {
      setNotice("Attachments are available in Chat mode — switch to Chat to send them.");
      return;
    }
    setNotice("");

    // Terminal access in Chat mode: a line starting with "!" runs a shell
    // command in the selected workspace and posts the real output here.
    if (mode === "chat" && text.startsWith("!") && outgoing.length === 0) {
      const command = text.slice(1).trim();
      if (!command) {
        setNotice("Type a command after ! — for example  !ls -la");
        return;
      }
      if (!workspace) {
        setNotice("Choose a folder first (folder button below) so the command has a safe workspace.");
        setPicker(true);
        return;
      }
      setInput("");
      push("user", `$ ${command}`);
      setBusy(true);
      try {
        const r = await api.post<{
          exit_code: number | null;
          stdout: string;
          timed_out: boolean;
          sandbox_mode?: string;
        }>("/computer/terminal/execute", {
          workspace,
          command,
          timeout_seconds: 120,
        });
        const body = (r.stdout || "").trim() || "(no output)";
        const status = r.timed_out ? "timed out" : `exit ${r.exit_code ?? "?"}`;
        push(
          "assistant",
          `\`\`\`\n${body}\n\`\`\`\n\n_${status}${r.sandbox_mode ? ` · ${r.sandbox_mode} sandbox` : ""}_`
        );
      } catch (e) {
        push("error", String(e));
      } finally {
        setBusy(false);
      }
      return;
    }

    setInput("");
    setAttachments([]);
    const fallbackText = text || "Please look at the attached file(s).";
    push("user", text || "(attached files)", undefined, { attachments: outgoing });
    setBusy(true);
    if (mode === "chat") {
      try {
        const r = await api.post<ChatReply>("/chat", {
          message: fallbackText,
          workspace,
          model,
          attachments: outgoing.map(({ name, mime, data, size }) => ({
            name, mime, data, size,
          })),
        });
        push("assistant", r.reply, r.model, {
          fallbackFrom: r.fallback ? (r.requested || "requested model") : undefined,
          fallbackReason: r.fallback ? r.fallback_reason : undefined,
        });
        // Keep the model the user picked. Show the real one on the turn
        // instead of silently snapping the selector to a fallback model.
        if (r.fallback) {
          setNotice(
            `${r.requested || "Selected model"} was unavailable — answered with ` +
            `${r.model || "another model"}${r.fallback_reason ? ` (${r.fallback_reason})` : ""}`
          );
        }
      } catch (e) {
        push("error", String(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    // agent mode — build for real in a workspace, creating one if needed
    let ws = workspace;
    if (!ws) {
      try {
        ws = await ensureWorkspace();
      } catch (e) {
        push("error", String(e));
        setBusy(false);
        return;
      }
    }
    try {
      const res = await api.post<{ task_id: number; progress_session: string }>(
        "/computer/tasks/start",
        { prompt: text, workspace: ws, max_steps: 80, model: model || "auto" }
      );
      setRun({ lines: [], plan: [], running: true });
      const es = new EventSource(`/api/research/${res.progress_session}/events`);
      es.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        const p = msg.payload || {};
        if (msg.type === "note" && p.text) {
          const note = String(p.text).trim();
          if (note) push("assistant", note);
        } else if (msg.type === "tool" && p.tool) {
          const line = `${VERB[p.tool] || p.tool} ${target(p.args)}`.trim();
          setRun((r) => r && { ...r, lines: [...r.lines.slice(-300), { kind: "tool", text: line }] });
        } else if (msg.type === "command" && p.command) {
          const line = `$ ${p.command}${p.exit_code !== undefined && p.exit_code !== null ? `   exit=${p.exit_code}` : ""}`;
          setRun((r) => r && { ...r, lines: [...r.lines.slice(-300), { kind: "cmd", text: line }] });
        } else if (msg.type === "plan_update" && Array.isArray(p.steps)) {
          setRun((r) => r && { ...r, plan: p.steps });
        } else if (msg.type === "warning" && p.message) {
          setRun((r) => r && { ...r, lines: [...r.lines.slice(-300), { kind: "warn", text: p.message }] });
        } else if (msg.type === "error" && p.message) {
          setRun((r) => r && { ...r, lines: [...r.lines.slice(-300), { kind: "err", text: p.message }] });
        } else if (msg.type === "done") {
          es.close();
          setRun((r) => r && { ...r, running: false });
          const summary = p.summary ? String(p.summary) : "";
          push("assistant", summary || `Agent finished: ${p.status || "done"}`);
          setBusy(false);
        }
      };
      es.onerror = () => {
        es.close();
        setRun((r) => r && { ...r, running: false });
        setBusy(false);
      };
    } catch (e) {
      push("error", String(e));
      setBusy(false);
    }
  }

  async function newChat() {
    if (!confirm("Start a new chat? This clears the app conversation — your terminal and voice history stay saved.")) return;
    try { await api.del("/chat/history"); } catch { /* ignore */ }
    setMessages([]);
    setAttachments([]);
  }

  const grouped = useMemo(() => {
    const byProvider = new Map<string, ModelRef[]>();
    for (const m of models) {
      if (m.ref.includes(":batch")) continue;
      const list = byProvider.get(m.provider) || [];
      list.push(m);
      byProvider.set(m.provider, list);
    }
    return [...byProvider.entries()];
  }, [models]);

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column", position: "relative" }}
    >
      {/* header */}
      <div
        className="glass-bar flex items-center gap-3 border-b px-6 py-3"
        style={{ borderColor: "var(--border)", flexShrink: 0 }}
      >
        <div>
          <div className="text-sm font-semibold">{mode === "agent" ? "Agent" : "Chat"}</div>
          <div className="text-xs" style={{ color: "var(--faint)" }}>
            {mode === "agent"
              ? "chat with an agent that builds, runs commands and verifies for real"
              : "one memory shared with the terminal shell"}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {models.length === 0 ? (
            <button
              className="btn btn-primary text-xs"
              onClick={() => navigate("/models")}
              title="Add a provider key and import its models"
            >
              Connect a model →
            </button>
          ) : (
            <select
              className="input !w-auto max-w-[260px]"
              value={model}
              onChange={(e) => switchModel(e.target.value)}
              title={model}
            >
              {!model && <option value="">select model…</option>}
              {grouped.map(([provider, list]) => (
                <optgroup key={provider} label={provider}>
                  {list.map((m) => (
                    <option key={m.ref} value={m.ref}>{m.model}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}
          {models.length > 0 && (
            <button
              className="btn btn-ghost"
              onClick={checkModel}
              disabled={!model || checking}
              title="Send a real test prompt directly to this model (no fallback)"
            >
              {checking ? "Testing…" : "Test"}
            </button>
          )}
          <button className="btn btn-ghost" onClick={newChat} title="Clear app conversation">New chat</button>
        </div>
      </div>

      {/* messages */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-6 py-5"
        style={{ flex: 1, minHeight: 0, overflowY: "auto", overscrollBehavior: "contain", paddingBottom: 190 }}
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-5">
          {messages.length === 0 && !run && (
            <Empty onPick={() => setPicker(true)} onSuggest={(t) => setInput(t)} workspace={workspace} />
          )}
          {messages.map((m) => (
            <div key={m.id} className="msg-in">
              <Message msg={m} />
            </div>
          ))}
          {run && <AgentRun run={run} />}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* composer — floating liquid glass */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          padding: "10px 24px 18px",
          zIndex: 20,
          background: "transparent",
          pointerEvents: "none",
        }}
      >
        <div className="mx-auto max-w-3xl" style={{ pointerEvents: "auto" }}>
          {notice && <div className="mb-2 text-xs" style={{ color: "var(--warn)" }}>{notice}</div>}
          <div
            className="composer-float p-3"
            style={{
              backdropFilter: "blur(40px) saturate(140%)",
              WebkitBackdropFilter: "blur(40px) saturate(140%)",
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer?.files?.length) void addFiles(e.dataTransfer.files);
            }}
          >
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {attachments.map((a, i) => (
                  <div
                    key={`${a.name}-${i}`}
                    className="flex items-center gap-2 rounded-md border px-2 py-1 text-xs"
                    style={{ borderColor: "var(--border-strong)", background: "var(--panel-2)" }}
                  >
                    {a.preview ? (
                      <img src={a.preview} alt="" className="h-8 w-8 rounded object-cover" />
                    ) : (
                      <span aria-hidden style={{ color: "var(--muted)" }}>▤</span>
                    )}
                    <span className="max-w-[170px] truncate" style={{ color: "var(--text)" }}>
                      {a.name}
                    </span>
                    <button
                      onClick={() => removeAttachment(i)}
                      className="rounded px-1 text-sm"
                      style={{ color: "var(--faint)" }}
                      title="Remove attachment"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
            {termOpen && mode === "chat" && (
              <div
                className="mb-2 rounded-md border p-2"
                style={{ borderColor: "var(--border-strong)", background: "var(--panel-2)" }}
              >
                <div className="flex items-center gap-2">
                  <span className="mono text-xs" style={{ color: "var(--accent)" }}>$</span>
                  <input
                    value={termCmd}
                    onChange={(e) => setTermCmd(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void runTerminal();
                      }
                    }}
                    placeholder={workspace
                      ? "Run a shell command in the selected folder…"
                      : "Choose a folder first, then run a command…"}
                    className="input flex-1 text-xs"
                  />
                  <button
                    className="btn btn-primary text-xs"
                    onClick={() => void runTerminal()}
                    disabled={busy || !termCmd.trim()}
                  >
                    Run
                  </button>
                  <button
                    className="btn btn-ghost text-xs"
                    onClick={() => setTermOpen(false)}
                    title="Close terminal"
                  >
                    ✕
                  </button>
                </div>
                {termOut && (
                  <pre
                    className="mono mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded p-2 text-[11px]"
                    style={{ background: "var(--bg)", color: "var(--text)" }}
                  >
                    {termOut}
                  </pre>
                )}
              </div>
            )}
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData?.items || [])
                  .filter((it) => it.kind === "file")
                  .map((it) => it.getAsFile())
                  .filter((f): f is File => !!f);
                if (files.length) {
                  e.preventDefault();
                  void addFiles(files);
                }
              }}
              rows={2}
              placeholder={mode === "agent" ? "Describe what to build…" : "Type a message…"}
              className="w-full resize-none bg-transparent text-sm outline-none"
              style={{ color: "var(--text)" }}
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                multiple
                className="hidden"
                accept="image/*,.pdf,.txt,.md,.markdown,.json,.csv,.tsv,.log,.py,.js,.jsx,.ts,.tsx,.css,.html,.htm,.xml,.yaml,.yml,.toml,.ini,.sql,.sh,.bash,.rs,.go,.java,.c,.h,.cpp,.hpp,.rb,.php,.swift,.kt"
                onChange={(e) => {
                  if (e.target.files) void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                className={`btn text-xs ${termOpen ? "btn-primary" : "btn-ghost"}`}
                onClick={() => setTermOpen((v) => !v)}
                disabled={mode === "agent"}
                title="Run terminal commands in the selected folder"
              >
                Terminal
              </button>
              <button
                className="btn btn-ghost text-xs"
                onClick={() => fileRef.current?.click()}
                disabled={mode === "agent"}
                title="Attach images, PDFs or text/code files"
              >
                Attach
              </button>
              <button
                className="btn btn-ghost text-xs"
                onClick={() => void captureScreen()}
                disabled={mode === "agent"}
                title="Capture a screenshot and send it to the model"
              >
                Screenshot
              </button>
              <button
                className="flex max-w-[48%] items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                style={{ borderColor: "var(--border-strong)", color: workspace ? "var(--text)" : "var(--muted)" }}
                onClick={() => setPicker(true)}
                title="Choose the folder she builds in"
              >
                <span aria-hidden>▭</span>
                <span className="truncate mono">{workspace ? shortPath(workspace) : "Choose folder"}</span>
              </button>
              <div className="flex overflow-hidden rounded-md border" style={{ borderColor: "var(--border-strong)" }}>
                {(["chat", "agent"] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => setMode(m)}
                    className="px-2.5 py-1.5 text-xs capitalize"
                    style={{
                      background: mode === m ? "var(--panel-3)" : "transparent",
                      color: mode === m ? "var(--text)" : "var(--muted)",
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {mode === "agent" && (
                <span className="text-xs" style={{ color: "var(--faint)" }}>
                  builds for real, tests and verifies inside the folder
                </span>
              )}
              <button
                className="btn btn-primary ml-auto"
                onClick={send}
                disabled={busy || (!input.trim() && attachments.length === 0)}
              >
                {busy ? "Working…" : mode === "agent" ? "Build" : "Send"}
              </button>
            </div>
          </div>
        </div>
      </div>

      {picker && (
        <FolderPicker
          initial={workspace}
          onClose={() => setPicker(false)}
          onPick={(p) => {
            setWorkspace(p);
            setWsState(p);
            setPicker(false);
            setNotice("");
          }}
        />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- pieces */

function Message({ msg }: { msg: Msg }) {
  if (msg.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="msg-user max-w-[85%] rounded-2xl px-4 py-2.5 text-sm">
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {msg.attachments.map((a, i) =>
                a.preview ? (
                  <img key={i} src={a.preview} alt={a.name}
                    className="max-h-40 max-w-[220px] rounded-md object-cover"
                    style={{ border: "1px solid var(--border-strong)" }} />
                ) : (
                  <span key={i} className="rounded-md border px-2 py-1 text-[11px]"
                    style={{ borderColor: "var(--border-strong)", color: "var(--muted)" }}>
                    ▤ {a.name}
                  </span>
                )
              )}
            </div>
          )}
          {msg.text && <div className="whitespace-pre-wrap">{msg.text}</div>}
        </div>
      </div>
    );
  }
  if (msg.role === "error") {
    return (
      <div className="msg-error rounded-lg px-4 py-2.5 text-sm"
        style={{ color: "var(--err)" }}>
        {msg.text}
      </div>
    );
  }
  return (
    <div className="msg-agent">
      <RichText text={msg.text} />
      {msg.model && (
        <div className="mt-1.5 text-[11px]" style={{ color: "var(--faint)" }}>
          via {msg.model}
          {msg.fallbackFrom && (
            <span style={{ color: "var(--warn)" }}>
              {" "}— fallback from {msg.fallbackFrom}
              {msg.fallbackReason ? `: ${msg.fallbackReason}` : ""}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function RichText({ text }: { text: string }) {
  const parts = text.split(/```/);
  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="mono my-2 overflow-x-auto rounded-md border p-3 text-xs"
            style={{ borderColor: "var(--border)", background: "var(--panel-2)" }}>
            {part.replace(/^[a-zA-Z0-9_-]*\n/, "")}
          </pre>
        ) : (
          <span key={i}>{inline(part)}</span>
        )
      )}
    </div>
  );
}

function inline(text: string) {
  const bits = text.split("`");
  return bits.map((b, i) =>
    i % 2 === 1 ? (
      <code key={i} className="mono rounded px-1 py-0.5 text-[12.5px]"
        style={{ background: "var(--panel-3)" }}>{b}</code>
    ) : (
      <span key={i}>{b}</span>
    )
  );
}

function AgentRun({ run }: { run: Run }) {
  const [open, setOpen] = useState(run.running);
  const done = run.plan.filter((s) => s.status === "completed").length;
  return (
    <div className="glass msg-in px-4 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--muted)" }}>
        <span
          className="inline-block h-2 w-2 rounded-full"
          style={{ background: run.running ? "var(--accent)" : "var(--ok)" }}
        />
        <span style={{ color: "var(--text)" }}>{run.running ? "Building…" : "Finished"}</span>
        {run.plan.length > 0 && <span>· {done}/{run.plan.length} steps</span>}
        {(run.plan.length > 0 || run.lines.length > 0) && (
          <button
            className="ml-auto text-[11px]"
            style={{ color: "var(--faint)" }}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "hide details" : "show details"}
          </button>
        )}
      </div>

      {open && run.plan.length > 0 && (
        <div className="mt-2 space-y-0.5">
          {run.plan.map((s, i) => (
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
                {s.status === "completed" ? "☑" : s.status === "in_progress" ? "◐" : "☐"}
              </span>
              <span style={{ color: s.status === "completed" ? "var(--faint)" : "var(--text)" }}>
                {s.step}
              </span>
            </div>
          ))}
        </div>
      )}

      {open && run.lines.length > 0 && (
        <div
          className="mono mt-2 max-h-64 overflow-y-auto rounded p-2 text-[11px] leading-5"
          style={{ background: "var(--bg)" }}
        >
          {run.lines.map((l, i) => (
            <div
              key={i}
              style={{
                color:
                  l.kind === "err"
                    ? "var(--err)"
                    : l.kind === "warn"
                    ? "var(--warn)"
                    : "var(--muted)",
              }}
            >
              {l.kind === "tool" ? "· " : l.kind === "warn" ? "⚠ " : l.kind === "err" ? "✗ " : ""}
              {l.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Empty({
  onPick,
  onSuggest,
  workspace,
}: {
  onPick: () => void;
  onSuggest: (text: string) => void;
  workspace: string;
}) {
  const ideas = [
    {
      label: "Build a landing page",
      text: "Build a clean, responsive landing page for my product.",
    },
    {
      label: "Research a topic",
      text: "Research the latest advances in local LLMs and summarize the key findings.",
    },
    {
      label: "Explain this repo",
      text: "Explain the structure of the current workspace and how the main pieces fit together.",
    },
  ];
  return (
    <div className="page-enter mt-16 text-center">
      <div className="text-lg font-semibold">What are we building?</div>
      <div className="mx-auto mt-1 max-w-md text-sm" style={{ color: "var(--muted)" }}>
        Ask anything, or switch to <b>Agent</b> and describe a project — she plans,
        writes the files, runs the tests and fixes failures.
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        {ideas.map((idea) => (
          <button
            key={idea.label}
            className="panel card-lift px-3 py-2 text-xs"
            onClick={() => onSuggest(idea.text)}
            title={idea.text}
            style={{ color: "var(--text)" }}
          >
            {idea.label}
          </button>
        ))}
      </div>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2 text-xs" style={{ color: "var(--faint)" }}>
        <span>Building in</span>
        <button className="btn" onClick={onPick}>
          {workspace ? shortPath(workspace) : "Choose folder"}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ folder picker */

function FolderPicker({
  initial,
  onClose,
  onPick,
}: {
  initial: string;
  onClose: () => void;
  onPick: (path: string) => void;
}) {
  const [data, setData] = useState<BrowseData | null>(null);
  const [path, setPath] = useState(initial || "");
  const [err, setErr] = useState("");
  const [newName, setNewName] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => { void load(path); }, [path]);

  async function load(p: string) {
    setErr("");
    try {
      const d = await api.get<BrowseData>(`/computer/browse?path=${encodeURIComponent(p || "")}`);
      setData(d);
      if (!p) setPath(d.path);
    } catch (e) {
      setErr(String(e));
    }
  }

  async function choose() {
    if (!data) return;
    setSaving(true);
    try {
      await api.post("/computer/folders", { path: data.path });
      onPick(data.path);
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function nativeChoose() {
    if (!desktop) return;
    const picked = await desktop.chooseFolder(data?.path || initial || "");
    if (!picked) return;
    setSaving(true);
    try {
      await api.post("/computer/folders", { path: picked });
      onPick(picked);
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function mkdir() {
    const name = newName.trim();
    if (!name || !data) return;
    try {
      const r = await api.post<{ path: string }>("/computer/browse/mkdir", {
        path: `${data.path}/${name}`,
      });
      setNewName("");
      setPath(r.path);
      setData(null);
    } catch (e) {
      setErr(String(e));
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.55)", backdropFilter: "blur(6px)" }} onClick={onClose}>
      <div className="glass modal-in flex max-h-[80vh] w-full max-w-xl flex-col p-0"
        onClick={(e) => e.stopPropagation()}>
        <div className="border-b px-4 py-3" style={{ borderColor: "var(--border)" }}>
          <div className="text-sm font-semibold">Choose a folder</div>
          <div className="mono mt-1 truncate text-xs" style={{ color: "var(--muted)" }}>
            {data?.path || path || "…"}
          </div>
        </div>

        <div className="flex flex-wrap gap-1 border-b px-4 py-2" style={{ borderColor: "var(--border)" }}>
          {(data?.roots || []).map((r) => (
            <button key={r.path} className="btn btn-ghost !px-2 !py-1 !text-xs"
              onClick={() => setPath(r.path)}>{r.name}</button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {data?.parent && (
            <button className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm hover:bg-[var(--panel-2)]"
              onClick={() => setPath(data.parent)}>
              <span style={{ color: "var(--muted)" }}>↰</span> ..
            </button>
          )}
          {(data?.dirs || []).map((d) => {
            const isAuth = data?.authorized.includes(d.path);
            return (
              <button key={d.path}
                className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm hover:bg-[var(--panel-2)]"
                onClick={() => setPath(d.path)}>
                <span style={{ color: "var(--faint)" }}>▸</span>
                <span className="truncate">{d.name}</span>
                {isAuth && <span className="ml-auto text-[10px]" style={{ color: "var(--ok)" }}>authorized</span>}
              </button>
            );
          })}
          {data && data.dirs.length === 0 && (
            <div className="px-3 py-4 text-xs" style={{ color: "var(--faint)" }}>no subfolders</div>
          )}
        </div>

        <div className="border-t px-4 py-3" style={{ borderColor: "var(--border)" }}>
          {err && <div className="mb-2 text-xs" style={{ color: "var(--err)" }}>{err}</div>}
          <div className="mb-3 flex gap-2">
            <input className="input" placeholder="new folder name"
              value={newName} onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void mkdir(); }} />
            <button className="btn" onClick={mkdir} disabled={!newName.trim()}>Create</button>
          </div>
          <div className="flex items-center justify-end gap-2">
            {desktop && (
              <button className="btn btn-ghost mr-auto" onClick={nativeChoose} disabled={saving}>
                System picker…
              </button>
            )}
            <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" onClick={choose} disabled={!data || saving}>
              {saving ? "Saving…" : "Use this folder"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
