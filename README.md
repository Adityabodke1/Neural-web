# NEURAL WEB

**Autonomous AI web research, scraping, extraction & coding-agent platform.**
Created by **ADITYA BODKE** · v3.4.3 · installable desktop app for Ubuntu/Linux, macOS and Windows

NEURAL WEB plans research, searches the web, scrapes pages, extracts structured
data **with per-field provenance**, verifies claims against multiple sources,
and writes a cited report — autonomously, under a zero-trust security model.
It also ships a sandboxed autonomous coding agent that builds real projects
inside folders you explicitly authorize.

Installation link for app : https://github.com/Adityabodke1/Neural-web/releases

---

## Feature overview

| Area | What it does |
|---|---|
| **Research agent** | LLM tool-calling loop: plan → search → scrape → extract → verify → report. Budgeted (pages, records, steps, wall-clock). |
| **Search** | Tavily (with key) + keyless fallback: Bing HTML, DuckDuckGo HTML, Wikipedia API. Results deduplicated and URL-normalized. |
| **Scraping** | Firecrawl (optional) + local `httpx` + optional Playwright (`--js`), BeautifulSoup, Trafilatura. robots.txt respected, per-hop redirect revalidation, size limits, caching, content-hash dedup. |
| **Extraction** | Every field carries `value`, `source_url`, `evidence` snippet, `confidence`, `verification`. Missing fields are `null` — never invented. |
| **Verification** | Cross-checking against other fetched sources; statuses: `verified` / `partial` / `unverified` / `contradicted`. |
| **Source transparency** | `sources`, `sources --record N`, `explain-source --record N --field F` show exactly where every value came from. |
| **Multi-model AI** | 27 built-in providers — Groq, Gemini, OpenAI, OpenRouter, Anthropic, Mistral, DeepSeek, xAI, Perplexity, Together, Cerebras, Fireworks, Ollama, LM Studio, vLLM and more — plus **Add provider** for any OpenAI-compatible or Gemini endpoint at runtime. Keys at runtime — never hardcoded, never sent to the frontend. |
| **Model manager** | Add/import/select/remove/test models, per-task assignment, `--model auto`, always tells you which model was used, never silently switches. |
| **Quotas** | Per-model token usage, bars, provider-reported quotas where available (OpenRouter credits), manual limits clearly labeled. Never invents limits ("Quota unavailable" instead). |
| **Benchmarks** | Reproducible real-model tests scored /10 by mechanical validators. Untested capabilities are reported as *untested* — no fake ratings. |
| **Coding agent** | Inspect → plan → git checkpoint → build with real file/terminal/browser tools → verify → factual summary. 3 permission levels + approval queue. |
| **Project team** | Canvas-only visual coding graph. Right-click to add/delete nodes, double-click to edit each node's prompt and model in place, drag to arrange and connect, then **Run graph**. The default pipeline is Plan → Coding → Marketing + Hosting → Review; any DAG of up to 24 nodes executes for real, with output streaming at the bottom. |
| **Zero trust** | Folder allow-list, OS sandbox (bubblewrap), command policy, SSRF guard, secret redaction, audit log, emergency stop. |
| **Exports** | JSON / CSV / Excel with source-URL, evidence and verification columns. |
| **Memory** | SQLite + semantic search (sentence-transformers if installed, hashing embedder otherwise; FAISS if installed, NumPy otherwise). |
| **Dashboard** | React + Vite + TypeScript + Tailwind dark glassmorphism UI (9 pages) with SSE live progress. |
| **Desktop app** | Real installable app for Ubuntu/Linux, macOS and Windows (Electron window + bundled Python engine, native folder picker, no terminal needed). |

---

## Desktop app — install on Ubuntu, macOS, Windows

NEURAL WEB is also a **real desktop application**, not a browser tab. The
installer ships the UI, the Python engine and the app icon; launching it starts
the local engine on a private `127.0.0.1` port and opens its own window. There
is no terminal to keep open and no `localhost` URL to remember.

Prebuilt installers are produced by GitHub Actions
(`Desktop installers` workflow) and attached to every `v*` release — or
download them from the workflow artifacts.

| OS | Installer | How to install |
|---|---|---|
| Ubuntu / Debian | `neural-web-<ver>-linux-amd64.deb` | `sudo apt install ./neural-web-*.deb` |
| Linux (any distro) | `neural-web-<ver>-linux-x86_64.AppImage` | `chmod +x neural-web-*.AppImage && ./neural-web-*.AppImage` |
| macOS (Apple Silicon) | `neural-web-<ver>-mac-arm64.dmg` | open the `.dmg`, drag **NEURAL WEB** to Applications |
| macOS (Intel) | `neural-web-<ver>-mac-x64.dmg` | same |
| Windows | `neural-web-<ver>-win-x64.exe` | run the installer (NSIS) |

The Linux AppImage and `.deb` create a desktop entry and menu icon. The Windows
installer creates Start-menu and desktop shortcuts. macOS gets a normal
`/Applications` app.

> Unsigned builds: on macOS, right-click the app → **Open** the first time (or
> `xattr -dr com.apple.quarantine "/Applications/NEURAL WEB.app"`). On Windows,
> SmartScreen → **More info** → **Run anyway**. Signed builds are produced
> automatically when the signing secrets are configured in CI.

### Build the installers yourself

```bash
# Linux (AppImage + .deb)
scripts/build-desktop.sh linux

# macOS (run on macOS; .dmg + .zip)
scripts/build-desktop.sh mac

# Windows (run on Windows; NSIS installer + portable .exe)
scripts/build-desktop.ps1
```

Each build compiles the frontend, freezes the Python backend with PyInstaller,
and packages everything with electron-builder. Output: `desktop/release/`.

Run the desktop shell against the source checkout during development:

```bash
scripts/dev-desktop.sh
```

### Connect a model

1. Open **Models** in the sidebar.
2. Paste your provider API key and press **Save & sync**.
3. The app imports the provider's live catalog and selects a default model —
   a verified free model when the provider publishes per-model pricing (for
   example OpenRouter).
4. Open **Chat**: the model picker is now available.

If a key was saved but no models were imported yet, the app syncs automatically
the next time the Models page opens. A live test that fails for lack of credits
still keeps the imported models, so the picker keeps working.

### Add any provider

The Models page ships with these built-ins:

**Groq · Google Gemini · OpenAI · OpenRouter · Cerebras · Together AI ·
Anthropic (Claude) · Mistral · DeepSeek · xAI (Grok) · Perplexity · Fireworks ·
DeepInfra · Hyperbolic · Novita · SambaNova · Nebius · Moonshot (Kimi) ·
Zhipu (GLM) · Alibaba DashScope (Qwen) · NVIDIA NIM · Cohere · Requesty ·
Ollama · LM Studio · vLLM · Custom OpenAI-compatible**

Not listed? Use **Add a provider** at the top of the Models page. Enter an id
(for example `orcarouter`), a display name, the provider's base URL from its
docs (usually ending in `/v1`) and its API key. The app stores the key, imports
the live model catalog and selects a default model. User-added providers can be
removed again (with their models) from the same card.

Local servers (Ollama, LM Studio, vLLM) need no real key — any placeholder such
as `local` works. If a key was accidentally pasted into the Custom provider's
endpoint field, the app detects it on startup, moves it into the key store and
clears the invalid endpoint.

### Build with a project team (multiple models)

Open **Project team** in the sidebar, authorize a workspace, and you get a
canvas-only coding graph — no roster, brief card or task list.

- **Right-click the canvas** to add a Plan, Coding, Marketing, Hosting, Review
  or Task node. Right-click a node to edit, duplicate or delete it.
- **Double-click any node** to edit its title, type, model and prompt in place.
  Leave the model on **Auto** to use the default for that role.
- **Drag a node** to arrange the graph. Drag the circle handle on its right
  edge onto another node to connect them; right-click a wire to delete it.
- **Run graph** executes the graph as a real DAG, one dependency wave at a
  time. Independent nodes run concurrently, while coding nodes run one at a
  time so their tool output stays attributable. The graph is saved in the
  browser, so it survives reloads (up to 24 nodes / 64 wires).

The Plan node holds the project brief; **Run graph** stays disabled until it
has a prompt. The default graph is the proven pipeline: **Plan → Coding →
(Marketing + Hosting) → Review**, and every node can use a different model.

Pick a **speed preset** before starting:

| Preset | Steps | Use it for |
|---|---|---|
| **Fast** | 26 | quick landing pages and small changes |
| **Balanced** | 48 | normal projects |
| **Deep** | 90 | larger builds that need more verification |

The run is real:

1. **Project Manager** returns a concrete plan, milestones and briefs.
2. **Coding** runs the normal sandboxed coding agent, writes files and verifies
   the build with real commands.
3. **Marketing** and **Hosting/DevOps** run **concurrently** after coding —
   marketing writes launch assets (`MARKETING.md`, README pitch, landing copy)
   and hosting adds deployment config (Dockerfile, Netlify/Vercel/GitHub
   Actions, …) with at most one safe build command. Both are restricted to
   launch/deploy paths and never overwrite source files.
4. **Project Manager** reviews the output and writes `TEAM_REPORT.md`.

Every node streams live into the output dock at the bottom; the wires animate
while work flows through them and each node shows its status, model and timing.
Each model call has a hard timeout and the whole run is capped, so a stalled
provider cannot leave the task running forever. If a node fails, the run is
reported honestly instead of being marked complete.

### Where the app stores data

The installed app keeps writable files in a per-user folder so it never writes
inside `/usr`, `Program Files` or a read-only `.app` bundle:

- Linux/macOS: `~/.neuralweb/` · Windows: `%USERPROFILE%\.neuralweb\`
- database: `neural_web.db` · exports: `exports/` · logs: `logs/desktop.log`
- conversations and the companion's memory stay in the same folder, shared
  with the CLI

The older `neural-web app` command still exists: it serves the dashboard and
opens it in a Chromium app window if you prefer not to install anything.

---

## Install (Ubuntu)

```bash
cd Neural-web

# Python venv (Python 3.10+)
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt

# Frontend (optional — only for the dashboard)
cd frontend
npm install
npm run build        # outputs dist/, served by the API at http://localhost:8000
cd ..
```

Optional extras:

```bash
.venv/bin/pip install playwright sentence-transformers faiss-cpu
.venv/bin/playwright install chromium   # for --js scraping & browser agent
sudo apt install bubblewrap              # full OS-level sandbox isolation
```

Without bubblewrap the sandbox reports **DEGRADED** mode and refuses
system-modifying commands (reported loudly, never silently).

---

## Configure

```bash
cp .env.example .env
nano .env
```

Keys are read from `.env` **or** added at runtime (`neural-web api add groq`,
or the dashboard Providers page). At runtime keys go to the OS keyring when
available, otherwise the SQLite DB with `0600` permissions. Keys are masked in
every interface and redacted from logs/audit trails. **Never commit `.env`.**

> ⚠️ If you ever shared a key in chat or screenshots, **rotate it** at the
> provider console before first use.

---

## Run

```bash
# CLI (interactive shell with autocomplete when run without arguments)
.venv/bin/python -m backend.cli.main          # or: bin/neural-web

# API + dashboard
.venv/bin/uvicorn backend.app.main:app --port 8000
# → http://localhost:8000            (serves the built dashboard)
# → http://localhost:8000/docs       (OpenAPI)

# Dashboard dev mode (hot reload, proxies /api to :8000)
cd frontend && npm run dev
```

### Example

```bash
 research "What is the capital of Australia and name one major landmark there" \
    --depth quick --max-pages 3
```

Live output streams every step — search queries, scraped pages, extracted
records, verification results — then prints a records table, token usage
(real, per model) and the cited report:

```text
[MODEL] groq/openai/gpt-oss-120b (provider: groq)
[NEURAL WEB] Starting research...
» searching   generating search queries
[SEARCH] capital of Australia official name → 5 new results
» scraping    scraping https://en.wikipedia.org/wiki/Canberra
[REC] Canberra  #1
[VERIFY] record #1 → verified
[RESULTS] records: 1  verified/partial: 1  pages scraped: 2
```

Other commands:

```bash
 scrape https://www.python.org/about/ --save
 crawl https://www.python.org/ --depth 2 --max-pages 8
 extract "https://example.com" "name,description,website"
 compare https://a.com https://b.com --aspect "pricing"
 monitor https://example.com            # change detection (rerun to diff)
 sources --last                          # every source behind a session
 explain-source --record 1 --field name  # per-field provenance
 export --format xlsx                    # Excel with source columns
 ask "which sources mentioned X?"        # chat with research memory
 api add groq                             # add an API key (hidden prompt, auto-tested)
 api                                      # list keys (masked) & storage
 api test                                 # test every configured provider
 api remove cerebras                      # remove a stored key
 models add --provider groq --model-id openai/gpt-oss-120b --select
 usage --all                             # quota bars per model
 benchmarks --run groq/openai/gpt-oss-120b
 permissions --add-folder ~/Projects     # authorize coding-agent workspace
 coding "build a todo app" --workspace ~/Projects
 config --emergency-stop                 # kill everything, disable subsystems
 status
```

Environment variables (all optional except one AI key):
`GROQ_API_KEY`, `GROQ_MODEL=openai/gpt-oss-120b`, `GROQ_FALLBACK_MODEL=openai/gpt-oss-20b`,
`GROQ_BASE_URL`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`,
`CEREBRAS_API_KEY`, `TOGETHER_API_KEY`, `CUSTOM_*`, `TAVILY_API_KEY`,
`FIRECRAWL_API_KEY`, `DATABASE_URL`, `USER_AGENT`.

---

## Usage guide — step by step

### 1. Get a free API key (one is enough to start)

Create a free key at [console.groq.com/keys](https://console.groq.com/keys) (Groq's
free tier is genuinely zero-cost). Then either put it in `.env` (`GROQ_API_KEY=…`)
or add it at runtime — keys are stored in the OS keyring when available, DB with
a plaintext warning otherwise, and are **never** printed or exposed:

```bash
 api add groq        # paste the key (hidden) → auto-tested → models imported
```

The flow tests the key for real, imports the provider's model catalog
automatically, and activates a working model — no manual model setup needed.

### 2. Chat with the AI (Claude Code style)

```bash
 chat        # type anything — answers like ChatGPT
```

Inside chat (and inside the interactive shell):

| Command | What it does |
|---|---|
| (just type a question) | plain answer, no commands involved |
| `/model` | list configured models, pick one (fuzzy match works) |
| `/model add <provider> <model-id>` | add a model to the routing chain |
| `/api` | key status (masked) · `/api <provider>` add a key |
| `/workspace` | list authorized agent workspaces |
| `/workspace ~/Projects/mysite` | create + authorize a workspace and select it |
| `/clear` | reset conversation memory |
| `exit` | leave |

The same works from the interactive shell (`neural-web` with no arguments) —
plain questions get plain answers, and slash commands work there too.

### 3. Show only FREE models

```bash
 models --free
```

Lists **only models with verified zero-cost API usage**: OpenRouter models whose
published pricing is `0/0`, plus the catalogs of providers with documented free
tiers (Groq, Gemini, Cerebras). Paid models, trial-credit models and anything
with unknown pricing are **hidden**. Refreshed live from provider APIs on every
call. Badges in the dashboard show the same FREE status.

### 4. Autonomous coding agent (the Claude Code part)

Authorize a folder once — that folder becomes the agent's sandbox boundary:

```bash
 permissions --add-folder ~/Projects/mywebsite
```

Then either run it directly:

```bash
 coding "build a responsive portfolio site with dark mode" \
    --workspace ~/Projects/mywebsite
```

…or just **say it in chat** — build/fix/save sentences are routed to the real
agent automatically:

```text
you ❯ build a simple responsive website with HTML and CSS
agent workspace: /home/you/Projects/mywebsite
⏺ inspecting workspace
⏺ Writing index.html
⏺ Writing styles.css
⏺ Running python3 -m http.server 8080   … verifies the page actually loads
⏺ complete
```

What the agent really does (no simulation):
- **Real filesystem tools** — read, write, edit (targeted, preserves the rest of
  the file), create/delete/move/copy, list, search with content grep
- **Real terminal** — `pip`/`npm install`, builds, tests, dev servers; captures
  stdout/stderr/exit codes; long-running servers are startable and stoppable
- **Sandbox** — every command runs inside bubblewrap with only the authorized
  folder writable, private `/tmp`, secrets filtered from the environment;
  path traversal and symlink escapes are rejected
- **Self-correcting loop** — inspects → plans → acts → observes → fixes →
  verifies → reports; asks only for destructive/outside-workspace operations

Safety: never authorizes anything beyond its folder; `sudo` and system paths are
blocked; every operation is written to an audit log (`neural-web permissions --audit 20`).

### 5. Agentic voice mode — talk to her, she acts on your computer

```bash
 voice                # conversation mode: keep talking until you say 'bye'
 voice --once         # single command, then exit
 voice --text "open brave and search wireless earbuds on amazon and give the lowest price in amazon"
 memory               # what she remembers about you (memory.txt)
 memory --forget exam # make her forget something
```

You can also use `/voice` and `/memory` inside `chat`. **She converses**:
after every reply she listens again — leave only when YOU say **"bye"**
(or Ctrl+C). She remembers you in a plain human-readable file
(`~/.neuralweb/memory.txt`): who you are, what you like, exams and plans,
and what you did together today and yesterday — and her personality
reflects it: warm, playful, a little flirty, matching your vibe.

The voice agent really operates the computer: it **opens desktop apps on
screen** (Brave, Files, Calculator… — whitelist-only, audited), searches
the web, scrapes pages, extracts the data (e.g. the lowest Amazon price)
and **speaks the answer back in an expressive girl voice**. Voice stack:
**Gemini native audio** (the Gemini Live family — activates automatically
when you add a Gemini key with `neural-web api add gemini`), falling back
to Microsoft Edge neural voices (free, no key). The reply's *mood* shapes
the delivery: happy news is bouncier, apologies are softer. Pick a voice:

```bash
 voice --list-voices          # hear previews, list presets
 voice --voice auto           # best available (default)
 voice --voice gemini-leda    # Gemini native girl voice
 voice --voice neerja         # en-IN expressive girl
 voice --hindi                # हिंदी mode — Hindi STT, Hindi replies, Hindi voice
 voice --language en-IN       # STT accent (saved)
```

**Hindi mode**: speak Hindi, she replies in natural conversational Hindi
(Devanagari) with the `swara` Hindi girl voice, and understands Hindi exit
words too ("बाय", "अलविदा", "बंद करो"). Hinglish works everywhere.

**Want the voice to sound like Gemini Live?** Add a Gemini key once —
`neural-web api add gemini` — she automatically upgrades to Gemini's
native audio voice (the most human-sounding available, with real emotion);
it speaks Hindi too. Without it she uses the free Edge neural voices.

Speech-to-text uses the free Google Web Speech API — no API key needed.
Recordings are auto-trimmed (leading/trailing silence cut), normalized for
reliable recognition, auto-stop when you finish speaking, and retry in the
other language (Hindi↔English) if the first pass hears nothing.

### 6. Research, scrape, extract

See the commands listed above (`research`, `scrape`, `crawl`, `extract`,
`compare`, `monitor`, `sources`, `explain-source`, `export`, `ask`).
Every extracted record carries per-field provenance you can inspect.

### 7. Watch your costs

```bash
 usage --all     # real token counts per model, quota bars
 status          # models, providers, sandbox state, history
```

---

## Security model (zero trust)

```
USER AUTHORIZATION → PERMISSION VALIDATION → SANDBOX VALIDATION
→ TOOL VALIDATION → EXECUTION → RESULT VERIFICATION → AUDIT LOG
```

- **Folders**: deny by default; authorizing `/a` never grants `/a/../b`;
  protected paths (`/etc`, `/boot`, `~/.ssh`, …) can never be authorized.
- **OS sandbox**: bubblewrap namespace (`--unshare-all`, workspace-only writable
  binds, tmpfs `/tmp`, rlimits). Degraded mode refuses system-modifying commands
  and says so. No sudo/root/UAC elevation, ever.
- **Filesystem**: canonicalize → revalidate → atomic write; symlink-escape,
  traversal, malicious-filename and bulk-deletion protection; TOCTOU re-checks.
- **Network**: SSRF guard (private/loopback/link-local blocked, DNS-resolution
  rechecked, every redirect hop revalidated), scheme allow-list, size/time caps.
- **Prompt injection**: external content is DATA. Website text cannot change
  permissions; tool args are validated in Python; the LLM never sets its own
  permission level.
- **Secrets**: OS keyring → DB fallback (0600); masked UI, redacted logs.
- **Kill switches**: global stop, terminal/browser/network toggles, folder
  revocation takes effect immediately, full audit trail.

**Automated security tests**: `backend/tests/test_security.py` — 17/17 passing
(unauthorized access, traversal, symlink escape, SSRF, DNS-rebinding,
dangerous commands, secret masking, revocation, injection boundaries).

### Honest limitations

- **No bypass policy**: Wikipedia enforces its robot policy (403 for article
  pages with our UA) and Cloudflare-protected sites (e.g. britannica.com) issue
  JS challenges. NEURAL WEB **respects both** and does not bypass them. When a
  page is blocked, the agent falls back to the stored search-engine snippet as
  clearly-labeled *lower-confidence* evidence, or finds an accessible source.
- **Degraded sandbox**: without bubblewrap, commands run unsandboxed except
  for the policy layer; this mode is reported and refuses system-modifying
  commands. Install bubblewrap for real isolation.
- **Bing/DuckDuckGo keyless scraping** can change or rate-limit at any time;
  Tavily (free tier) is the robust path.
- **Free-tier Groq rate limits** cause backoff/fallback delays on busy runs
  (the fallback model `openai/gpt-oss-20b` absorbs them).
- **Quota numbers** are only what providers report or you configure manually —
  anything else displays "Quota unavailable".
- Windows/macOS sandbox backends are best-effort (Job Objects / sandbox-exec);
  Linux + bubblewrap is the reference implementation.

---

## Tests

```bash
.venv/bin/python -m pytest backend/tests/test_security.py -v   # 17 tests
.venv/bin/python -m pytest backend/tests/test_pipeline.py -v   # 10 tests (network)
```

Project layout: `backend/app/{ai,agent,api,benchmarks,computer,database,exports,memory,providers,quotas,scraping,search}`, `backend/cli/`, `frontend/src/`, `desktop/` (Electron shell + installers), `bin/neural-web`.

**NEURAL WEB** — created by **ADITYA BODKE**.
