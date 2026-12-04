#!/usr/bin/env python3
"""Build the NEURAL WEB Python backend as a standalone desktop sidecar.

Run with the project virtualenv:

    .venv/bin/python desktop/scripts/build_backend.py

Output: desktop/dist-backend/neural-web-backend/  (onedir)
The Electron packaging step copies that folder into the app's resources.
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DESKTOP = ROOT / "desktop"
ENTRY = DESKTOP / "backend_entry.py"
OUT = DESKTOP / "dist-backend"
WORK = DESKTOP / "build-backend"

HIDDEN = [
    "backend.app.main",
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.wsproto_impl",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "trafilatura.metadata",
    "trafilatura.core",
    "email.mime.text",
    "email.mime.multipart",
    "pypdf",
    "backend.app.media.api",
    "backend.app.media.service",
]

KEYRING_BACKENDS = [
    "keyring.backends.SecretService",
    "keyring.backends.libsecret",
    "keyring.backends.kwallet",
    "keyring.backends.Windows",
    "keyring.backends.macOS",
    "keyring.backends.fail",
    "keyring.backends.chainer",
]

EXCLUDES = [
    "pytest",
    "_pytest",
    "playwright",
    "sentence_transformers",
    "faiss",
    "torch",
    "torchvision",
    "transformers",
    "matplotlib",
    "IPython",
    "tkinter",
    "PyQt5",
    "PyQt6",
    "PySide2",
    "PySide6",
]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--clean", action="store_true", default=True)
    args = ap.parse_args()

    if not ENTRY.exists():
        print(f"missing entrypoint: {ENTRY}", file=sys.stderr)
        return 2

    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    try:
        import PyInstaller.__main__  # noqa: F401
    except ImportError:
        print("PyInstaller is not installed. Run: python -m pip install pyinstaller",
              file=sys.stderr)
        return 2

    if args.clean:
        for p in (OUT, WORK):
            shutil.rmtree(p, ignore_errors=True)
    OUT.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)

    cmd = [
        str(ENTRY),
        "--name", "neural-web-backend",
        "--onedir",
        "--noconfirm",
        "--clean",
        "--noupx",
        "--distpath", str(OUT),
        "--workpath", str(WORK),
        "--specpath", str(WORK),
        "--paths", str(ROOT),
        "--paths", str(DESKTOP),
        "--collect-submodules", "uvicorn",
        "--collect-data", "certifi",
        "--collect-data", "trafilatura",
        "--log-level", "WARN",
    ]
    try:
        import keyring  # noqa: F401
        cmd += ["--collect-submodules", "keyring"]
        for mod in KEYRING_BACKENDS:
            cmd += ["--hidden-import", mod]
    except ImportError:
        print("keyring not installed — the app will fall back to its DB secret store")
    for mod in HIDDEN:
        cmd += ["--hidden-import", mod]
    for mod in EXCLUDES:
        cmd += ["--exclude-module", mod]

    print("PyInstaller:", " ".join(cmd[:8]), "…")
    import PyInstaller.__main__ as pyi
    pyi.run(cmd)

    exe = OUT / "neural-web-backend" / (
        "neural-web-backend.exe" if os.name == "nt" else "neural-web-backend"
    )
    if not exe.exists():
        print(f"build failed: {exe} was not produced", file=sys.stderr)
        return 1
    print(f"\nbackend sidecar ready: {exe}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
