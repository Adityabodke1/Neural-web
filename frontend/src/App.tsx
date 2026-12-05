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
import Settings from "./pages/Settings";
import { Logo } from "./components/Logo";
import { getWorkspace, onWorkspace, shortPath } from "./workspace";

const NAV: { section: string; items: { to: string; label: string }[] }[] = [
  {
    section: "Workspace",
    items: [
      { to: "/", label: "Chat" },
      { to: "/create", label: "Create" },
      { to: "/agent", label: "Coding agent" },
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

const VERSION = "v3.0.0";

export default function App() {
  const location = useLocation();
  const isChat = location.pathname === "/";
  const [ws, setWs] = useState(getWorkspace());

  useEffect(() => onWorkspace((p) => setWs(p)), []);

  return (
    <div
      className="app-bg"
      style={{
        display: "flex",
        width: "100%",
        height: "100vh",
        minHeight: 0,
        overflow: "hidden",
        background: "var(--bg)",
        color: "var(--text)",
      }}
    >
      {/* ---------------- sidebar ---------------- */}
      <aside
        style={{
          width: 264,
          flexShrink: 0,
          height: "100%",
          display: "flex",
          flexDirection: "column",
          padding: "16px 12px",
          background:
            "linear-gradient(180deg, rgba(255,255,255,0.035), rgba(255,255,255,0) 40%), var(--panel)",
          borderRight: "1px solid var(--border-strong)",
          position: "relative",
          zIndex: 20,
        }}
      >
        {/* brand */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 8px" }}>
          <Logo size={34} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.01em" }}>
              NEURAL WEB
            </div>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                marginTop: 3,
                fontSize: 10,
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                color: "var(--faint)",
              }}
            >
              <span
                className="pulse-dot"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: "var(--ok)",
                  display: "inline-block",
                }}
              />
              {VERSION} · local
            </div>
          </div>
        </div>

        {/* workspace */}
        <button
          className="glass-hover"
          onClick={() => (window.location.href = "/")}
          title={ws || "no folder selected"}
          style={{
            marginTop: 18,
            width: "100%",
            textAlign: "left",
            border: "1px solid var(--border)",
            background: "var(--panel-2)",
            borderRadius: 10,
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
                    style={({ isActive }) => ({
                      display: "flex",
                      alignItems: "center",
                      padding: "7px 10px",
                      borderRadius: 8,
                      fontSize: 13,
                      textDecoration: "none",
                      background: isActive ? "var(--panel-3)" : "transparent",
                      color: isActive ? "var(--text)" : "var(--muted)",
                      fontWeight: isActive ? 600 : 400,
                    })}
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
          engine ready · free-tier friendly
        </div>
      </aside>

      {/* ---------------- main ---------------- */}
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, height: "100%", overflow: "hidden" }}>
        {isChat ? (
          <div key={location.pathname} className="page-enter" style={{ height: "100%", minHeight: 0 }}>
            <Chat />
          </div>
        ) : (
          <main className="page-enter" style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            <div style={{ padding: "24px 32px 48px" }}>
              <Routes>
                <Route path="/create" element={<Create />} />
                <Route path="/agent" element={<Agent />} />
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
  );
}
