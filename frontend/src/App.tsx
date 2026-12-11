import { useEffect, useState } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import Chat from "./pages/Chat";
import Create from "./pages/Create";
import Dashboard from "./pages/Dashboard";
import Research from "./pages/Research";
import Results from "./pages/Results";
import Sources from "./pages/Sources";
import Models from "./pages/Models";
import History from "./pages/History";
import Agent from "./pages/Agent";
import Team from "./pages/Team";
import Settings from "./pages/Settings";
import { getWorkspace, onWorkspace, shortPath } from "./workspace";
import { desktop, isDesktop } from "./desktop";

const NAV: { section: string; items: { to: string; label: string }[] }[] = [
  {
    section: "Workspace",
    items: [
      { to: "/", label: "Chat" },
      { to: "/create", label: "Create" },
      { to: "/agent", label: "Coding agent" },
      { to: "/team", label: "Project team" },
    ],
  },
  {
    section: "Intelligence",
    items: [
      { to: "/research", label: "Research" },
      { to: "/results", label: "Results" },
      { to: "/sources", label: "Sources" },
      { to: "/dashboard", label: "Overview" },
    ],
  },
  {
    section: "System",
    items: [
      { to: "/models", label: "Models" },
      { to: "/history", label: "History" },
      { to: "/settings", label: "Settings" },
    ],
  },
];

const VERSION = "v3.4.4";
const NAV_KEY = "nw.nav.open.v1";

function TitleBar() {
  if (!isDesktop) return null;
  return (
    <div className="titlebar">
      <div className="titlebar-grip" />
      <div className="titlebar-controls">
        <button
          className="titlebar-btn"
          title="Minimize"
          onClick={() => void desktop?.winMinimize()}
        >
          <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden>
            <line x1="3" y1="7" x2="11" y2="7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <button
          className="titlebar-btn"
          title="Maximize"
          onClick={() => void desktop?.winToggleMaximize()}
        >
          <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden>
            <rect x="3.2" y="3.2" width="7.6" height="7.6" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
        <button
          className="titlebar-btn titlebar-close"
          title="Close"
          onClick={() => void desktop?.winClose()}
        >
          <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden>
            <line x1="3.5" y1="3.5" x2="10.5" y2="10.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            <line x1="10.5" y1="3.5" x2="3.5" y2="10.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const isChat = location.pathname === "/";
  const isTeam = location.pathname === "/team";
  const [ws, setWs] = useState(getWorkspace());
  // The sidebar folds to a slim rail; Ctrl/Cmd+B toggles it (like OpenCode).
  const [navOpen, setNavOpen] = useState(() => {
    try { return localStorage.getItem(NAV_KEY) !== "0"; } catch { return true; }
  });

  useEffect(() => onWorkspace((p) => setWs(p)), []);

  useEffect(() => {
    try { localStorage.setItem(NAV_KEY, navOpen ? "1" : "0"); } catch { /* ignore */ }
  }, [navOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setNavOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Pages can ask the shell to fold the sidebar (e.g. while a team build runs)
  // and the burger / Ctrl+B brings it right back.
  useEffect(() => {
    const onNav = (e: Event) => {
      const detail = (e as CustomEvent<boolean>).detail;
      if (typeof detail === "boolean") setNavOpen(detail);
    };
    window.addEventListener("nw:nav-open", onNav);
    return () => window.removeEventListener("nw:nav-open", onNav);
  }, []);

  // One delegated listener drives the mouse-reactive glow on every glass surface.
  useEffect(() => {
    const SELECTOR =
      ".btn,.panel,.glass,.card-lift,.nav-item,.glass-lift,.workspace-chip,.msg-user,.msg-agent,.msg-error,.app-sidebar,.input";
    let raf = 0;
    let pending: { el: HTMLElement; x: number; y: number } | null = null;

    const flush = () => {
      raf = 0;
      if (!pending) return;
      const { el, x, y } = pending;
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${x - r.left}px`);
      el.style.setProperty("--my", `${y - r.top}px`);
    };

    const onMove = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.(SELECTOR) as HTMLElement | null;
      if (!el) return;
      pending = { el, x: e.clientX, y: e.clientY };
      if (!raf) raf = requestAnimationFrame(flush);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // Pause decorative animations when the window is hidden/minimized.
  useEffect(() => {
    const sync = () =>
      document.documentElement.classList.toggle("app-paused", document.hidden);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  return (
    <div
      className="app-bg"
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100vh",
        minHeight: 0,
        overflow: "hidden",
        background: "var(--bg)",
        color: "var(--text)",
      }}
    >
      <TitleBar />
      <div style={{ display: "flex", flex: 1, minHeight: 0, overflow: "hidden" }}>
      {/* ---------------- sidebar ---------------- */}
      <aside
        className="app-sidebar"
        style={{
          width: navOpen ? 264 : 48,
          flexShrink: 0,
          height: "100%",
          display: "flex",
          flexDirection: "column",
          padding: navOpen ? "16px 12px" : "12px 7px",
          background:
            "linear-gradient(180deg, rgba(255,255,255,0.035), rgba(255,255,255,0) 40%), var(--panel)",
          borderRight: "1px solid var(--border-strong)",
          position: "relative",
          zIndex: 20,
          overflow: "hidden",
          transition: "width 0.2s ease, padding 0.2s ease",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        {navOpen && (
        <button
          className="workspace-chip glass-lift"
          onClick={() => (window.location.href = "/")}
          title={ws || "no folder selected"}
          style={{
            marginTop: 4,
            flex: 1,
            minWidth: 0,
            textAlign: "left",
            padding: "9px 10px",
            color: "var(--text)",
            cursor: "pointer",
          }}
        >
          <div style={{ fontSize: 9.5, letterSpacing: "0.14em", textTransform: "uppercase", color: "var(--faint)" }}>
            Workspace
          </div>
          <div
            className="mono"
            style={{
              marginTop: 3,
              fontSize: 11.5,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              color: ws ? "var(--text)" : "var(--muted)",
            }}
          >
            {ws ? shortPath(ws, 30) : "choose a folder"}
          </div>
        </button>
        )}
        <button
          className="btn"
          onClick={() => setNavOpen((v) => !v)}
          title={navOpen ? "Hide sidebar (Ctrl+B)" : "Show sidebar (Ctrl+B)"}
          aria-label={navOpen ? "Hide sidebar" : "Show sidebar"}
          aria-expanded={navOpen}
          style={{
            marginTop: 4,
            marginLeft: navOpen ? "auto" : "auto",
            width: 34,
            height: 34,
            padding: 0,
            flexShrink: 0,
            display: "grid",
            placeItems: "center",
          }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <path d="M2.5 4h11M2.5 8h11M2.5 12h11" stroke="currentColor"
              strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        </div>

        {navOpen && (
        <>
        {/* nav */}
        <nav style={{ marginTop: 18, flex: 1, display: "flex", flexDirection: "column", gap: 16, overflowY: "auto" }}>
          {NAV.map((group) => (
            <div key={group.section}>
              <div
                style={{
                  marginBottom: 4,
                  padding: "0 10px",
                  fontSize: 9.5,
                  fontWeight: 600,
                  letterSpacing: "0.16em",
                  textTransform: "uppercase",
                  color: "var(--faint)",
                }}
              >
                {group.section}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                {group.items.map((n) => (
                  <NavLink
                    key={n.to}
                    to={n.to}
                    end={n.to === "/"}
                    className="nav-item"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      padding: "7px 10px",
                      borderRadius: 8,
                      fontSize: 13,
                      textDecoration: "none",
                    }}
                  >
                    {n.label}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        {/* footer */}
        <div
          style={{
            marginTop: 12,
            padding: "10px 10px 2px",
            borderTop: "1px solid var(--border)",
            fontSize: 10,
            color: "var(--faint)",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <span
            className="pulse-dot"
            style={{ width: 6, height: 6, borderRadius: 999, background: "var(--accent)", display: "inline-block" }}
          />
          engine ready · {VERSION}
        </div>
        </>
        )}
      </aside>

      {/* ---------------- main ---------------- */}
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, height: "100%", overflow: "hidden" }}>
        {isChat ? (
          <div key={location.pathname} className="page-enter" style={{ height: "100%", minHeight: 0 }}>
            <Chat />
          </div>
        ) : (
          <main
            className="page-enter"
            style={{ flex: 1, minHeight: 0, overflowY: isTeam ? "hidden" : "auto" }}
          >
            <div
              style={{
                padding: isTeam ? "10px 12px 12px" : "24px 32px 48px",
                ...(isTeam ? { height: "100%", display: "flex", flexDirection: "column", minHeight: 0 } : {}),
              }}
            >
              <Routes>
                <Route path="/create" element={<Create />} />
                <Route path="/agent" element={<Agent />} />
                <Route path="/team" element={<Team />} />
                <Route path="/research" element={<Research />} />
                <Route path="/results" element={<Results />} />
                <Route path="/results/:sessionId" element={<Results />} />
                <Route path="/sources" element={<Sources />} />
                <Route path="/models" element={<Models />} />
                <Route path="/history" element={<History />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/dashboard" element={<Dashboard />} />
              </Routes>
            </div>
          </main>
        )}
      </div>
      </div>
    </div>
  );
}
