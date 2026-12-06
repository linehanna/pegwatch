const LOCALE = "en-GB";

export const fmtBps = (v: number | null | undefined, digits = 1) =>
  v === null || v === undefined ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(digits)}`;

export const fmtMoney = (v: number, currency: string) =>
  new Intl.NumberFormat(LOCALE, { style: "currency", currency, maximumFractionDigits: 0 }).format(v);

export const fmtSignedMoney = (v: number, currency: string) => (v > 0 ? "+" : v < 0 ? "−" : "") + fmtMoney(Math.abs(v), currency);

/** Times are shown in UTC: crypto markets have no "local" close, and the data is UTC end to end. */
export const fmtHour = (iso: string | null) =>
  iso === null
    ? "–"
    : new Intl.DateTimeFormat(LOCALE, {
        weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC",
      }).format(new Date(iso)) + " UTC";

export const statusLabel: Record<string, string> = {
  Depeg: "Depeg",
  OffPeg: "Off peg",
  EarlyWarning: "Early warning",
  Normal: "Normal",
  NoData: "No data",
};
