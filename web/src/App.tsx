import { useState } from "react";
import { About } from "./components/About";
import { LiveDesk } from "./components/LiveDesk";
import { MarketFeed } from "./components/MarketFeed";
import { Scenarios } from "./components/Scenarios";
import { LESSONS } from "./learn/lessons";
import { levelOf, useProgress } from "./learn/progress";
import { Learn, LessonPage } from "./pages/Learn";
import { CoinPage } from "./pages/Coin";
import { Ops } from "./pages/Ops";
import { Overview } from "./pages/Overview";
import { Icon } from "./ui/Icon";
import type { Backend } from "./types";

type Page = "overview" | "desk" | "feed" | "coin" | "ops" | "learn" | "lesson" | "scenarios" | "about";

const NAV: { section: string; items: { id: Page; label: string; icon: string }[] }[] = [
  { section: "Risk desk", items: [
    { id: "overview", label: "Overview", icon: "overview" },
    { id: "desk", label: "Live signals", icon: "desk" },
    { id: "feed", label: "Market feed", icon: "feed" },
    { id: "ops", label: "Ops", icon: "ops" },
  ] },
  { section: "Learning", items: [
    { id: "learn", label: "Learn", icon: "learn" },
    { id: "scenarios", label: "Scenarios", icon: "scenarios" },
    { id: "about", label: "How it works", icon: "about" },
  ] },
];

const TITLES: Record<Page, string> = {
  overview: "Overview", desk: "Live signals", feed: "Market feed", coin: "Coin deep dive", ops: "Ops", learn: "Learn",
  lesson: "Learn", scenarios: "Scenarios", about: "How it works",
};

export function App() {
  const [page, setPage] = useState<Page>("overview");
  const [arg, setArg] = useState<string | undefined>();
  const [backend, setBackend] = useState<Backend>("gcp");
  const progress = useProgress();
  const lvl = levelOf(progress.xp);
  const lessonsLeft = LESSONS.filter((l) => !progress.lessons[l.id]?.done).length;

  const go = (p: string, a?: string) => {
    setPage(p as Page);
    setArg(a);
    window.scrollTo({ top: 0 });
  };

  const hour = new Date().getHours();
  const greeting = hour < 5 ? "Working late" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark" />PegWatch</div>
        <div className="version">v0.5 · stablecoin risk desk</div>
        {NAV.map((g) => (
          <nav key={g.section} aria-label={g.section}>
            <div className="nav-title">{g.section}</div>
            {g.items.map((it) => (
              <button key={it.id} className={`nav-item${page === it.id || (page === "lesson" && it.id === "learn") || (page === "coin" && it.id === "feed") ? " active" : ""}`}
                      onClick={() => go(it.id)}>
                <Icon name={it.icon} />{it.label}
                {it.id === "learn" && lessonsLeft > 0 && <span className="count">{lessonsLeft}</span>}
              </button>
            ))}
          </nav>
        ))}
        <div className="sidebar-foot">
          <div className="level-card">
            <div className="small muted">Your level</div>
            <div className="lvl">{lvl.name}</div>
            <div className="xpbar"><div style={{ width: `${lvl.pct}%` }} /></div>
            <div className="small muted num">{progress.xp} XP{lvl.next ? ` · ${lvl.toNext} to ${lvl.next}` : ""}</div>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="main-top">
          <div>
            <div className="crumbs">PegWatch / {TITLES[page]}</div>
            <h1 className="greeting">{page === "overview" ? `${greeting}, risk officer` : TITLES[page]}</h1>
            {page === "overview" && <div className="greeting-sub">Here is how the stablecoins in your treasury are holding their peg.</div>}
          </div>
          <div className="backend">
            Data platform
            <div className="seg">
              {(["gcp", "databricks"] as const).map((b) => (
                <button key={b} className={backend === b ? "active" : ""} onClick={() => setBackend(b)}>
                  {b === "gcp" ? "GCP BigQuery" : "Databricks"}
                </button>
              ))}
            </div>
          </div>
        </header>

        <main>
          {page === "overview" && <Overview backend={backend} go={go} />}
          {page === "desk" && <LiveDesk backend={backend} />}
          {page === "feed" && <MarketFeed backend={backend} go={go} />}
          {page === "coin" && arg && <CoinPage key={arg} id={arg} backend={backend} go={go} />}
          {page === "ops" && <Ops />}
          {page === "learn" && <Learn go={go} />}
          {page === "lesson" && arg && <LessonPage id={arg} backend={backend} go={go} />}
          {page === "scenarios" && <Scenarios key={arg ?? "list"} backend={backend} initial={arg} />}
          {page === "about" && <About />}
        </main>

        <footer>
          PegWatch is a portfolio project. The bank, treasury and clients are fictional; market prices are public data.
          Not investment advice.
        </footer>
      </div>
    </div>
  );
}
