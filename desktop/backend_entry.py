"""Desktop backend entrypoint.

Electron spawns this module (or the PyInstaller-built executable) and waits for
`/api/health`. It runs the exact same FastAPI app as the CLI/dashboard, but
keeps every writable file inside a per-user data directory so an installed
app never writes into Program Files, /usr, or a read-only .app bundle.
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path


def _bootstrap_path() -> Path:
    """Make `backend` importable both from source and from a frozen build."""
    here = Path(__file__).resolve()
    if getattr(sys, "frozen", False):
        # PyInstaller onedir: the executable lives in dist/neural-web-backend/.
        return Path(getattr(sys, "_MEIPASS", here.parent))
    root = here.parents[1]
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    return root


def main() -> None:
    root = _bootstrap_path()

    parser = argparse.ArgumentParser(description="NEURAL WEB desktop backend")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8555)
    parser.add_argument("--data-dir", default="")
    parser.add_argument("--frontend-dist", default="")
    parser.add_argument("--log-level", default="warning")
    args = parser.parse_args()

    data_dir = Path(
        args.data_dir
        or os.environ.get("NEURAL_WEB_DATA_DIR")
        or (Path.home() / ".neuralweb")
    ).expanduser()
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "logs").mkdir(parents=True, exist_ok=True)
    (data_dir / "exports").mkdir(parents=True, exist_ok=True)
    os.environ["NEURAL_WEB_DATA_DIR"] = str(data_dir)
    os.environ.setdefault("NEURAL_WEB_DESKTOP", "1")
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")

    frontend = Path(
        args.frontend_dist
        or os.environ.get("NEURAL_WEB_FRONTEND_DIST")
        or (root / "frontend" / "dist")
    ).expanduser()
    if frontend.exists():
        os.environ["NEURAL_WEB_FRONTEND_DIST"] = str(frontend)

    # Imported after the environment is prepared: config.py reads it on import.
    import uvicorn

    from backend.app.main import app

    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level=args.log_level,
        access_log=False,
        log_config=None,
    )


if __name__ == "__main__":
    main()
