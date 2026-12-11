"""Output discovery: find generated entry points and source files in a workspace.

The Team canvas runs models that write a project into the chosen workspace.
This module inspects that workspace so the UI can show the generated website
(preview) and the most relevant source files without guessing filenames.
"""
from __future__ import annotations

import os
import re
from datetime import datetime, timezone
from pathlib import Path

from . import permissions

_BUNDLE_SRC = re.compile(r"""src=["'][^"']*\.(?:tsx|jsx|ts)["']""")
_BUNDLE_DIR = re.compile(r"""src=["']/src/""")

_SKIP_DIRS = {
    "node_modules", ".git", ".hg", ".svn", ".venv", "venv", "env", "__pycache__",
    ".next", ".nuxt", ".cache", ".turbo", ".parcel-cache", ".pytest_cache",
    ".mypy_cache", ".ruff_cache", ".idea", ".vscode", "coverage", "dist-ssr",
}
_SKIP_NAMES = {
    "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb",
}
_MAX_FILES = 5000
_MAX_FILE_BYTES = 1_500_000

_HTML_PRIORITY = [
    "index.html", "dist/index.html", "build/index.html", "public/index.html",
    "site/index.html", "app/index.html", "src/index.html", "static/index.html",
    "out/index.html",
]
_SOURCE_PRIORITY = [
    "src/App.tsx", "src/App.jsx", "src/App.vue", "src/App.svelte",
    "src/main.tsx", "src/main.jsx", "src/main.js", "src/main.ts",
    "src/index.tsx", "src/index.jsx", "src/index.js", "src/index.ts",
    "app.py", "main.py", "index.js", "index.ts", "server.js", "server.ts",
    "index.html", "README.md",
]
_CODE_EXT = {
    ".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".vue", ".svelte", ".py",
    ".go", ".rs", ".java", ".kt", ".rb", ".php", ".cs", ".c", ".h", ".cpp",
    ".hpp", ".swift", ".css", ".scss", ".sass", ".less", ".html", ".htm",
    ".json", ".yml", ".yaml", ".toml", ".md", ".txt", ".sql", ".sh",
}


def _iter_files(root: Path) -> list[dict]:
    found: list[dict] = []
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        rel_dir = Path(dirpath).relative_to(root)
        if len(rel_dir.parts) > 6:
            dirnames[:] = []
            continue
        dirnames[:] = [
            d for d in dirnames
            if d not in _SKIP_DIRS and not d.startswith(".")
        ]
        for name in filenames:
            if name in _SKIP_NAMES or name.startswith("."):
                continue
            p = Path(dirpath) / name
            try:
                if p.is_symlink():
                    continue
                st = p.stat()
            except OSError:
                continue
            if not p.is_file() or st.st_size > _MAX_FILE_BYTES:
                continue
            rel = (rel_dir / name).as_posix()
            needs_bundle = False
            if name.lower().endswith((".html", ".htm")):
                # A root template that loads TSX/JSX is not previewable until
                # the project is built; rank a built dist/ entry above it.
                try:
                    head = p.read_text(encoding="utf-8", errors="replace")[:8192]
                except OSError:
                    head = ""
                needs_bundle = bool(
                    _BUNDLE_SRC.search(head) or _BUNDLE_DIR.search(head))
            found.append({"path": rel, "name": name, "size": st.st_size,
                          "mtime": st.st_mtime, "needs_bundle": needs_bundle})
            if len(found) >= _MAX_FILES:
                return found
    return found


def _entry_score(item: dict) -> tuple:
    rel = item["path"].lower()
    name = item["name"].lower()
    if rel == "index.html" and item.get("needs_bundle"):
        return (690, -len(rel))
    if rel in _HTML_PRIORITY:
        return (1000 - _HTML_PRIORITY.index(rel), -len(rel))
    if name == "index.html":
        return (800, -len(rel))
    if name in {"index.htm", "default.html"}:
        return (700, -len(rel))
    return (400, -len(rel))


_SOURCE_PRIORITY_LOWER = [p.lower() for p in _SOURCE_PRIORITY]


def _source_score(item: dict) -> tuple:
    rel = item["path"].lower()
    if rel in _SOURCE_PRIORITY_LOWER:
        return (1000 - _SOURCE_PRIORITY_LOWER.index(rel), -len(rel))
    ext = Path(rel).suffix
    score = 100 if ext in _CODE_EXT else 0
    if rel.startswith("src/"):
        score += 60
    if "test" in rel or "spec" in rel or ".min." in rel:
        score -= 240
    if not Path(rel).name.startswith("."):
        score += 10
    return (score, -len(rel))


def _slim(item: dict) -> dict:
    return {"path": item["path"], "name": item["name"], "size": item["size"]}


def output_manifest(workspace: str) -> dict:
    """Return preview entries and source files for a task workspace."""
    root = permissions.check_access(workspace)
    files = _iter_files(root)
    html = [f for f in files if f["name"].lower().endswith((".html", ".htm"))]
    entries = sorted(html, key=_entry_score, reverse=True)[:8]
    sources = sorted(
        [f for f in files if Path(f["path"]).suffix.lower() in _CODE_EXT],
        key=_source_score, reverse=True,
    )[:40]
    updated = max((f["mtime"] for f in files), default=0)
    return {
        "workspace": str(root),
        "entries": [_slim(f) for f in entries],
        "sources": [_slim(f) for f in sources],
        "primary_entry": entries[0]["path"] if entries else None,
        "primary_source": sources[0]["path"] if sources else None,
        "file_count": len(files),
        "updated_at": (datetime.fromtimestamp(updated, tz=timezone.utc).isoformat()
                       if updated else None),
        "empty": not files,
    }
