// Lesson content. Text supports **bold**. Widgets render live data from the selected platform.

export type Widget = "market-top" | "peg-slider" | "svb-chart" | "index-features" | "mica-assets" | "compare" | "medallion";

export type Section =
  | { kind: "text"; heading?: string; body: string[] }
  | { kind: "callout"; tone: "tip" | "warn" | "fact"; body: string }
  | { kind: "widget"; widget: Widget; caption: string };

export interface Question {
  q: string;
  options: string[];
  answer: number;
  why: string;
}

export interface Lesson {
  id: string;
  module: number;
  title: string;
  minutes: number;
  summary: string;
  sections: Section[];
  quiz: Question[];
  mission?: { scenarioId: string; goal: string };
}

export const LESSONS: Lesson[] = [
  {
    id: "peg",
    module: 1,
    title: "What is a peg?",
    minutes: 4,
    summary: "Stablecoins promise one dollar or one euro. Basis points measure how well they keep that promise.",
    sections: [
      {
        kind: "text",
        body: [
          "A **stablecoin** is a crypto token designed to be worth exactly one unit of a currency, such as 1 US dollar (USDT, USDC) or 1 euro (EURC). That promise is the **peg**.",
          "The issuer keeps reserves (cash, bank deposits, short-term government bonds) and lets approved customers **redeem** coins for real money. Redemption is what pulls the market price back towards 1.00.",
          "In practice a stablecoin trades a little above or below its peg all the time. Risk teams measure that gap in **basis points (bps)**: 1 bp = 0.01%. A price of 0.9993 is **−7 bps**.",
        ],
      },
      { kind: "widget", widget: "market-top", caption: "Live: the largest stablecoins right now and their distance from the peg." },
      {
        kind: "callout",
        tone: "fact",
        body: "EUR coins are measured against €1, not $1. PegWatch converts with the Riksbank EUR/USD rate from its own gold layer.",
      },
    ],
    quiz: [
      { q: "A dollar stablecoin trades at 0.9985. How far is it from the peg?", options: ["−1.5 bps", "−15 bps", "−0.15 bps", "−150 bps"], answer: 1, why: "0.9985 − 1 = −0.0015 = −0.15% = −15 bps." },
      { q: "What normally pulls a stablecoin back to its peg?", options: ["Social media", "Redemption against reserves", "Mining", "Central bank intervention"], answer: 1, why: "If coins can be redeemed for exactly 1 unit, buying below the peg and redeeming is profitable, which closes the gap." },
      { q: "Why is EURC measured against €1 and not $1?", options: ["Euros are more stable", "It is pegged to the euro", "Dollars are not allowed in the EU", "Coinbase requires it"], answer: 1, why: "EURC is a euro stablecoin; its price in dollars moves with EUR/USD, which is not a depeg." },
    ],
  },
  {
    id: "rule",
    module: 2,
    title: "Measuring a depeg: the rule",
    minutes: 4,
    summary: "A simple, explainable rule watches the level: 25 bps is off-peg, 50 bps is a depeg.",
    sections: [
      {
        kind: "text",
        body: [
          "PegWatch's first line of defence is a **rule**: if the deviation is at least **25 bps**, the coin is **off peg** (medium alert); at **50 bps** it is a **depeg** (high alert).",
          "One bad price from a data provider must not trigger an alarm. So the rule uses a **confirmed deviation**: two consecutive price points, at most 10 minutes apart, must both be off-peg, and the smaller of the two counts.",
        ],
      },
      { kind: "widget", widget: "peg-slider", caption: "Try it: move the price and see what the rule says." },
      {
        kind: "callout",
        tone: "warn",
        body: "Rules are explainable and auditable, which banks value. Their weakness: they only react once the level is already reached.",
      },
    ],
    quiz: [
      { q: "A coin is at −32 bps (confirmed). What does the rule say?", options: ["Normal", "Off peg", "Depeg", "Early warning"], answer: 1, why: "≥ 25 bps but < 50 bps is off peg." },
      { q: "Why does PegWatch require two consecutive off-peg prices?", options: ["To save compute", "To ignore single bad prints from a data provider", "Because regulators require two", "To smooth volatility"], answer: 1, why: "On 3 Dec 2026 a single CoinGecko point showed USDC at −28 bps; the confirmed deviation ignores it." },
    ],
  },
  {
    id: "index",
    module: 3,
    title: "Early warning: the stress index",
    minutes: 6,
    summary: "The index watches the build-up: seven stress signals compared with a calm 2022 baseline.",
    sections: [
      {
        kind: "text",
        body: [
          "Crises rarely start at 50 bps. Before SVB, DAI was only 13 bps off, but the hour's price range, volatility and trading volume were already unusual.",
          "The **stress index** averages **seven standardised signals**: each is compared with its mean in 2022 and divided by its standard deviation, so 0 means \"a normal hour\" and 3 means \"far outside normal\".",
          "The alarm threshold (1.60) is the 99th percentile of calm 2022 hours: on normal days it fires at most about 1% of the time.",
        ],
      },
      { kind: "widget", widget: "index-features", caption: "The seven signals and what they capture." },
      { kind: "widget", widget: "svb-chart", caption: "SVB, March 2023: deviation (top) and stress index (bottom). Purple bars are warnings." },
      {
        kind: "callout",
        tone: "fact",
        body: "A fitted logistic regression was tried first and rejected: with only 16 depeg hours in 2022 it overfitted, and its result depended on hidden optimiser defaults. A transparent index generalised better.",
      },
    ],
    quiz: [
      { q: "What does a stress-index score of 0 mean?", options: ["The coin has depegged", "A completely normal hour by 2022 standards", "No data", "Exactly at the threshold"], answer: 1, why: "Each signal is standardised against 2022, so 0 is an average hour." },
      { q: "How many hours before DAI crossed 50 bps did the index warn during SVB?", options: ["None", "About 3 hours", "3 days", "It never warned"], answer: 1, why: "It fired at 00:00 UTC on Saturday 11 March; DAI crossed 50 bps around 03:00." },
      { q: "Why was the threshold set on 2022 data only?", options: ["2023 data was missing", "Tuning it on the 2023 test data would be cheating", "2022 had more depegs", "BigQuery requires it"], answer: 1, why: "Choosing settings on the data you evaluate on leaks the answer, a classic model-validation mistake." },
    ],
  },
  {
    id: "risk-desk",
    module: 4,
    title: "The risk desk: limits before profit",
    minutes: 5,
    summary: "A treasury is judged on staying inside its risk limit first and on cost second.",
    sections: [
      {
        kind: "text",
        body: [
          "A bank's board sets a **risk appetite**. For PegWatch's fictional treasury it is simple: the 10 million coins may never be more than **100 bps (1%)** under water.",
          "Selling is not free: a **5 bps** spread plus slippage that grows with the deviation. When a coin is 300 bps off, everyone is selling and liquidity is thin.",
          "Holding through a crash that later recovers can end flat, but it still **breaches the limit**. Profit from a breach is a bet the bank never agreed to.",
        ],
      },
      { kind: "callout", tone: "tip", body: "Act on the build-up, not the crash: early exits are cheap; exits at the bottom lock in losses." },
    ],
    quiz: [
      { q: "You held through SVB, were 1,100 bps under water, and ended flat. How is that judged?", options: ["Perfect", "A breach of the risk limit", "Within appetite", "Profitable"], answer: 1, why: "The limit applies all the time, not only at the end." },
      { q: "Why does exiting during a crash cost more?", options: ["Higher taxes", "Slippage grows when liquidity disappears", "Exchanges close", "Coins are locked"], answer: 1, why: "In stress, buyers vanish and prices gap, so each sale moves the price against you." },
    ],
    mission: { scenarioId: "svb-2023", goal: "Get grade A in the SVB weekend: stay within the limit at a small cost." },
  },
  {
    id: "mica",
    module: 5,
    title: "Regulation: MiCA in the EU",
    minutes: 5,
    summary: "Who may issue and offer stablecoins in Europe, and why banks check the register.",
    sections: [
      {
        kind: "text",
        body: [
          "The EU's **Markets in Crypto-Assets Regulation (MiCA)** sets rules for crypto in Europe. Its stablecoin rules have applied since **30 June 2024**, the rest since **30 December 2024**.",
          "A stablecoin tied to one official currency is an **e-money token (EMT)**. Its issuer must be an authorised **credit institution** or **e-money institution** and must offer redemption at par.",
          "Firms that trade or hold crypto for customers are **crypto-asset service providers (CASPs)** and need authorisation too. ESMA publishes registers of both, and PegWatch downloads them weekly.",
        ],
      },
      { kind: "widget", widget: "mica-assets", caption: "Live: MiCA status of the tracked assets, from ESMA's register in the gold layer." },
      {
        kind: "callout",
        tone: "warn",
        body: "In the game's synthetic payments, a stablecoin payment through a non-authorised provider raises a MICA_BREACH alert. A bank cannot route client money that way.",
      },
    ],
    quiz: [
      { q: "A token pegged to the euro is, under MiCA, an…", options: ["Asset-referenced token", "E-money token", "Utility token", "NFT"], answer: 1, why: "A token referencing one official currency is an EMT." },
      { q: "Who may issue an e-money token in the EU?", options: ["Anyone with a website", "Authorised credit or e-money institutions", "Only central banks", "Crypto exchanges"], answer: 1, why: "MiCA limits EMT issuance to authorised credit institutions and e-money institutions." },
    ],
  },
  {
    id: "platforms",
    module: 6,
    title: "Two platforms, one answer",
    minutes: 5,
    summary: "The same pipeline on Google Cloud and Databricks, and how to prove they agree.",
    sections: [
      {
        kind: "text",
        body: [
          "PegWatch runs its whole pipeline twice: on **Google Cloud** (Cloud Run, BigQuery) and on **Databricks** (jobs, Delta, MLflow). Both follow the **medallion** pattern.",
          "A shared **gold contract** (one YAML file) generates the table definitions for both, so the API can ask either platform the same SQL and expect the same answer.",
          "When the answers differ, the API classifies why: **timing** (they refreshed at different hours), **result** (a real difference) or **missing**.",
        ],
      },
      { kind: "widget", widget: "medallion", caption: "Bronze, silver, gold: raw data in, trusted tables out." },
      { kind: "widget", widget: "compare", caption: "Live: ask both platforms right now." },
      {
        kind: "callout",
        tone: "fact",
        body: "Lessons learned: the same 'no regularisation' setting gave different models on the two platforms, because BigQuery ML stopped after 2 iterations by default. Platform defaults decide results, so set them explicitly.",
      },
    ],
    quiz: [
      { q: "What does the gold layer hold?", options: ["Raw API responses", "Cleaned, business-ready tables", "Logs", "Secrets"], answer: 1, why: "Bronze is raw, silver is cleaned, gold is the business-ready contract the API reads." },
      { q: "The platforms differ only because one refreshed later. The API calls that…", options: ["result", "timing", "missing", "error"], answer: 1, why: "Same logic, different data versions: that is timing, not a calculation error." },
    ],
  },
];
