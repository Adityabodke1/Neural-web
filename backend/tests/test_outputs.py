"""Output discovery tests for the Team page preview/code panes."""
from __future__ import annotations

from pathlib import Path

import pytest


@pytest.fixture()
def workspace(tmp_path: Path):
    from backend.app.computer import permissions
    from backend.app.database.database import init_db

    init_db()
    ws = tmp_path / "site"
    ws.mkdir()
    (ws / "index.html").write_text("<html><head></head><body>hi</body></html>")
    (ws / "style.css").write_text("body { color: white; }")
    (ws / "app.js").write_text("console.log('ready')")
    (ws / "README.md").write_text("# demo")
    (ws / ".env").write_text("SECRET=top-secret")
    tiny = ws / "node_modules" / "pkg"
    tiny.mkdir(parents=True)
    (tiny / "index.js").write_text("module.exports = 1")
    permissions.authorize_folder(str(ws))
    yield ws
    permissions.revoke_folder(str(ws))


def test_manifest_finds_entry_and_sources(workspace: Path):
    from backend.app.computer.outputs import output_manifest

    data = output_manifest(str(workspace))
    paths = [f["path"] for f in data["sources"]]
    assert data["primary_entry"] == "index.html"
    assert data["entries"][0]["path"] == "index.html"
    assert "app.js" in paths
    assert "style.css" in paths
    assert data["file_count"] == 4
    assert data["empty"] is False


def test_manifest_skips_hidden_and_dependency_folders(workspace: Path):
    from backend.app.computer.outputs import output_manifest

    data = output_manifest(str(workspace))
    paths = [f["path"] for f in data["sources"]]
    assert all(not p.startswith(".") for p in paths)
    assert not any("node_modules" in p for p in paths)


def test_manifest_empty_workspace(tmp_path: Path):
    from backend.app.computer import permissions
    from backend.app.computer.outputs import output_manifest
    from backend.app.database.database import init_db

    init_db()
    empty = tmp_path / "empty"
    empty.mkdir()
    permissions.authorize_folder(str(empty))
    try:
        data = output_manifest(str(empty))
    finally:
        permissions.revoke_folder(str(empty))
    assert data["empty"] is True
    assert data["primary_entry"] is None
    assert data["primary_source"] is None


def test_preview_html_rewrites_root_absolute_assets(workspace: Path):
    from backend.app.api.computer import _rewrite_preview_html

    (workspace / "assets").mkdir()
    (workspace / "assets" / "app.js").write_text("1")
    html = '<html><head><link href="/assets/app.js"></head><body></body></html>'
    out = _rewrite_preview_html(html, 7, "index.html", workspace.resolve())
    assert '<base href="/api/computer/tasks/7/preview/">' in out
    assert 'href="/api/computer/tasks/7/preview/assets/app.js"' in out
