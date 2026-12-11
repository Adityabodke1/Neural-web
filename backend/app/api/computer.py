"""Computer agent API: folders, files, terminal, coding tasks, approvals, browser."""
from __future__ import annotations

import json
import posixpath
import re
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel, Field

from ..agent import team_builder
from ..computer import browser_agent, coding_agent, outputs, permissions, tools, workspace
from ..computer.terminal import terminal_engine
from ..computer.tools import ToolContext

router = APIRouter(prefix="/api/computer", tags=["computer"])


# ---------------- folders & permissions ----------------

class FolderRequest(BaseModel):
    path: str = Field(min_length=1, max_length=500)
    label: str = ""


@router.get("/folders")
async def list_folders():
    return {"folders": permissions.list_folders(),
            "pending_approvals": permissions.list_approvals()}


@router.post("/folders")
async def add_folder(req: FolderRequest):
    try:
        return permissions.authorize_folder(req.path, req.label)
    except permissions.PermissionDenied as e:
        raise HTTPException(422, str(e))


@router.delete("/folders")
async def revoke_folder(path: str):
    return {"revoked": permissions.revoke_folder(path)}


@router.get("/approvals")
async def approvals(status: str = "pending"):
    return permissions.list_approvals(status)


# ---------------- folder picker (app) ----------------

@router.get("/browse")
async def browse(path: str = "", show_hidden: bool = False):
    """Directory listing for the app's folder picker (folders only)."""
    from pathlib import Path
    base = Path(path).expanduser() if path.strip() else Path.home()
    try:
        base = base.resolve()
    except OSError:
        raise HTTPException(400, "bad path")
    if not base.exists() or not base.is_dir():
        raise HTTPException(404, f"not a directory: {base}")
    dirs = []
    try:
        entries = sorted(base.iterdir(), key=lambda p: p.name.lower())
    except PermissionError:
        raise HTTPException(403, f"permission denied: {base}")
    for p in entries:
        if not show_hidden and p.name.startswith("."):
            continue
        try:
            if p.is_dir():
                dirs.append({"name": p.name, "path": str(p)})
        except OSError:
            continue
    roots = [{"name": "Home", "path": str(Path.home())}]
    seen = {str(Path.home())}
    for f in permissions.list_folders():
        if not f.get("active") or f["path"] in seen:
            continue
        if not Path(f["path"]).exists():       # skip stale test folders
            continue
        seen.add(f["path"])
        roots.append({"name": f.get("label") or Path(f["path"]).name,
                      "path": f["path"]})
        if len(roots) >= 6:                    # keep the picker calm
            break
    return {
        "path": str(base),
        "parent": str(base.parent) if base.parent != base else "",
        "dirs": dirs[:500],
        "roots": roots,
        "authorized": [f["path"] for f in permissions.list_folders()
                       if f.get("active")],
    }


class MkdirRequest(BaseModel):
    path: str = Field(min_length=1, max_length=500)


@router.post("/browse/mkdir")
async def browse_mkdir(req: MkdirRequest):
    """Create a folder from the picker ('New folder' button)."""
    from pathlib import Path
    p = Path(req.path).expanduser()
    try:
        p.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise HTTPException(422, f"could not create folder: {e}")
    return {"created": str(p), "path": str(p)}


@router.post("/approvals/{approval_id}/decide")
async def decide(approval_id: int, approve: bool):
    ok = permissions.decide_approval(approval_id, approve)
    if not ok:
        raise HTTPException(404, "approval not found or already decided")
    return {"decided": True}


# ---------------- files ----------------

class FileRequest(BaseModel):
    path: str
    content: str = ""
    recursive: bool = False
    confirm: bool = False
    destination: str = ""
    source: str = ""
    pattern: str = "*"


@router.post("/files/read")
async def read_file(req: FileRequest):
    try:
        return tools.filesystem.read_file(req.path)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.post("/files/write")
async def write_file(req: FileRequest):
    try:
        return tools.filesystem.write_file(req.path, req.content)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.post("/files/delete")
async def delete_file(req: FileRequest):
    try:
        return tools.filesystem.delete_path(req.path, req.recursive, req.confirm)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.post("/files/list")
async def list_dir(req: FileRequest):
    try:
        return tools.filesystem.list_directory(req.path)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


# ---------------- workspace ----------------

@router.get("/workspace/status")
async def ws_status(path: str):
    try:
        return workspace.workspace_status(path)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.get("/workspace/tree")
async def ws_tree(path: str, depth: int = 3):
    try:
        return workspace.file_tree(path, depth=depth)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.post("/workspace/checkpoint")
async def ws_checkpoint(path: str, message: str = "NEURAL WEB checkpoint"):
    try:
        return workspace.checkpoint(path, message)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.post("/workspace/restore")
async def ws_restore(path: str, ref: str = "HEAD~1"):
    try:
        return workspace.restore_checkpoint(path, ref)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


# ---------------- terminal ----------------

class CommandRequest(BaseModel):
    workspace: str
    command: str = Field(min_length=1, max_length=4000)
    timeout_seconds: int = Field(default=120, ge=1, le=600)


@router.post("/terminal/execute")
async def execute(req: CommandRequest):
    try:
        return await terminal_engine.execute(
            req.command, req.workspace, timeout=float(req.timeout_seconds))
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.get("/terminal/processes")
async def processes():
    return {"processes": terminal_engine.list_processes()}


@router.post("/terminal/stop-all")
async def stop_all():
    return computer_terminal.emergency_stop()


# ---------------- coding agent ----------------

class TaskRequest(BaseModel):
    prompt: str = Field(min_length=3, max_length=8000)
    workspace: str = Field(min_length=1)
    max_steps: int = Field(default=40, ge=1, le=120)
    model: str = "auto"


@router.post("/tasks/start")
async def start_task(req: TaskRequest):
    try:
        return await coding_agent.start_coding_task(
            req.prompt, req.workspace, req.max_steps, req.model)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


class TeamConfigRequest(BaseModel):
    models: dict[str, str] = Field(default_factory=dict)


class TeamStartRequest(BaseModel):
    prompt: str = Field(min_length=3, max_length=8000)
    workspace: str = Field(min_length=1)
    max_steps: int = Field(default=60, ge=1, le=120)
    models: dict[str, str] = Field(default_factory=dict)
    graph: dict | None = None
    council: bool = True


@router.get("/team")
async def team_config():
    """Roles, configured models and the saved role → model assignments."""
    return team_builder.team_models_payload()


@router.post("/team")
async def update_team_config(req: TeamConfigRequest):
    try:
        selected = team_builder.save_team_config(req.models)
    except ValueError as e:
        raise HTTPException(422, str(e))
    payload = team_builder.team_models_payload()
    payload["selected"] = selected
    return payload


@router.post("/team/start")
async def start_team(req: TeamStartRequest):
    """Run a project through the multi-model team (PM → coding → marketing → hosting)."""
    try:
        models = (team_builder.save_team_config(req.models) if req.models
                  else team_builder.get_team_config())
    except ValueError as e:
        raise HTTPException(422, str(e))
    try:
        permissions.check_access(req.workspace, need_write=True,
                                 session_id="team-start")
        return await team_builder.start_team_build(
            req.prompt, req.workspace, models=models, max_steps=req.max_steps,
            graph=req.graph, council=req.council)
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.get("/tasks")
async def tasks(limit: int = 50):
    return {"tasks": coding_agent.list_coding_tasks(limit)}


@router.get("/tasks/{task_id}")
async def task_detail(task_id: int):
    from ..agent.task_manager import registry
    tm = await registry.get(f"code-{task_id}", create=False)
    out = coding_agent.get_coding_task(task_id)
    if not out:
        raise HTTPException(404, "task not found")
    if tm:
        out["progress"] = tm.snapshot()
    return out


def _task_or_404(task_id: int) -> dict:
    task = coding_agent.get_coding_task(task_id)
    if not task:
        raise HTTPException(404, "task not found")
    return task


def _task_root(task: dict) -> Path:
    try:
        return permissions.check_access(str(task["workspace"]))
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


@router.get("/tasks/{task_id}/output")
async def task_output(task_id: int):
    """List the generated website entries and source files for a task."""
    task = _task_or_404(task_id)
    root = _task_root(task)
    try:
        return outputs.output_manifest(str(root))
    except permissions.PermissionDenied as e:
        raise HTTPException(403, str(e))


_HEAD_OPEN = re.compile(r"<head(?:\s[^>]*)?>", re.IGNORECASE)
_ROOT_REF = re.compile(r"(src|href)=([\"'])(/[^\"']*)\2", re.IGNORECASE)


def _rewrite_preview_html(html: str, task_id: int, rel_path: str, root: Path) -> str:
    """Make root-absolute asset URLs work inside the preview route.

    Generated sites can live at the workspace root or in a build folder such as
    dist/. We resolve each /asset reference against the workspace root first and
    then the HTML file's own directory, then point it at the preview endpoint.
    """
    rel = rel_path.replace("\\", "/")
    rel_dir = posixpath.dirname(rel)
    prefix = f"/api/computer/tasks/{task_id}/preview/"
    base_href = prefix + (f"{rel_dir}/" if rel_dir else "")

    if re.search(r"<base\s", html, re.IGNORECASE):
        pass
    elif (match := _HEAD_OPEN.search(html)):
        html = html[:match.end()] + f'\n<base href="{base_href}">' + html[match.end():]
    else:
        html = f'<base href="{base_href}">' + html

    def fix(match: re.Match) -> str:
        attr, quote, path = match.group(1), match.group(2), match.group(3)
        if path.startswith(("//", "/api/", "/data:", "/blob:")):
            return match.group(0)
        target = path.lstrip("/")
        if (root / target).exists():
            return f"{attr}={quote}{prefix}{target}{quote}"
        candidate = posixpath.normpath(posixpath.join(rel_dir, target))
        if not candidate.startswith("..") and (root / candidate).exists():
            return f"{attr}={quote}{prefix}{candidate}{quote}"
        return match.group(0)

    return _ROOT_REF.sub(fix, html)


@router.get("/tasks/{task_id}/preview/{rel_path:path}")
async def task_preview(task_id: int, rel_path: str):
    """Serve a file from a task workspace for the in-app website preview."""
    task = _task_or_404(task_id)
    root = _task_root(task)
    target = (root / rel_path).resolve()
    if target != root and root not in target.parents:
        raise HTTPException(403, "path escapes the task workspace")
    if not target.is_file():
        raise HTTPException(404, "file not found")
    if any(part.startswith(".") for part in target.relative_to(root).parts):
        raise HTTPException(403, "hidden files are not previewable")
    headers = {"Cache-Control": "no-store, no-cache, must-revalidate"}
    if target.suffix.lower() in {".html", ".htm"}:
        try:
            html = target.read_text(encoding="utf-8", errors="replace")
        except OSError as e:
            raise HTTPException(500, f"could not read preview: {e}")
        return HTMLResponse(_rewrite_preview_html(html, task_id, rel_path, root),
                            headers=headers)
    return FileResponse(target, headers=headers)


# ---------------- browser agent ----------------

class BrowserRequest(BaseModel):
    url: str
    selector: str = ""
    fields: list[dict] = Field(default_factory=list)
    submit: bool = False


@router.post("/browser/open")
async def browser_open(req: BrowserRequest):
    try:
        return await browser_agent.open_url(req.url)
    except Exception as e:
        raise HTTPException(502, str(e))


@router.post("/browser/extract")
async def browser_extract(req: BrowserRequest):
    try:
        return await browser_agent.extract_page(req.url)
    except Exception as e:
        raise HTTPException(502, str(e))


@router.post("/browser/screenshot")
async def browser_shot(req: BrowserRequest):
    try:
        return await browser_agent.take_screenshot(req.url)
    except Exception as e:
        raise HTTPException(502, str(e))


@router.post("/browser/console")
async def browser_console(req: BrowserRequest):
    try:
        return await browser_agent.read_console(req.url)
    except Exception as e:
        raise HTTPException(502, str(e))
