// Learning progress: XP, levels, lessons, scenario grades and badges. Stored in the browser
// (localStorage) — no account needed; "Reset progress" in Learn clears it.

import { useSyncExternalStore } from "react";

export type Grade = "A" | "B" | "C" | "D";

export interface Progress {
  xp: number;
  lessons: Record<string, { done: boolean; quiz: number; of: number }>;
  scenarios: Record<string, { best: Grade; plays: number }>;
  badges: string[];
  compareRuns: number;
}

const KEY = "pegwatch.progress.v1";
const EVENT = "pegwatch-progress";
const empty: Progress = { xp: 0, lessons: {}, scenarios: {}, badges: [], compareRuns: 0 };

export const LEVELS = [
  { name: "Trainee", xp: 0 },
  { name: "Risk analyst", xp: 400 },
  { name: "Risk officer", xp: 900 },
  { name: "Head of treasury risk", xp: 1500 },
] as const;

export const BADGES: Record<string, { title: string; description: string }> = {
  "first-lesson": { title: "First steps", description: "Finished your first lesson" },
  "within-limit": { title: "Inside the lines", description: "Kept the risk limit in a scenario" },
  "early-mover": { title: "Early mover", description: "Acted before the 25 bps rule fired and kept the limit" },
  "all-scenarios": { title: "Seen it all", description: "Played every scenario" },
  "platform-sceptic": { title: "Platform sceptic", description: "Asked both platforms the same question" },
  graduate: { title: "Graduate", description: "Completed every lesson" },
};

export const GRADE_XP: Record<Grade, number> = { A: 150, B: 100, C: 50, D: 25 };
const GRADE_ORDER: Grade[] = ["D", "C", "B", "A"];

let cache: Progress | null = null;

function read(): Progress {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    cache = raw ? { ...empty, ...(JSON.parse(raw) as Progress) } : empty;
  } catch {
    cache = empty; // storage blocked: progress lives for this page view only
  }
  return cache;
}

function write(next: Progress) {
  cache = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore: in-memory only */
  }
  window.dispatchEvent(new Event(EVENT));
}

const withBadge = (p: Progress, id: string): Progress => (p.badges.includes(id) ? p : { ...p, badges: [...p.badges, id] });

export function useProgress(): Progress {
  return useSyncExternalStore(
    (cb) => {
      window.addEventListener(EVENT, cb);
      window.addEventListener("storage", cb);
      return () => {
        window.removeEventListener(EVENT, cb);
        window.removeEventListener("storage", cb);
      };
    },
    read,
    read,
  );
}

export function levelOf(xp: number) {
  let i = 0;
  while (i + 1 < LEVELS.length && xp >= LEVELS[i + 1].xp) i++;
  const next = LEVELS[i + 1];
  return {
    name: LEVELS[i].name,
    index: i,
    next: next?.name ?? null,
    toNext: next ? next.xp - xp : 0,
    pct: next ? ((xp - LEVELS[i].xp) / (next.xp - LEVELS[i].xp)) * 100 : 100,
  };
}

/** Lesson XP: 100 for finishing + 20 per correct answer. Re-taking only adds the improvement. */
export function completeLesson(id: string, correct: number, of: number, totalLessons: number) {
  const p = read();
  const prev = p.lessons[id];
  const gained = (prev?.done ? 0 : 100) + 20 * Math.max(0, correct - (prev?.quiz ?? 0));
  let next: Progress = {
    ...p,
    xp: p.xp + gained,
    lessons: { ...p.lessons, [id]: { done: true, quiz: Math.max(correct, prev?.quiz ?? 0), of } },
  };
  next = withBadge(next, "first-lesson");
  if (Object.values(next.lessons).filter((l) => l.done).length >= totalLessons) next = withBadge(next, "graduate");
  write(next);
  return gained;
}

/** Scenario XP: by grade, best result only (a better grade adds the difference). */
export function recordScenario(id: string, grade: Grade, opts: { withinLimit: boolean; earlyMover: boolean; totalScenarios: number }) {
  const p = read();
  const prev = p.scenarios[id];
  const better = !prev || GRADE_ORDER.indexOf(grade) > GRADE_ORDER.indexOf(prev.best);
  const gained = better ? GRADE_XP[grade] - (prev ? GRADE_XP[prev.best] : 0) : 0;
  let next: Progress = {
    ...p,
    xp: p.xp + gained,
    scenarios: { ...p.scenarios, [id]: { best: better ? grade : prev!.best, plays: (prev?.plays ?? 0) + 1 } },
  };
  if (opts.withinLimit) next = withBadge(next, "within-limit");
  if (opts.earlyMover) next = withBadge(next, "early-mover");
  if (Object.keys(next.scenarios).length >= opts.totalScenarios) next = withBadge(next, "all-scenarios");
  write(next);
  return gained;
}

export function recordCompare() {
  const p = read();
  write(withBadge({ ...p, compareRuns: p.compareRuns + 1, xp: p.compareRuns === 0 ? p.xp + 50 : p.xp }, "platform-sceptic"));
}

export function resetProgress() {
  write(empty);
}
