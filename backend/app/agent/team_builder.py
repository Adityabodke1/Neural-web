"""Multi-model project team.

A project is built by several models working together, each with its own
role — exactly like a small software team:

    Project Manager  → plans the build, then reviews and ships the result
    Coding           → writes the code, installs dependencies, verifies it
    Marketing        → writes launch copy, README material and landing content
    Hosting/DevOps   → adds deployment config and verifies the production build

Marketing and Hosting run concurrently after Coding; the two Project Manager
steps (plan and review) are separate graph nodes.

The user picks which configured model plays each role. Selection is stored in
``app_settings`` so it survives restarts. Every stage runs for real inside the
authorized workspace (permission-checked, sandboxed, audited); the lead model
only produces the plan/review, and the coding model uses the normal coding
agent, so nothing is simulated.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from pathlib import Path
from typing import Optional

from ..ai.provider import ai_provider
from ..computer import filesystem, outputs, permissions, workspace
from ..computer.coding_agent import CodingAgent
from ..computer.permissions import PermissionDenied
from ..computer.terminal import terminal_engine
from ..database import repository as repo
from ..database.database import db
from ..providers import manager as pm
from .task_manager import registry as task_registry

log = logging.getLogger("neuralweb.team")

SETTINGS_KEY = "project_team.models"

ROLES: list[dict] = [
    {"id": "lead", "label": "Project Manager",
     "description": "Plans the build, assigns work and reviews the result"},
    {"id": "coding", "label": "Coding",
     "description": "Writes the code, installs dependencies and verifies it"},
    {"id": "marketing", "label": "Marketing",
     "description": "Creates launch copy, README material and landing content"},
    {"id": "hosting", "label": "Hosting / DevOps",
     "description": "Adds deployment config and verifies the production build"},
]
ROLE_BY_ID = {r["id"]: r for r in ROLES}
ROLE_IDS = set(ROLE_BY_ID)

MAX_SUPPORT_BYTES = 400_000
MAX_SUPPORT_FILES = 24
# One model call must never hang the whole team run.
STAGE_TIMEOUT = 200.0

# Supporting roles may only create/modify launch + deployment assets. They
# must never overwrite the coding model's source files.
_SUPPORT_PATH = re.compile(
    r"^(README\.md|MARKETING\.md|DEPLOYMENT\.md|TEAM_REPORT\.md|"
    r"(landing|marketing|launch|deploy|docs)/|\.github/workflows/|"
    r"Dockerfile|\.dockerignore|docker-compose\.ya?ml|netlify\.toml|"
    r"vercel\.json|render\.yaml|fly\.toml|Procfile|static\.json|"
    r"nixpacks\.toml)")

# No shell chaining/substitution: hosting may run ONE plain build command.
_SHELL_META = re.compile(r"[;&|><`$\n]")
_SAFE_BUILD = re.compile(
    r"^(npm (run )?(build|test)|npm ci|npm install|"
    r"yarn( install)?( (build|test))?|pnpm( install)?( (build|test))?|"
    r"npx (vite build|next build)|"
    r"python3? -m (build|pytest|py_compile)( [\w./=-]+)*|"
    r"pytest( [\w./=-]+)*|"
    r"cargo (build|test)|go (build|test)( [\w./=-]+)*|"
    r"make( [\w.-]+)?|mvn (package|test)( [\w./=-]+)*|"
    r"gradle (build|test)( [\w./=-]+)*|"
    r"pip3? install (\.|-r requirements\.txt))$")


# --------------------------------------------------------------- team config

def get_team_config() -> dict:
    """Return {role: model_ref} — unknown roles/valuess are ignored."""
    raw = repo.get_setting(SETTINGS_KEY, "{}")
    try:
        saved = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        saved = {}
    if not isinstance(saved, dict):
        saved = {}
    out: dict[str, str] = {}
    for role in ROLE_IDS:
        value = saved.get(role, "")
        if not isinstance(value, str):
            value = ""
        if value and value != "auto":
            try:
                if not pm.get_model(value):
                    value = ""      # model was removed → fall back to auto
            except Exception:
                value = ""
        out[role] = value
    return out


def save_team_config(models: dict) -> dict:
    """Validate and persist role → model assignments.

    Empty string means "auto" (the global default model). Unknown roles and
    unknown/disabled models are rejected instead of being silently dropped.
    """
    if not isinstance(models, dict):
        raise ValueError("models must be an object of role → model ref")
    cleaned: dict[str, str] = {}
    for role, ref in models.items():
        if role not in ROLE_IDS:
            raise ValueError(f"unknown team role: {role}")
        ref = (ref or "").strip() if isinstance(ref, str) else ""
        if ref and ref != "auto":
            model = pm.get_model(ref)
            if not model or not model.get("enabled"):
                raise ValueError(f"model {ref} is not configured/enabled")
            ref = model["id"]
        else:
            ref = ""
        cleaned[role] = ref
    current = get_team_config()
    current.update(cleaned)
    repo.set_setting(SETTINGS_KEY, json.dumps(current))
    return current


def _default_model_ref() -> str:
    try:
        m = pm.resolve_model("auto")
        return m["id"] if m else ""
    except Exception:
        return ""


def team_models_payload() -> dict:
    models = []
    try:
        for m in pm.list_models():
            if not m.get("enabled", True):
                continue
            models.append({
                "ref": m.get("id") or f"{m['provider_id']}/{m['model_id']}",
                "provider": m.get("provider_id", ""),
                "model": m.get("model_id", ""),
                "label": m.get("label") or m.get("model_id", ""),
                "default": bool(m.get("is_default")),
            })
    except Exception:
        models = []
    return {"roles": ROLES, "models": models,
            "selected": get_team_config(),
            "default_model": _default_model_ref()}


# --------------------------------------------------------------- model prompts

_PLAN_SCHEMA = {
    "type": "object",
    "properties": {
        "project_name": {"type": "string"},
        "summary": {"type": "string"},
        # Models frequently return the stack as a comma-separated string or a
        # keyed object; accept all of them and normalise afterwards instead of
        # discarding an otherwise-good plan.
        "stack": {"type": ["array", "string", "object"]},
        "milestones": {"type": ["array", "object", "string"]},
        "coding_brief": {"type": "string"},
        "marketing_brief": {"type": "string"},
        "hosting_brief": {"type": "string"},
    },
    "required": ["summary", "coding_brief"],
}

_FILES_SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "files": {"type": "array", "items": {
            "type": "object",
            "properties": {"path": {"type": "string"},
                           "content": {"type": "string"}},
            "required": ["path", "content"]}},
    },
    "required": ["files"],
}

_HOSTING_SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "build_command": {"type": "string"},
        "files": {"type": "array", "items": {
            "type": "object",
            "properties": {"path": {"type": "string"},
                           "content": {"type": "string"}},
            "required": ["path", "content"]}},
    },
    "required": ["files"],
}

_REVIEW_SCHEMA = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string", "enum": ["shipped", "needs_work", "blocked"]},
        "report": {"type": "string"},
    },
    "required": ["report"],
}

_LEAD_SYSTEM = """You are the LEAD PROJECT MANAGER of a multi-model software team.
You plan the project; separate coding, marketing and hosting models execute it.

Return ONLY the JSON object requested. The plan must be concrete and realistic:
- project_name: short name
- summary: 2-4 sentences describing what will be built and for whom
- stack: the technologies the coding model should use (prefer the smallest stack
  that fully delivers the request; avoid tools the workspace cannot run)
- milestones: 3-8 short steps (title + detail)
- coding_brief: precise instructions for the coding model (features, files,
  behaviour, acceptance checks it must verify). Name the pages/sections, the
  visual direction (palette, typography, layout) and the exact build command.
- marketing_brief: what the marketing model should write (positioning,
  tagline, README pitch, launch/social copy, landing-page sections)
- hosting_brief: what the hosting model should produce (deployment target,
  config files, build command)

The result must be immediately previewable: for a website, require a static
index.html at the workspace root or a dist/ build. For other software, require
a real entry point and a passing build/test command.

Never invent exact prices, product names, testimonials or literal copy the user
did not provide — describe what must exist instead. Prefer a small, fully
working implementation over a large unfinished one."""

_MARKETING_SYSTEM = """You are the MARKETING model of a multi-model software team.
The coding model has finished building a real project. Read the brief and the
file tree, then return ONLY the JSON object requested.

Create launch assets that are accurate for THIS project (never invent features
that were not built). Allowed paths:
  MARKETING.md, README.md, landing/…, marketing/…, launch/…, docs/…
Write complete file contents (no placeholders). Keep files focused and useful:
usually MARKETING.md plus one landing page or launch copy file is enough."""

_HOSTING_SYSTEM = """You are the HOSTING/DEVOPS model of a multi-model software team.
The coding model built the project; marketing wrote launch material. Inspect the
file tree and return ONLY the JSON object requested.

Add honest, ready-to-use deployment configuration for the detected stack.
Allowed paths:
  DEPLOYMENT.md, Dockerfile, .dockerignore, docker-compose.yml,
  .github/workflows/…, deploy/…, netlify.toml, vercel.json, render.yaml,
  fly.toml, Procfile, static.json, nixpacks.toml
Optionally set build_command to ONE safe local build command (npm run build,
pytest, cargo build, ...). Never include sudo, network installs via curl, or
shell chaining. If the project cannot be deployed without credentials, say so
plainly in DEPLOYMENT.md instead of pretending."""

_REVIEW_SYSTEM = """You are the LEAD PROJECT MANAGER reviewing a finished team build.
You receive the plan, the coding result, marketing/hosting artifact lists, the
final file tree and the preview build status. Return ONLY the JSON object:
- verdict: "shipped" when the requested deliverable exists and was verified,
  "needs_work" for partial but usable work, "blocked" if it failed.
  Judge against the user's PROJECT REQUEST first: wording differences from the
  plan are not defects unless the user explicitly specified that text. Optional
  polish is a next step, never a blocker. Do not demand audits, extra features
  or tooling the user did not ask for.
- report: markdown with What was built, Verification, Launch assets,
  Deployment, and remaining risks/next steps.
Be factual — never claim tests passed unless the coding result says they did.
If preview.entry is set, the result is confirmed renderable in the preview;
if preview.build_ok is false, say plainly that the build failed."""

_TASK_SYSTEM = """You are one node in a visual project-build graph. Complete the
node's task using the upstream context. Be factual and concise. Never claim you
changed files or ran commands unless the task actually used tools."""

# Council (llm-council style): members answer independently, then the chairman
# merges. Proposals are anonymized so the chairman can't play favourites.
_COUNCIL_PROPOSAL_SYSTEM = """You are one member of a multi-model PLANNING COUNCIL.
Give your independent proposal for this project. Be concrete and brief (under
180 words): recommended stack, file layout, key features, build/verify command,
and the single biggest risk. Prefer the simplest stack that fully delivers the
request. Do not use tables. Never invent exact prices, names or copy the user
did not provide."""

_COUNCIL_REVIEW_SYSTEM = """You are one member of a multi-model BUILD-REVIEW COUNCIL.
Judge the finished build against the user's original request. Return ONLY the
JSON object requested. Be strict but fair: "shipped" means the requested
deliverable exists and was verified. List only real, concrete issues you can
infer from the provided results — never speculate about code you cannot see."""

_COUNCIL_REVIEW_SCHEMA = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string",
                    "enum": ["shipped", "needs_work", "blocked"]},
        "blockers": {"type": "array", "items": {"type": "string"}},
        "missing": {"type": "array", "items": {"type": "string"}},
        "risks": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["verdict"],
}

_BUILD_QUALITY = """
QUALITY BAR (a human will judge the result):
- Deliver a finished, polished implementation — no TODOs, placeholders or lorem ipsum.
- Websites: responsive layout, coherent palette and typography, real copy written
  for THIS request, and at least one working entry page.
- Leave a previewable result: a static index.html at the workspace root, or a
  dist/ build produced by the project's own build command.
- Prove it: run the build/tests and fix failures before finishing.
"""


# --------------------------------------------------------------- helpers

def _normalize_rel(path: str) -> Optional[str]:
    """Safe workspace-relative path or None (traversal/absolute rejected)."""
    if not isinstance(path, str):
        return None
    p = path.replace("\\", "/").strip().strip("\x00")
    while p.startswith("./"):
        p = p[2:]
    if not p or p.startswith("/") or p.startswith("~") or ":" in p.split("/")[0]:
        return None
    parts = [x for x in p.split("/") if x not in ("", ".")]
    if not parts or any(x == ".." for x in parts):
        return None
    return "/".join(parts)


def _sanitize_files(raw) -> list[dict]:
    out: list[dict] = []
    if not isinstance(raw, list):
        return out
    seen: set[str] = set()
    for item in raw[:MAX_SUPPORT_FILES]:
        if not isinstance(item, dict):
            continue
        rel = _normalize_rel(str(item.get("path", "")))
        content = item.get("content")
        if not rel or rel in seen or not isinstance(content, str):
            continue
        if len(content.encode("utf-8", "ignore")) > MAX_SUPPORT_BYTES:
            continue
        if not _SUPPORT_PATH.match(rel):
            continue        # never overwrite source code from a support role
        seen.add(rel)
        out.append({"path": rel, "content": content})
    return out


def _is_safe_build(command: str) -> bool:
    cmd = (command or "").strip()
    if not cmd or _SHELL_META.search(cmd):
        return False
    return bool(_SAFE_BUILD.match(cmd))


def _tree_lines(tree: dict, limit: int = 120) -> str:
    lines: list[str] = []

    def walk(nodes, prefix=""):
        for n in nodes or []:
            if len(lines) >= limit:
                return
            name = n.get("name", "")
            if n.get("type") == "dir":
                lines.append(f"{prefix}{name}/")
                walk(n.get("children"), prefix + "  ")
            else:
                lines.append(f"{prefix}{name}")

    walk(tree.get("tree"))
    return "\n".join(lines) or "(empty)"


def _normalize_plan(plan: dict) -> dict:
    """Coerce the many shapes models return for ``stack`` and ``milestones``.

    Real models sometimes send ``stack`` as a comma string and ``milestones``
    as keyed objects or lists of lists. Accept those instead of throwing away
    a usable plan because of a cosmetic type mismatch.
    """
    stack = plan.get("stack")
    if isinstance(stack, dict):
        stack = list(stack.values())
    elif isinstance(stack, str):
        stack = re.split(r"[,;/\n]+", stack)
    if not isinstance(stack, (list, tuple)):
        stack = []
    plan["stack"] = [str(x).strip()[:60] for x in stack if str(x).strip()][:12]

    raw = plan.get("milestones")
    if isinstance(raw, dict):
        raw = list(raw.values())
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, (list, tuple)):
        raw = []
    milestones: list[dict] = []
    for m in raw:
        if isinstance(m, dict):
            title = (m.get("title") or m.get("name") or m.get("step")
                     or m.get("milestone") or "")
            detail = (m.get("detail") or m.get("description")
                      or m.get("summary") or "")
        elif isinstance(m, (list, tuple)):
            title = m[0] if m else ""
            detail = m[1] if len(m) > 1 else ""
        else:
            title, detail = m, ""
        title = str(title or "").strip()
        if title:
            milestones.append({"title": title[:120],
                               "detail": str(detail or "")[:400]})
    plan["milestones"] = milestones[:20]
    return plan


GRAPH_KINDS = {"plan", "coding", "marketing", "hosting", "review", "task"}
GRAPH_MAX_NODES = 24
GRAPH_MAX_EDGES = 64
_GRAPH_ID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


def _normalize_graph(raw: dict) -> tuple[list[dict], list[dict]]:
    """Validate a user-drawn node graph and drop malformed entries.

    Nodes carry their own prompt and optional model, so the same backend can
    run the default pipeline or any graph the user builds in the canvas.
    """
    if not isinstance(raw, dict):
        raise ValueError("graph must be an object")
    raw_nodes = raw.get("nodes")
    raw_edges = raw.get("edges") or []
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise ValueError("graph needs at least one node")
    nodes: list[dict] = []
    seen: set[str] = set()
    for item in raw_nodes[:GRAPH_MAX_NODES]:
        if not isinstance(item, dict):
            continue
        nid = str(item.get("id") or "").strip()
        if not _GRAPH_ID.match(nid) or nid in seen:
            continue
        kind = str(item.get("kind") or "task").strip().lower()
        if kind not in GRAPH_KINDS:
            kind = "task"
        seen.add(nid)
        nodes.append({
            "id": nid,
            "kind": kind,
            "title": str(item.get("title") or kind.title())[:80],
            "prompt": str(item.get("prompt") or "")[:4000],
            "model": str(item.get("model") or "")[:200],
        })
    if not nodes:
        raise ValueError("graph has no valid nodes")
    edges: list[dict] = []
    pairs: set[tuple[str, str]] = set()
    if isinstance(raw_edges, list):
        for item in raw_edges[:GRAPH_MAX_EDGES]:
            if not isinstance(item, dict):
                continue
            a = str(item.get("from") or "")
            b = str(item.get("to") or "")
            if a in seen and b in seen and a != b and (a, b) not in pairs:
                pairs.add((a, b))
                edges.append({"from": a, "to": b})
    return nodes, edges


class TeamBuilder:
    """Runs a project through a model graph (default: lead → coding → support → review)."""

    def __init__(self, task_id: int, prompt: str, workspace_path: str, tm,
                 models: Optional[dict] = None, max_steps: int = 60,
                 graph: Optional[dict] = None, council: bool = True) -> None:
        self.task_id = task_id
        self.prompt = prompt
        self.workspace = workspace_path
        self.tm = tm
        chosen = models if models is not None else get_team_config()
        self.models = {r: (chosen or {}).get(r, "") for r in ROLE_IDS}
        self.max_steps = max_steps
        self.graph = graph
        self.council = bool(council)
        self.node_outputs: dict[str, dict] = {}
        self.plan: dict = {}
        self.stages: list[dict] = []
        self.artifacts: list[str] = []
        self.files_touched = 0
        self.commands_run = 0
        self.coding_result: dict = {}
        self.deadline = time.monotonic() + 75 * 60
        self.ship: dict = {}
        self._stage_started: dict[str, float] = {}
        self._tree_cache: Optional[str] = None
        self._tree_at = 0.0

    # ------------- helpers -------------
    def _spec(self, role: str) -> str:
        return self.models.get(role) or "auto"

    def _model_ref(self, role: str) -> str:
        spec = self._spec(role)
        if spec == "auto":
            return _default_model_ref() or "auto"
        return spec

    def _stage(self, role: str, status: str, detail: str = "",
               node: Optional[str] = None) -> None:
        """Emit one stage update.

        ``role`` selects the model; ``node`` is the visual node in the blueprint
        (plan/coding/marketing/hosting/review) so the two lead steps — planning
        and review — never collapse into one node.
        """
        node = node or role
        now = time.monotonic()
        if status == "running":
            self._stage_started[node] = now
        payload = {"stage": role, "node": node, "label": ROLE_BY_ID[role]["label"],
                   "model": self._model_ref(role), "status": status,
                   "detail": detail[:600]}
        if status in ("done", "failed", "skipped") and node in self._stage_started:
            payload["elapsed_ms"] = int((now - self._stage_started[node]) * 1000)
        if status in ("done", "failed", "skipped"):
            self.stages.append(payload)
        self.tm.event("team_stage", payload)

    def _stop(self) -> bool:
        return bool(self.tm.stop_requested or time.monotonic() > self.deadline)

    def _emit_note(self, text: str, node: str = "") -> None:
        text = (text or "").strip()
        if text:
            self.tm.event("note", {"text": text[:800], "node": node})

    def _write_support(self, role: str, files: list[dict]) -> list[str]:
        node = "review" if role == "lead" else role
        written: list[str] = []
        skipped: list[str] = []
        for f in files:
            rel = f["path"]
            target = Path(self.workspace) / rel
            try:
                filesystem.write_file(str(target), f["content"],
                                      session_id=f"team-{self.task_id}")
                written.append(rel)
                self.files_touched += 1
            except (PermissionDenied, OSError, ValueError) as e:
                skipped.append(f"{rel}: {str(e)[:120]}")
        if written:
            self.artifacts.extend(f"{role}: {p}" for p in written)
            self.tm.event("team_files", {"stage": role, "node": node,
                                         "files": written, "skipped": skipped})
        if skipped:
            self.tm.event("warning", {"node": node, "message":
                f"{role} skipped {len(skipped)} file(s): " + "; ".join(skipped[:4])})
        return written

    def _tree(self) -> str:
        now = time.monotonic()
        if self._tree_cache is not None and now - self._tree_at < 2.0:
            return self._tree_cache
        try:
            self._tree_cache = _tree_lines(workspace.file_tree(self.workspace, depth=3))
        except Exception:
            self._tree_cache = "(unavailable)"
        self._tree_at = now
        return self._tree_cache

    # ------------- shipping -------------
    def _build_command(self) -> str:
        root = Path(self.workspace)
        if (root / "pnpm-lock.yaml").is_file():
            return "pnpm run build"
        if (root / "yarn.lock").is_file():
            return "yarn build"
        if (root / "bun.lockb").is_file():
            return "bun run build"
        return "npm run build"

    def _index_needs_bundle(self) -> bool:
        """A root index.html that loads TSX/JSX sources is not previewable yet."""
        try:
            html = (Path(self.workspace) / "index.html").read_text(
                encoding="utf-8", errors="replace")[:30000]
        except OSError:
            return False
        if re.search(r"""src=["'][^"']*\.(?:tsx|jsx|ts)["']""", html):
            return True
        return bool(re.search(r"""src=["']/src/""", html))

    async def _ship_check(self, node_id: str = "coding") -> dict:
        """Ensure the workspace has a result the preview pane can actually render.

        A plain static site is already previewable. When a bundler project is
        detected (root index.html loading TSX/JSX, or no entry at all) we run
        the project's own build — only when dependencies are installed — so the
        preview shows dist/index.html instead of an unbundled template.
        Failures are reported, never hidden.
        """
        root = Path(self.workspace)
        manifest = outputs.output_manifest(self.workspace)
        entry = manifest.get("primary_entry")
        built: Optional[bool] = None
        reason = ""
        pkg = root / "package.json"
        if pkg.is_file() and not self._stop():
            try:
                scripts = json.loads(pkg.read_text(
                    encoding="utf-8", errors="replace")).get("scripts") or {}
            except (OSError, ValueError):
                scripts = {}
            has_build = isinstance(scripts, dict) and bool(scripts.get("build"))
            next_app = any((root / name).is_file() for name in (
                "next.config.js", "next.config.mjs", "next.config.ts"))
            stale_entry = entry == "index.html" and self._index_needs_bundle()
            if has_build and not next_app and (not entry or stale_entry):
                if (root / "node_modules").is_dir():
                    command = self._build_command()
                    self.tm.event("command", {"node": node_id, "command": command,
                                              "exit_code": None,
                                              "output_tail": "building for preview"})
                    try:
                        result = await terminal_engine.execute(
                            command, self.workspace, timeout=300,
                            session_id=f"team-{self.task_id}")
                        code = result.get("exit_code")
                        built = code == 0
                        self.commands_run += 1
                        self.tm.event("command", {
                            "node": node_id, "command": command, "exit_code": code,
                            "output_tail": (result.get("stdout") or "")[-800:]})
                        if not built:
                            self.tm.event("warning", {"node": node_id, "message":
                                f"preview build failed (exit {code})"})
                    except Exception as e:         # noqa: BLE001
                        built = False
                        self.tm.event("warning", {"node": node_id, "message":
                            f"preview build could not run: {str(e)[:160]}"})
                    manifest = outputs.output_manifest(self.workspace)
                    entry = manifest.get("primary_entry")
                else:
                    reason = "dependencies are not installed"
            elif next_app:
                reason = "Next.js output needs a dev server"

        stale = (bool(entry) and entry == "index.html"
                 and self._index_needs_bundle() and built is not True)
        if entry and not stale:
            self._emit_note(f"Preview ready: {entry}", node_id)
        elif built is False:
            self._emit_note("Preview build failed — the log has the real error.",
                            node_id)
        elif stale:
            self._emit_note(f"No website preview yet "
                            f"({reason or 'the entry needs a build'}).", node_id)
        elif reason:
            self._emit_note(f"No website preview yet ({reason}).", node_id)
        ship = {"entry": None if stale else entry, "build_ok": built,
                "file_count": manifest.get("file_count", 0),
                "empty": manifest.get("empty", True), "reason": reason}
        self.ship = ship
        self.tm.event("team_output", {"node": node_id, **ship})
        return ship

    # ------------- council -------------
    def _council_specs(self) -> list[tuple[str, str]]:
        """Distinct model refs for the council (role, ref). Dedupe 'auto'."""
        seen: set[str] = set()
        specs: list[tuple[str, str]] = []
        for role in ("lead", "coding", "marketing", "hosting"):
            ref = self._model_ref(role)
            if ref in seen or not ref:
                continue
            seen.add(ref)
            specs.append((role, ref))
        return specs

    async def _council_proposal(self, ref: str, user: str) -> str:
        text = await asyncio.wait_for(ai_provider.chat(
            [{"role": "system", "content": _COUNCIL_PROPOSAL_SYSTEM},
             {"role": "user", "content": user}],
            request_type="team_council_plan", session_id=f"code-{self.task_id}",
            model_spec=ref, temperature=0.4, max_tokens=700),
            timeout=min(STAGE_TIMEOUT, 90))
        return (text or "").strip()

    async def _council_plan(self, user: str, node_id: str,
                            chairman: str) -> dict:
        """Ask each team model for a plan, then let the chairman merge them."""
        specs = self._council_specs() if self.council else []
        proposals: list[str] = []
        if len(specs) >= 2 and not self._stop():
            results = await asyncio.gather(
                *(self._council_proposal(ref, user) for _, ref in specs),
                return_exceptions=True)
            for (role, ref), res in zip(specs, results):
                if isinstance(res, BaseException):
                    log.warning("council proposal from %s failed: %s", ref, res)
                    continue
                if res:
                    proposals.append(res[:2400])
            if proposals:
                self.tm.event("team_council", {
                    "stage": "plan", "node": node_id,
                    "models": [ref for _, ref in specs],
                    "count": len(proposals)})
                self._emit_note(
                    f"Council: {len(proposals)} independent plan proposals",
                    node_id)
                blocks = "\n\n".join(
                    f"PROPOSAL {chr(65 + i)}:\n{text}"
                    for i, text in enumerate(proposals))
                user = (
                    user
                    + "\n\nCOUNCIL PROPOSALS (independent, anonymized). Rank them "
                      "internally by usefulness, then merge only the strongest, "
                      "verifiable ideas. The simplest stack that fully delivers "
                      "the request wins.\n\n"
                    + blocks)
        return await asyncio.wait_for(ai_provider.chat_json(
            [{"role": "system", "content": _LEAD_SYSTEM},
             {"role": "user", "content": user}],
            request_type="team_lead_plan", session_id=f"code-{self.task_id}",
            model_spec=chairman, schema=_PLAN_SCHEMA,
            temperature=0.3, max_tokens=3000), timeout=STAGE_TIMEOUT)

    async def _review_opinion(self, ref: str, user: str) -> dict:
        data = await asyncio.wait_for(ai_provider.chat_json(
            [{"role": "system", "content": _COUNCIL_REVIEW_SYSTEM},
             {"role": "user", "content": user}],
            request_type="team_council_review", session_id=f"code-{self.task_id}",
            model_spec=ref, schema=_COUNCIL_REVIEW_SCHEMA,
            temperature=0.2, max_tokens=900),
            timeout=min(STAGE_TIMEOUT, 90))
        return data if isinstance(data, dict) else {}

    async def _council_reviews(self, context: dict, node_id: str) -> list[dict]:
        """Independent review verdicts from the team models (anonymized)."""
        specs = self._council_specs() if self.council else []
        if len(specs) < 2 or self._stop():
            return []
        user = json.dumps(context, default=str)[:12000]
        results = await asyncio.gather(
            *(self._review_opinion(ref, user) for _, ref in specs),
            return_exceptions=True)
        opinions: list[dict] = []
        for (role, ref), res in zip(specs, results):
            if isinstance(res, BaseException) or not isinstance(res, dict):
                if isinstance(res, BaseException):
                    log.warning("council review from %s failed: %s", ref, res)
                continue
            opinions.append({
                "verdict": str(res.get("verdict") or ""),
                "blockers": [str(x)[:300] for x in (res.get("blockers") or [])][:6],
                "missing": [str(x)[:300] for x in (res.get("missing") or [])][:6],
                "risks": [str(x)[:200] for x in (res.get("risks") or [])][:6],
            })
        if opinions:
            self.tm.event("team_council", {
                "stage": "review", "node": node_id,
                "models": [ref for _, ref in specs],
                "count": len(opinions)})
            self._emit_note(
                f"Council: {len(opinions)} independent review verdicts", node_id)
        return opinions

    @staticmethod
    def _council_block(opinions: list[dict]) -> str:
        if not opinions:
            return ""
        return ("\n\nCOUNCIL OPINIONS (independent, anonymized). Weigh them, "
                "discard speculation, and judge against the user's request:\n"
                + json.dumps(opinions, ensure_ascii=False, default=str)[:8000])

    # ------------- stages -------------
    async def _lead_plan(self) -> dict:
        status = workspace.workspace_status(self.workspace)
        user = (f"PROJECT REQUEST:\n{self.prompt}\n\n"
                f"WORKSPACE: {self.workspace}\n"
                f"LANGUAGES: {', '.join(status.get('languages') or []) or 'unknown'}\n"
                f"FILES:\n{self._tree()}\n\n"
                "Create the plan JSON now.")
        try:
            plan = await self._council_plan(user, "plan", self._spec("lead"))
        except Exception as e:                 # noqa: BLE001 - plan must not kill the build
            log.warning("team lead plan failed: %s", e)
            self.tm.event("warning", {"node": "plan", "message":
                f"lead planner could not produce JSON ({str(e)[:160]}); "
                "using the request as the brief"})
            plan = {}
        if not isinstance(plan, dict):
            plan = {}
        plan.setdefault("project_name", Path(self.workspace).name or "project")
        plan.setdefault("summary", self.prompt[:800])
        plan.setdefault("stack", [])
        plan.setdefault("milestones", [])
        plan.setdefault("coding_brief", self.prompt)
        plan.setdefault("marketing_brief",
                        "Write accurate launch copy and a README pitch for this project.")
        plan.setdefault("hosting_brief",
                        "Add deployment configuration that fits the detected stack.")
        plan = _normalize_plan(plan)
        self.plan = plan
        milestones = plan.get("milestones") or []
        steps = [{"step": str(m.get("title", ""))[:120], "status": "pending"}
                 for m in milestones if isinstance(m, dict) and m.get("title")]
        if steps:
            self.tm.event("plan_update", {"steps": steps})
        self.tm.event("team_plan", {
            "project_name": plan.get("project_name", ""),
            "summary": plan.get("summary", ""),
            "stack": plan.get("stack", []),
            "milestones": milestones,
            "models": {r: self._model_ref(r) for r in ROLE_IDS},
        })
        self._emit_note(f"Plan for {plan.get('project_name')}: {plan.get('summary')}",
                        node="plan")
        return plan

    async def _coding_stage(self) -> dict:
        plan = self.plan
        milestones = plan.get("milestones") or []
        ms = "\n".join(f"- {m.get('title', '')}: {m.get('detail', '')}"
                       for m in milestones if isinstance(m, dict))
        brief = str(plan.get("coding_brief") or self.prompt)
        coding_prompt = (
            "[TEAM BUILD — you are the CODING model; a project-manager model planned this]\n"
            f"PROJECT: {plan.get('project_name', '')}\n"
            f"OVERALL GOAL:\n{self.prompt}\n\n"
            f"PM SUMMARY:\n{plan.get('summary', '')}\n\n"
            f"MILESTONES:\n{ms or '(none supplied)'}\n\n"
            f"CODING BRIEF (follow this):\n{brief}\n\n"
            f"{_BUILD_QUALITY}\n"
            "Build the complete, runnable project in the workspace now. Verify it "
            "with real commands. The marketing and hosting models will add launch "
            "assets after you finish, so do not spend steps on marketing copy."
        )
        agent = CodingAgent(self.task_id, coding_prompt, self.workspace, self.tm,
                            max_steps=self.max_steps, model_spec=self._spec("coding"),
                            mode="code", emit_done=False, manage_task=False)
        result = await agent.run()
        self.files_touched += int(result.get("files_touched") or 0)
        self.commands_run += int(result.get("commands_run") or 0)
        self.coding_result = result
        result["ship"] = await self._ship_check("coding")
        self._emit_note(f"Coding stage: {result.get('status', 'unknown')} — "
                        f"{result.get('summary') or result.get('error') or ''}",
                        node="coding")
        return result

    async def _marketing_stage(self) -> dict:
        brief = str(self.plan.get("marketing_brief") or "")
        user = (f"PROJECT: {self.plan.get('project_name', '')}\n"
                f"BRIEF:\n{brief}\n\n"
                f"CODING RESULT: {self.coding_result.get('summary', '')}\n"
                f"FILES:\n{self._tree()}\n\n"
                "Return the marketing files JSON now.")
        try:
            data = await asyncio.wait_for(ai_provider.chat_json(
                [{"role": "system", "content": _MARKETING_SYSTEM},
                 {"role": "user", "content": user}],
                request_type="team_marketing", session_id=f"code-{self.task_id}",
                model_spec=self._spec("marketing"), schema=_FILES_SCHEMA,
                temperature=0.5, max_tokens=4000), timeout=STAGE_TIMEOUT)
        except Exception as e:                 # noqa: BLE001
            log.warning("marketing stage failed: %s", e)
            data = {"summary": "", "files": []}
            self.tm.event("warning", {"node": "marketing", "message":
                f"marketing model failed ({str(e)[:160]})"})
        files = _sanitize_files((data or {}).get("files"))
        written = self._write_support("marketing", files)
        if not written:
            fallback = (f"# Marketing — {self.plan.get('project_name', 'project')}\n\n"
                        f"{brief or self.plan.get('summary', '')}\n")
            self._write_support("marketing", [{"path": "MARKETING.md",
                                               "content": fallback}])
        summary = str((data or {}).get("summary", ""))[:600]
        self._emit_note(f"Marketing: {summary or 'launch assets written'}",
                        node="marketing")
        return {"role": "marketing", "summary": summary,
                "files": written, "status": "done" if written else "skipped"}

    async def _hosting_stage(self) -> dict:
        brief = str(self.plan.get("hosting_brief") or "")
        user = (f"PROJECT: {self.plan.get('project_name', '')}\n"
                f"BRIEF:\n{brief}\n\n"
                f"CODING RESULT: {self.coding_result.get('summary', '')}\n"
                f"FILES:\n{self._tree()}\n\n"
                "Return the deployment-files JSON now.")
        try:
            data = await asyncio.wait_for(ai_provider.chat_json(
                [{"role": "system", "content": _HOSTING_SYSTEM},
                 {"role": "user", "content": user}],
                request_type="team_hosting", session_id=f"code-{self.task_id}",
                model_spec=self._spec("hosting"), schema=_HOSTING_SCHEMA,
                temperature=0.3, max_tokens=4000), timeout=STAGE_TIMEOUT)
        except Exception as e:                 # noqa: BLE001
            log.warning("hosting stage failed: %s", e)
            data = {"summary": "", "files": []}
            self.tm.event("warning", {"node": "hosting", "message":
                f"hosting model failed ({str(e)[:160]})"})
        files = _sanitize_files((data or {}).get("files"))
        written = self._write_support("hosting", files)
        build_command = str((data or {}).get("build_command") or "").strip()
        build_ok: Optional[bool] = None
        if build_command and _is_safe_build(build_command):
            self.tm.event("command", {"node": "hosting",
                                      "command": build_command[:200],
                                      "exit_code": None,
                                      "output_tail": "hosting verification"})
            try:
                result = await terminal_engine.execute(
                    build_command, self.workspace, timeout=300,
                    session_id=f"team-{self.task_id}")
                exit_code = result.get("exit_code")
                build_ok = exit_code == 0
                self.commands_run += 1
                self.tm.event("command", {
                    "node": "hosting",
                    "command": build_command[:200], "exit_code": exit_code,
                    "output_tail": (result.get("stdout") or "")[-800:]})
                if not build_ok:
                    self.tm.event("warning", {"node": "hosting", "message":
                        f"hosting build command failed (exit {exit_code})"})
            except Exception as e:             # noqa: BLE001
                build_ok = False
                self.tm.event("warning", {"node": "hosting", "message":
                    f"hosting build command not run: {str(e)[:160]}"})
        elif build_command:
            self.tm.event("warning", {"node": "hosting", "message":
                "hosting build command rejected as unsafe; skipped"})
        if not written:
            fallback = (f"# Deployment — {self.plan.get('project_name', 'project')}\n\n"
                        f"{brief or 'No deployment configuration was generated.'}\n")
            self._write_support("hosting", [{"path": "DEPLOYMENT.md",
                                             "content": fallback}])
        summary = str((data or {}).get("summary", ""))[:600]
        detail = summary or "deployment assets written"
        if build_ok is not None:
            detail += f" · build {'passed' if build_ok else 'failed'}"
        self._emit_note(f"Hosting: {detail}", node="hosting")
        return {"role": "hosting", "summary": summary, "files": written,
                "build_command": build_command, "build_ok": build_ok,
                "status": "done" if written else "skipped"}

    async def _review(self) -> dict:
        context = {
            "request": self.prompt,
            "plan": self.plan,
            "coding": self.coding_result,
            "marketing": self._stage_result("marketing"),
            "hosting": self._stage_result("hosting"),
            "artifacts": self.artifacts,
            "files": self._tree(),
            "preview": self.ship,
        }
        opinions = await self._council_reviews(context, "review")
        try:
            data = await asyncio.wait_for(ai_provider.chat_json(
                [{"role": "system", "content": _REVIEW_SYSTEM},
                 {"role": "user", "content": json.dumps(context, default=str)[:16000]
                  + self._council_block(opinions)}],
                request_type="team_review", session_id=f"code-{self.task_id}",
                model_spec=self._spec("lead"), schema=_REVIEW_SCHEMA,
                temperature=0.2, max_tokens=3000), timeout=STAGE_TIMEOUT)
        except Exception as e:                 # noqa: BLE001
            log.warning("team review failed: %s", e)
            data = {}
        report = str((data or {}).get("report") or "").strip()
        verdict = str((data or {}).get("verdict") or "").strip()
        if not report:
            report = (f"# Team report — {self.plan.get('project_name', 'project')}\n\n"
                      f"## Plan\n{self.plan.get('summary', '')}\n\n"
                      f"## Coding\n{self.coding_result.get('summary', '') or 'see live log'}\n\n"
                      f"## Artifacts\n" + ("\n".join(f"- {a}" for a in self.artifacts)
                                            or "- none") + "\n")
        if not verdict:
            verdict = "shipped" if self.coding_result.get("status") == "complete" \
                else "needs_work"
        if verdict == "shipped" and self.ship.get("build_ok") is False:
            verdict = "needs_work"       # the preview build failed: be honest
        self._write_support("lead", [{"path": "TEAM_REPORT.md", "content": report}])
        self._emit_note(f"Project manager review: {verdict}", node="review")
        return {"verdict": verdict, "report": report}

    def _stage_result(self, role: str) -> dict:
        return getattr(self, f"_{role}_result", {}) or {}

    # ------------- lifecycle -------------
    def _update_task(self, **fields) -> None:
        fields["updated_at"] = repo.utcnow()
        cols = ", ".join(f"{k}=?" for k in fields)
        with db() as conn:
            conn.execute(f"UPDATE coding_tasks SET {cols} WHERE id=?",
                         (*fields.values(), self.task_id))

    def _finish(self, status: str, summary: str = "", error: str = "") -> dict:
        summary = (summary or error or "team build finished")[:4000]
        self._update_task(status=status, summary=summary,
                          files_touched=self.files_touched,
                          commands_run=self.commands_run, error=error)
        verification = (f"files_touched={self.files_touched} "
                        f"commands_run={self.commands_run} "
                        f"stages={len(self.stages)}")
        self.tm.event("done", {
            "status": status, "summary": summary, "error": error,
            "verification": verification,
            "models": {r: self._model_ref(r) for r in ROLE_IDS},
        })
        self.tm.set_step(status, error or "team build finished")
        return {"status": status, "summary": summary, "error": error,
                "files_touched": self.files_touched,
                "commands_run": self.commands_run,
                "verification": verification}

    async def run(self) -> dict:
        try:
            permissions.check_access(self.workspace, need_write=True,
                                     session_id=f"code-{self.task_id}")
        except PermissionDenied as e:
            return self._finish("failed", error=str(e))
        self._update_task(status="running")
        try:
            # Hard ceiling for the whole run so a stuck model can never leave the
            # task "running" forever; the per-stage timeout fires far sooner.
            if self.graph:
                return await asyncio.wait_for(self._run_graph(self.graph),
                                              timeout=75 * 60)
            return await asyncio.wait_for(self._run_stages(), timeout=75 * 60)
        except asyncio.TimeoutError:
            msg = "team build timed out after 75 minutes"
            self.tm.event("error", {"message": msg})
            return self._finish("failed", error=msg)
        except Exception as e:                 # noqa: BLE001 - never leave a run hanging
            log.exception("team build crashed")
            self.tm.event("error", {"message": str(e)[:400]})
            return self._finish("failed", error=f"team build crashed: {e}")

    # ------------- user-drawn graph -------------
    def _node_spec(self, node: dict) -> str:
        spec = (node.get("model") or "").strip()
        if spec:
            return spec
        role = "lead" if node["kind"] in ("plan", "review", "task") else node["kind"]
        return self._spec(role)

    def _node_model(self, node: dict) -> str:
        spec = self._node_spec(node)
        return _default_model_ref() or "auto" if spec == "auto" else spec

    def _node_stage(self, node: dict, status: str, detail: str = "") -> None:
        nid = node["id"]
        now = time.monotonic()
        if status == "running":
            self._stage_started[nid] = now
        payload = {"stage": node["kind"], "node": nid, "label": node["title"],
                   "model": self._node_model(node), "status": status,
                   "detail": detail[:600], "kind": node["kind"]}
        if status in ("done", "failed", "skipped") and nid in self._stage_started:
            payload["elapsed_ms"] = int((now - self._stage_started[nid]) * 1000)
        if status in ("done", "failed", "skipped"):
            self.stages.append(payload)
        self.tm.event("team_stage", payload)

    def _node_context(self, deps: list[str]) -> str:
        parts: list[str] = []
        for dep in deps:
            out = self.node_outputs.get(dep) or {}
            if out.get("summary"):
                parts.append(f"[{out.get('title') or dep}]\n"
                             f"{str(out['summary'])[:2200]}")
            if out.get("files"):
                parts.append("files: " + ", ".join(str(x) for x in out["files"][:16]))
        return "\n\n".join(parts) or "(no upstream output)"

    def _write_node_files(self, node: dict, files: list[dict]) -> list[str]:
        written: list[str] = []
        skipped: list[str] = []
        for f in files:
            rel = f["path"]
            target = Path(self.workspace) / rel
            try:
                filesystem.write_file(str(target), f["content"],
                                      session_id=f"team-{self.task_id}")
                written.append(rel)
                self.files_touched += 1
            except (PermissionDenied, OSError, ValueError) as e:
                skipped.append(f"{rel}: {str(e)[:120]}")
        if written:
            self.artifacts.extend(f"{node['id']}: {p}" for p in written)
            self.tm.event("team_files", {"stage": node["kind"], "node": node["id"],
                                         "files": written, "skipped": skipped})
        if skipped:
            self.tm.event("warning", {"node": node["id"], "message":
                f"{node['title']} skipped {len(skipped)} file(s): "
                + "; ".join(skipped[:4])})
        return written

    async def _run_graph(self, raw: dict) -> dict:
        try:
            nodes, edges = _normalize_graph(raw)
        except ValueError as e:
            return self._finish("failed", error=str(e))

        incoming: dict[str, list[str]] = {n["id"]: [] for n in nodes}
        for e in edges:
            incoming[e["to"]].append(e["from"])

        # An empty plan node inherits the top-level request as its prompt.
        if not any(n["prompt"].strip() for n in nodes) and self.prompt.strip():
            root = next((n for n in nodes if not incoming[n["id"]]), nodes[0])
            root["prompt"] = self.prompt

        pending = {n["id"]: n for n in nodes}
        done: set[str] = set()
        while pending:
            if self._stop():
                for n in pending.values():
                    self._node_stage(n, "skipped", "stopped")
                break
            ready = [n for n in pending.values()
                     if all(d in done for d in incoming[n["id"]])]
            if not ready:
                self.tm.event("error", {"message": "graph has a cycle"})
                for n in pending.values():
                    self.node_outputs[n["id"]] = {
                        "status": "failed", "summary": "cycle in graph", "files": []}
                    self._node_stage(n, "failed", "cycle in graph")
                break

            # One coding node at a time (its tool events are global), while
            # independent support nodes run alongside it.
            coding = [n for n in ready if n["kind"] == "coding"]
            support = [n for n in ready if n["kind"] != "coding"]
            batch = ([coding[0]] if coding else []) + support
            results = await asyncio.gather(
                *(self._run_graph_node(n, incoming[n["id"]]) for n in batch),
                return_exceptions=True)
            for n, res in zip(batch, results):
                if isinstance(res, BaseException):
                    log.exception("graph node crashed", exc_info=res)
                    self.tm.event("warning", {"node": n["id"],
                                              "message": str(res)[:200]})
                    self.node_outputs[n["id"]] = {
                        "status": "failed", "summary": str(res)[:400], "files": []}
                done.add(n["id"])
                pending.pop(n["id"], None)

        outs = list(self.node_outputs.values())
        failed = any(o.get("status") == "failed" for o in outs)
        if self._stop():
            status = "stopped"
        elif failed:
            status = "failed"
        else:
            status = "complete"

        review_summary = ""
        for n in nodes:
            if n["kind"] == "review":
                out = self.node_outputs.get(n["id"]) or {}
                if out.get("summary"):
                    review_summary = str(out["summary"])
        if not review_summary:
            parts = [str(o.get("summary") or "").strip() for o in outs]
            review_summary = "\n\n".join(p for p in parts if p)[:4000]
        return self._finish(status, summary=review_summary or "graph finished")

    async def _run_graph_node(self, node: dict, deps: list[str]) -> dict:
        self._node_stage(node, "running")
        try:
            kind = node["kind"]
            if kind == "plan":
                result = await self._run_node_plan(node, deps)
            elif kind == "coding":
                result = await self._run_node_coding(node, deps)
            elif kind in ("marketing", "hosting"):
                result = await self._run_node_support(node, deps, kind)
            elif kind == "review":
                result = await self._run_node_review(node, deps)
            else:
                result = await self._run_node_task(node, deps)
        except Exception as e:                 # noqa: BLE001 - a node must not kill the graph
            log.warning("graph node %s failed: %s", node["id"], e)
            result = {"status": "failed",
                      "summary": f"{node['title']}: {str(e)[:400]}", "files": []}

        status = str(result.get("status") or "done")
        if status == "complete":
            status = "done"
        if status not in ("done", "failed"):
            status = "done"
        result["status"] = status
        result.setdefault("title", node["title"])
        self.node_outputs[node["id"]] = result
        self._node_stage(node, status, str(result.get("summary") or ""))
        return result

    async def _run_node_plan(self, node: dict, deps: list[str]) -> dict:
        request = node["prompt"].strip() or self.prompt
        if not self.prompt.strip():
            self.prompt = request
        try:
            status = workspace.workspace_status(self.workspace)
        except Exception:
            status = {}
        user = (f"PROJECT REQUEST:\n{request}\n\n"
                f"WORKSPACE: {self.workspace}\n"
                f"LANGUAGES: {', '.join(status.get('languages') or []) or 'unknown'}\n"
                f"UPSTREAM:\n{self._node_context(deps)}\n\n"
                f"FILES:\n{self._tree()}\n\n"
                "Create the plan JSON now.")
        try:
            plan = await self._council_plan(user, node["id"], self._node_spec(node))
        except Exception as e:                 # noqa: BLE001 - plan must not kill the build
            log.warning("graph plan node failed: %s", e)
            self.tm.event("warning", {"node": node["id"], "message":
                f"planner could not produce JSON ({str(e)[:160]}); "
                "using the request as the brief"})
            plan = {}
        if not isinstance(plan, dict):
            plan = {}
        plan.setdefault("project_name", Path(self.workspace).name or "project")
        plan.setdefault("summary", request[:800])
        plan.setdefault("stack", [])
        plan.setdefault("milestones", [])
        plan.setdefault("coding_brief", request)
        plan.setdefault("marketing_brief",
                        "Write accurate launch copy and a README pitch for this project.")
        plan.setdefault("hosting_brief",
                        "Add deployment configuration that fits the detected stack.")
        plan = _normalize_plan(plan)
        self.plan = plan
        milestones = plan.get("milestones") or []
        steps = [{"step": str(m.get("title", ""))[:120], "status": "pending"}
                 for m in milestones if isinstance(m, dict) and m.get("title")]
        if steps:
            self.tm.event("plan_update", {"steps": steps})
        self.tm.event("team_plan", {
            "project_name": plan.get("project_name", ""),
            "summary": plan.get("summary", ""),
            "stack": plan.get("stack", []),
            "milestones": milestones,
            "models": {r: self._model_ref(r) for r in ROLE_IDS},
        })
        self._emit_note(str(plan.get("summary") or request), node["id"])
        return {"status": "done", "summary": str(plan.get("summary") or request),
                "files": [], "title": node["title"], "plan": plan}

    async def _run_node_coding(self, node: dict, deps: list[str]) -> dict:
        request = node["prompt"].strip() or "Build the complete, runnable project."
        plan = self.plan or {}
        coding_prompt = (
            "[TEAM BUILD — you are a CODING node in a project graph]\n"
            f"PROJECT: {plan.get('project_name') or Path(self.workspace).name}\n"
            f"OVERALL GOAL:\n{plan.get('summary') or self.prompt}\n\n"
            f"YOUR TASK:\n{request}\n\n"
            f"UPSTREAM CONTEXT:\n{self._node_context(deps)}\n\n"
            f"{_BUILD_QUALITY}\n"
            "Build the complete, runnable project in the workspace now. Verify it "
            "with real commands. Other nodes may add launch/deploy assets after "
            "you, so do not spend steps on marketing copy."
        )
        agent = CodingAgent(self.task_id, coding_prompt, self.workspace, self.tm,
                            max_steps=self.max_steps,
                            model_spec=self._node_spec(node),
                            mode="code", emit_done=False, manage_task=False)
        result = await agent.run()
        self.files_touched += int(result.get("files_touched") or 0)
        self.commands_run += int(result.get("commands_run") or 0)
        self.coding_result = result
        ship = await self._ship_check(node["id"])
        self._emit_note(f"Coding: {result.get('status', 'unknown')} — "
                        f"{result.get('summary') or result.get('error') or ''}",
                        node["id"])
        return {"status": result.get("status", "done"),
                "summary": (result.get("summary") or result.get("error")
                            or "coding finished"),
                "files": [], "title": node["title"], "ship": ship}

    async def _run_node_support(self, node: dict, deps: list[str],
                                kind: str) -> dict:
        default = ("Write accurate launch copy, a README pitch and landing content."
                   if kind == "marketing"
                   else "Add deployment configuration that fits the detected stack.")
        request = node["prompt"].strip() or default
        project = self.plan.get("project_name") or Path(self.workspace).name
        user = (f"PROJECT: {project}\n"
                f"YOUR TASK:\n{request}\n\n"
                f"UPSTREAM CONTEXT:\n{self._node_context(deps)}\n\n"
                f"FILES:\n{self._tree()}\n\n"
                "Return the files JSON now.")
        schema = _FILES_SCHEMA if kind == "marketing" else _HOSTING_SCHEMA
        system = _MARKETING_SYSTEM if kind == "marketing" else _HOSTING_SYSTEM
        try:
            data = await asyncio.wait_for(ai_provider.chat_json(
                [{"role": "system", "content": system},
                 {"role": "user", "content": user}],
                request_type=f"team_{kind}", session_id=f"code-{self.task_id}",
                model_spec=self._node_spec(node), schema=schema,
                temperature=0.5 if kind == "marketing" else 0.3,
                max_tokens=4000), timeout=STAGE_TIMEOUT)
        except Exception as e:                 # noqa: BLE001
            log.warning("%s node failed: %s", kind, e)
            data = {"summary": "", "files": []}
            self.tm.event("warning", {"node": node["id"], "message":
                f"{kind} model failed ({str(e)[:160]})"})

        written = self._write_node_files(
            node, _sanitize_files((data or {}).get("files")))
        summary = str((data or {}).get("summary", ""))[:600]
        build_ok: Optional[bool] = None
        command = str((data or {}).get("build_command") or "").strip()
        if kind == "hosting" and command:
            if _is_safe_build(command):
                self.tm.event("command", {"node": node["id"], "command": command[:200],
                                          "exit_code": None,
                                          "output_tail": "hosting verification"})
                try:
                    result = await terminal_engine.execute(
                        command, self.workspace, timeout=300,
                        session_id=f"team-{self.task_id}")
                    exit_code = result.get("exit_code")
                    build_ok = exit_code == 0
                    self.commands_run += 1
                    self.tm.event("command", {
                        "node": node["id"], "command": command[:200],
                        "exit_code": exit_code,
                        "output_tail": (result.get("stdout") or "")[-800:]})
                    if not build_ok:
                        self.tm.event("warning", {"node": node["id"], "message":
                            f"hosting build command failed (exit {exit_code})"})
                except Exception as e:         # noqa: BLE001
                    build_ok = False
                    self.tm.event("warning", {"node": node["id"], "message":
                        f"hosting build command not run: {str(e)[:160]}"})
            else:
                self.tm.event("warning", {"node": node["id"], "message":
                    "hosting build command rejected as unsafe; skipped"})

        if not written:
            filename = "MARKETING.md" if kind == "marketing" else "DEPLOYMENT.md"
            fallback = (f"# {kind.title()} — {project}\n\n{request}\n")
            written = self._write_node_files(
                node, [{"path": filename, "content": fallback}])

        detail = summary or f"{kind} assets written"
        if build_ok is not None:
            detail += f" · build {'passed' if build_ok else 'failed'}"
        self._emit_note(detail, node["id"])
        return {"status": "done", "summary": summary or detail,
                "files": written, "title": node["title"], "build_ok": build_ok}

    async def _run_node_review(self, node: dict, deps: list[str]) -> dict:
        context = {
            "request": node["prompt"].strip() or self.prompt,
            "plan": self.plan,
            "outputs": {
                nid: {"summary": out.get("summary"), "files": out.get("files"),
                      "status": out.get("status")}
                for nid, out in self.node_outputs.items()
            },
            "upstream": self._node_context(deps),
            "artifacts": self.artifacts,
            "files": self._tree(),
            "preview": self.ship,
        }
        opinions = await self._council_reviews(context, node["id"])
        try:
            data = await asyncio.wait_for(ai_provider.chat_json(
                [{"role": "system", "content": _REVIEW_SYSTEM},
                 {"role": "user",
                  "content": json.dumps(context, default=str)[:16000]
                  + self._council_block(opinions)}],
                request_type="team_review", session_id=f"code-{self.task_id}",
                model_spec=self._node_spec(node), schema=_REVIEW_SCHEMA,
                temperature=0.2, max_tokens=3000), timeout=STAGE_TIMEOUT)
        except Exception as e:                 # noqa: BLE001
            log.warning("graph review node failed: %s", e)
            data = {}
        report = str((data or {}).get("report") or "").strip()
        verdict = str((data or {}).get("verdict") or "").strip()
        if not report:
            report = (f"# Team report — "
                      f"{self.plan.get('project_name') or Path(self.workspace).name}\n\n"
                      f"## Outputs\n"
                      + ("\n".join(
                          f"- {o.get('title') or nid}: {o.get('summary', '')[:500]}"
                          for nid, o in self.node_outputs.items()) or "- none")
                      + "\n")
        if not verdict:
            verdict = "shipped" if not any(
                o.get("status") == "failed" for o in self.node_outputs.values()
            ) else "needs_work"
        if verdict == "shipped" and self.ship.get("build_ok") is False:
            verdict = "needs_work"       # the preview build failed: be honest
        written = self._write_node_files(
            node, _sanitize_files([{"path": "TEAM_REPORT.md", "content": report}]))
        self._emit_note(f"Review: {verdict}", node["id"])
        return {"status": "done", "summary": report, "files": written,
                "title": node["title"], "verdict": verdict}

    async def _run_node_task(self, node: dict, deps: list[str]) -> dict:
        task = node["prompt"].strip() or node["title"]
        user = (f"TASK:\n{task}\n\n"
                f"UPSTREAM CONTEXT:\n{self._node_context(deps)}\n\n"
                f"FILES:\n{self._tree()}\n\n"
                "Answer concretely and concisely. This is one node in a larger "
                "project build graph.")
        text = await asyncio.wait_for(ai_provider.chat(
            [{"role": "system", "content": _TASK_SYSTEM},
             {"role": "user", "content": user}],
            request_type="team_node", session_id=f"code-{self.task_id}",
            model_spec=self._node_spec(node), temperature=0.3,
            max_tokens=1800), timeout=STAGE_TIMEOUT)
        summary = (text or "").strip()[:4000] or "(no output)"
        self._emit_note(summary[:1200], node["id"])
        return {"status": "done", "summary": summary, "files": [],
                "title": node["title"]}

    async def _run_stages(self) -> dict:
        try:
            workspace.checkpoint(self.workspace, f"before team build #{self.task_id}")
            self.tm.event("checkpoint", {"node": "plan", "workspace": self.workspace})
        except Exception as e:                 # noqa: BLE001
            self.tm.event("warning", {"node": "plan",
                                      "message": f"no git checkpoint: {e}"})

        # 1) Project manager plans the build.
        self._stage("lead", "running", node="plan")
        await self._lead_plan()
        self._stage("lead", "done", f"plan: {self.plan.get('project_name', '')}",
                    node="plan")

        if self._stop():
            return self._finish("stopped", summary="stopped before coding")

        # 2) The coding model builds the project.
        self._stage("coding", "running", node="coding")
        await self._coding_stage()
        coding_status = self.coding_result.get("status", "stopped")
        self._stage("coding", "done" if coding_status == "complete" else "failed",
                    self.coding_result.get("summary") or coding_status,
                    node="coding")

        # 3) Marketing and hosting read the same finished codebase and never touch
        # source files, so run them side by side instead of one after the other.
        if coding_status == "complete" and not self._stop():
            self._stage("marketing", "running", node="marketing")
            self._stage("hosting", "running", node="hosting")
            results = await asyncio.gather(
                self._marketing_stage(), self._hosting_stage(),
                return_exceptions=True)
            market, host = results

            if isinstance(market, BaseException):
                log.exception("marketing stage crashed", exc_info=market)
                self.tm.event("warning", {"node": "marketing",
                                          "message": str(market)[:200]})
                market = {"status": "failed", "summary": f"marketing crashed: {market}",
                          "files": []}
            if isinstance(host, BaseException):
                log.exception("hosting stage crashed", exc_info=host)
                self.tm.event("warning", {"node": "hosting",
                                          "message": str(host)[:200]})
                host = {"status": "failed", "summary": f"hosting crashed: {host}",
                        "files": [], "build_ok": None}

            self._marketing_result = market
            self._hosting_result = host
            self._stage("marketing", market.get("status", "done"),
                        market.get("summary", ""), node="marketing")
            self._stage("hosting", host.get("status", "done"),
                        host.get("summary", "") or
                        ("build passed" if host.get("build_ok") else ""),
                        node="hosting")
        elif coding_status != "complete":
            self._stage("marketing", "skipped", "coding did not complete",
                        node="marketing")
            self._stage("hosting", "skipped", "coding did not complete",
                        node="hosting")

        if self._stop():
            return self._finish("stopped",
                                summary=self.coding_result.get("summary")
                                or "stopped before review")

        # 4) Project manager reviews the finished build and ships it.
        self._stage("lead", "running", "reviewing the finished build", node="review")
        review = await self._review()
        self._stage("lead", "done", f"review: {review.get('verdict')}", node="review")

        shipped = coding_status == "complete" and review.get("verdict") != "blocked"
        status = "complete" if shipped else ("failed" if coding_status == "failed"
                                             else "stopped")
        report = review.get("report", "")
        return self._finish(status, summary=report)


async def start_team_build(prompt: str, workspace_path: str,
                           models: Optional[dict] = None, max_steps: int = 60,
                           graph: Optional[dict] = None,
                           council: bool = True) -> dict:
    """Create the task row and run the team graph in the background."""
    now = repo.utcnow()
    with db() as conn:
        cur = conn.execute(
            "INSERT INTO coding_tasks (prompt, workspace, status, created_at, updated_at)"
            " VALUES (?,?,?,?,?)",
            (f"[team] {prompt}", workspace_path, "queued", now, now))
        task_id = int(cur.lastrowid or 0)
    tm = await task_registry.get(f"code-{task_id}")
    builder = TeamBuilder(task_id, prompt, workspace_path, tm,
                          models=models, max_steps=max_steps, graph=graph,
                          council=council)
    task = asyncio.create_task(builder.run())
    tm._task = task
    return {"task_id": task_id, "progress_session": f"code-{task_id}",
            "models": {r: builder._model_ref(r) for r in ROLE_IDS}}
