"""Ship-check tests: the preview pane must get a renderable entry point."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest


class FakeTM:
    stop_requested = False

    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []
        self.stats = {"ai_tokens": 0, "ai_calls": 0}

    def event(self, event_type: str, payload: dict | None = None) -> None:
        self.events.append((event_type, payload or {}))

    def set_step(self, *args, **kwargs) -> None:
        pass


@pytest.fixture()
def workspace(tmp_path: Path):
    from backend.app.computer import permissions
    from backend.app.database.database import init_db

    init_db()
    ws = tmp_path / "site"
    ws.mkdir()
    permissions.authorize_folder(str(ws))
    yield ws
    permissions.revoke_folder(str(ws))


def make_builder(ws: Path):
    from backend.app.agent.team_builder import TeamBuilder

    tm = FakeTM()
    builder = TeamBuilder(7, "build a site", str(ws), tm, models={})
    return builder, tm


def test_ship_check_accepts_static_site(workspace: Path):
    (workspace / "index.html").write_text("<html><body>hi</body></html>")
    builder, tm = make_builder(workspace)

    ship = asyncio.run(builder._ship_check("coding"))

    assert ship["entry"] == "index.html"
    assert ship["build_ok"] is None
    assert ship["empty"] is False
    assert any(name == "team_output" for name, _ in tm.events)


def test_ship_check_builds_bundled_entry(workspace: Path, monkeypatch):
    (workspace / "index.html").write_text(
        '<html><body><div id="root"></div>'
        '<script type="module" src="/src/main.tsx"></script></body></html>')
    (workspace / "package.json").write_text(
        json.dumps({"scripts": {"build": "vite build"}}))
    (workspace / "src").mkdir()
    (workspace / "src" / "main.tsx").write_text("export default 1")
    (workspace / "node_modules").mkdir()

    calls: list[str] = []

    async def fake_execute(command, directory, timeout=0, session_id=""):
        calls.append(command)
        dist = Path(directory) / "dist"
        dist.mkdir(exist_ok=True)
        (dist / "index.html").write_text("<html><body>built</body></html>")
        return {"exit_code": 0, "stdout": "built ok"}

    from backend.app.agent import team_builder

    monkeypatch.setattr(team_builder.terminal_engine, "execute", fake_execute)
    builder, _ = make_builder(workspace)

    ship = asyncio.run(builder._ship_check("coding"))

    assert calls == ["npm run build"]
    assert ship["entry"] == "dist/index.html"
    assert ship["build_ok"] is True


def test_ship_check_reports_failed_build(workspace: Path, monkeypatch):
    (workspace / "index.html").write_text(
        '<html><body><script src="/src/main.js"></script></body></html>')
    (workspace / "package.json").write_text(
        json.dumps({"scripts": {"build": "vite build"}}))
    (workspace / "node_modules").mkdir()

    async def fake_execute(command, directory, timeout=0, session_id=""):
        return {"exit_code": 2, "stdout": "error: bad import"}

    from backend.app.agent import team_builder

    monkeypatch.setattr(team_builder.terminal_engine, "execute", fake_execute)
    builder, tm = make_builder(workspace)

    ship = asyncio.run(builder._ship_check("coding"))

    assert ship["build_ok"] is False
    assert any(name == "warning" for name, _ in tm.events)


def test_ship_check_skips_build_without_dependencies(workspace: Path):
    (workspace / "index.html").write_text(
        '<html><body><script type="module" src="/src/main.tsx"></script></body></html>')
    (workspace / "package.json").write_text(
        json.dumps({"scripts": {"build": "vite build"}}))
    builder, tm = make_builder(workspace)

    ship = asyncio.run(builder._ship_check("coding"))

    assert ship["build_ok"] is None
    assert "dependencies" in ship["reason"]
    assert any("No website preview yet" in str(p.get("text", ""))
               for name, p in tm.events if name == "note")


def test_council_specs_are_distinct(workspace: Path):
    from backend.app.agent.team_builder import TeamBuilder

    builder = TeamBuilder(3, "build", str(workspace), FakeTM(), models={
        "lead": "groq/a", "coding": "groq/a",
        "marketing": "groq/b", "hosting": "groq/c"})

    assert [ref for _, ref in builder._council_specs()] == [
        "groq/a", "groq/b", "groq/c"]


def test_council_block_is_anonymized(workspace: Path):
    from backend.app.agent.team_builder import TeamBuilder

    block = TeamBuilder._council_block([
        {"verdict": "needs_work", "blockers": ["hero image missing"],
         "missing": [], "risks": []},
        {"verdict": "shipped", "blockers": [], "missing": [], "risks": []},
    ])

    assert "hero image missing" in block
    assert "groq" not in block
    assert TeamBuilder._council_block([]) == ""


def test_team_start_request_council_defaults_on():
    from backend.app.api.computer import TeamStartRequest

    req = TeamStartRequest(prompt="build a site", workspace="/tmp/example")

    assert req.council is True
    assert TeamStartRequest(
        prompt="build a site", workspace="/tmp/example", council=False).council is False

