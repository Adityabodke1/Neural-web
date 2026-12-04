# NEURAL WEB desktop shell

The installable app is a thin **Electron** window around the same FastAPI
engine the CLI and dashboard use. Nothing about the agent changed — the desktop
shell only solves distribution, startup and OS integration.

```
desktop/
├─ electron/
│  ├─ main.cjs        # window, splash, backend lifecycle, menu, IPC
│  └─ preload.cjs     # minimal contextBridge (no Node in the renderer)
├─ build/             # icon + macOS entitlements
├─ scripts/
│  ├─ build_backend.py # PyInstaller sidecar builder
│  └─ make_icon.py     # regenerates icon.png / .ico / .icns
├─ backend_entry.py   # sidecar entrypoint (uvicorn + data dir)
└─ package.json       # electron-builder configuration
```

## How it boots

1. Electron picks a free `127.0.0.1` port.
2. It spawns the bundled `neural-web-backend` sidecar with
   `NEURAL_WEB_DATA_DIR` and `NEURAL_WEB_FRONTEND_DIST`.
3. It polls `/api/health` while a branded splash is shown.
4. When healthy it loads `http://127.0.0.1:<port>` in a native window.
5. Quitting the window stops the sidecar; the backend is also killed if the
   window crashes.

The renderer keeps the same security model as the web dashboard: context
isolation, no Node integration, sandboxed renderer. The only extra capability
is `window.neural` (native folder picker, app info, open data folder, open
external links).

## Build

```bash
# from the repo root
scripts/build-desktop.sh linux   # AppImage + deb
scripts/build-desktop.sh mac     # dmg + zip (on macOS)
scripts/build-desktop.ps1        # exe + portable (on Windows)
```

The script runs:

1. `frontend`: `npm install && npm run build`
2. `desktop/scripts/build_backend.py`: PyInstaller onedir sidecar
3. `electron-builder` for the current OS

Installers land in `desktop/release/`. Cross-compiling installers is not
supported by electron-builder for all targets, so CI uses one runner per OS
(`.github/workflows/desktop.yml`).

Push a tag to build every platform and publish a GitHub release:

```bash
git tag v2.0.0
git push origin v2.0.0
```

The workflow produces Linux x64, macOS arm64/x64 and Windows x64 installers.

## Data & logs

All writable state lives in `~/.neuralweb` (Linux/macOS) or
`%USERPROFILE%\.neuralweb` (Windows):

| Path | Contents |
|---|---|
| `neural_web.db` | SQLite: sessions, models, providers, keys (keyring preferred), audit |
| `exports/` | research exports and screenshots |
| `logs/desktop.log` | Electron + backend stdout/stderr |
| `window-state.json` | last window bounds |
| `conversations.jsonl`, `memory.txt`, `profile.json` | shared with the CLI |

Set `NEURAL_WEB_DATA_DIR` to override the folder (handy for testing).

## Signing / notarization

Unsigned builds work but show OS warnings. To sign:

- **macOS**: set `CSC_LINK` (`.p12` base64 or path), `CSC_KEY_PASSWORD`, and
  optionally `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` for
  notarization. Remove `CSC_IDENTITY_AUTO_DISCOVERY=false` from the workflow.
- **Windows**: set `CSC_LINK` / `CSC_KEY_PASSWORD` (or use Azure Trusted
  Signing). electron-builder picks them up automatically.
- **Linux**: no signing required for AppImage/deb.

## Troubleshooting

- **"UI missing"**: run `cd frontend && npm run build` (or use the build script).
- **"engine did not start"**: open `~/.neuralweb/logs/desktop.log`; the most
  common cause is a missing backend sidecar (run `python
  desktop/scripts/build_backend.py`) or a Python dependency that failed to
  bundle.
- **Window is blank**: confirm `/api/health` responds; the shell only loads the
  URL after a 200.
- **Linux sandbox errors**: the AppImage/deb runs with the normal Chromium
  sandbox. If your distro disables unprivileged user namespaces, launch with
  `--no-sandbox` (not recommended) or enable them.
