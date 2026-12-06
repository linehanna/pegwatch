import { useState } from "react";
import { About } from "./components/About";
import { LiveDesk } from "./components/LiveDesk";
import { Scenarios } from "./components/Scenarios";
import type { Backend } from "./types";

type Tab = "live" | "scenarios" | "about";

export function App() {
  const [tab, setTab] = useState<Tab>("live");
  const [backend, setBackend] = useState<Backend>("gcp");

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="brand-mark" />PegWatch<small>stablecoin risk desk</small></div>
        <nav className="tabs">
          {([["live", "Live desk"], ["scenarios", "Scenarios"], ["about", "How it works"]] as const).map(([id, label]) => (
            <button key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{label}</button>
          ))}
        </nav>
        <span className="spacer" />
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
        {tab === "live" && <LiveDesk backend={backend} />}
        {tab === "scenarios" && <Scenarios backend={backend} />}
        {tab === "about" && <About />}
      </main>

      <footer>
        PegWatch is a portfolio project. The bank, treasury and clients are fictional; market prices are public data.
        Not investment advice.
      </footer>
    </div>
  );
}
