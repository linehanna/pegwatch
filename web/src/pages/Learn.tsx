import { Fragment, useState } from "react";
import { LESSONS, type Lesson } from "../learn/lessons";
import { BADGES, completeLesson, levelOf, resetProgress, useProgress } from "../learn/progress";
import { LessonWidget } from "../learn/Widgets";
import type { Backend } from "../types";

export function Learn({ go }: { go: (page: string, arg?: string) => void }) {
  const p = useProgress();
  const lvl = levelOf(p.xp);
  const done = LESSONS.filter((l) => p.lessons[l.id]?.done).length;

  return (
    <>
      <div className="ov-grid" style={{ marginBottom: 22 }}>
        <div className="panel hero span-8">
          <h3>Your path</h3>
          <h2 style={{ fontSize: "1.4rem" }}>{lvl.name}</h2>
          <div className="xpbar" style={{ height: 10 }}><div style={{ width: `${lvl.pct}%` }} /></div>
          <div className="small muted num">
            {p.xp} XP · {lvl.next ? `${lvl.toNext} XP to ${lvl.next}` : "top level"} · {done}/{LESSONS.length} lessons · {Object.keys(p.scenarios).length} scenarios played
          </div>
        </div>
        <div className="panel span-4">
          <h3>How you earn XP</h3>
          <div className="small muted">Lesson 100 · each correct answer 20 · scenario grade A 150, B 100, C 50, D 25 · first platform comparison 50</div>
        </div>
      </div>

      <div className="lesson-grid">
        {LESSONS.map((l) => {
          const st = p.lessons[l.id];
          return (
            <div key={l.id} className="panel lesson-card" role="button" tabIndex={0}
                 onClick={() => go("lesson", l.id)} onKeyDown={(e) => e.key === "Enter" && go("lesson", l.id)}>
              <div className="module">Module {l.module}{l.mission ? " · mission" : ""}</div>
              <h2>{l.title}</h2>
              <p className="muted" style={{ margin: 0 }}>{l.summary}</p>
              <div className="foot">
                <span>{l.minutes} min · {l.quiz.length} questions</span>
                {st?.done ? <span className="done-mark">✓ {st.quiz}/{st.of}</span> : <span>Start →</span>}
              </div>
            </div>
          );
        })}
      </div>

      <h3 style={{ marginTop: 30 }}>Badges</h3>
      <div className="badges">
        {Object.entries(BADGES).map(([id, b]) => (
          <div key={id} className={`badge${p.badges.includes(id) ? " earned" : ""}`}>
            <div className="t">{p.badges.includes(id) ? "★ " : "☆ "}{b.title}</div>
            <div className="small muted">{b.description}</div>
          </div>
        ))}
      </div>
      <button className="btn" style={{ marginTop: 24 }} onClick={() => confirmReset()}>Reset progress</button>
    </>
  );
}

function confirmReset() {
  // Inline two-step confirm via the button text would need state; keep it simple and explicit.
  if (window.confirm("Reset all XP, lessons and badges?")) resetProgress();
}

export function LessonPage({ id, backend, go }: { id: string; backend: Backend; go: (page: string, arg?: string) => void }) {
  const lesson = LESSONS.find((l) => l.id === id);
  if (!lesson) return <div className="error">Unknown lesson.</div>;
  const next = LESSONS[LESSONS.indexOf(lesson) + 1];
  return (
    <div className="lesson">
      <button className="btn" onClick={() => go("learn")}>← All lessons</button>
      <div className="module" style={{ color: "var(--accent)", fontWeight: 700, letterSpacing: "0.08em", marginTop: 18, fontSize: "0.78rem" }}>
        MODULE {lesson.module} · {lesson.minutes} MIN
      </div>
      <h1>{lesson.title}</h1>
      <p className="muted">{lesson.summary}</p>

      {lesson.sections.map((s, i) => (
        <div className="section" key={i}>
          {s.kind === "text" && (
            <>
              {s.heading && <h2>{s.heading}</h2>}
              {s.body.map((para, j) => <p key={j}><Rich text={para} /></p>)}
            </>
          )}
          {s.kind === "callout" && (
            <div className={`callout ${s.tone}`}>
              <b className="k">{s.tone === "tip" ? "Tip" : s.tone === "warn" ? "Watch out" : "Did you know"}</b><Rich text={s.body} />
            </div>
          )}
          {s.kind === "widget" && (
            <div className="panel">
              <p className="widget-caption">{s.caption}</p>
              <LessonWidget widget={s.widget} backend={backend} />
            </div>
          )}
        </div>
      ))}

      <Quiz key={lesson.id} lesson={lesson} />

      {lesson.mission && (
        <div className="panel cta section">
          <h3 style={{ color: "#bfe9ff" }}>Mission</h3>
          <h2>{lesson.mission.goal}</h2>
          <button className="btn primary" style={{ marginTop: 10 }} onClick={() => go("scenarios", lesson.mission!.scenarioId)}>Play the mission</button>
        </div>
      )}
      {next && <button className="btn" style={{ marginTop: 8 }} onClick={() => go("lesson", next.id)}>Next: {next.title} →</button>}
    </div>
  );
}

function Quiz({ lesson }: { lesson: Lesson }) {
  const [answers, setAnswers] = useState<(number | null)[]>(lesson.quiz.map(() => null));
  const [gained, setGained] = useState<number | null>(null);
  const answered = answers.every((a) => a !== null);
  const correct = answers.filter((a, i) => a === lesson.quiz[i].answer).length;

  const finish = () => setGained(completeLesson(lesson.id, correct, lesson.quiz.length, LESSONS.length));

  return (
    <div className="panel section">
      <h3>Check your understanding</h3>
      {lesson.quiz.map((q, i) => (
        <div className="quiz-q" key={i}>
          <div className="q">{i + 1}. {q.q}</div>
          <div className="opts">
            {q.options.map((o, j) => {
              const picked = answers[i] === j;
              const cls = answers[i] === null ? "" : j === q.answer ? " right" : picked ? " wrong" : "";
              return (
                <button key={j} className={`opt${cls}`} disabled={answers[i] !== null}
                        onClick={() => setAnswers((a) => a.map((x, k) => (k === i ? j : x)))}>{o}</button>
              );
            })}
          </div>
          {answers[i] !== null && <div className="why">{answers[i] === q.answer ? "Correct. " : "Not quite. "}{q.why}</div>}
        </div>
      ))}
      {answered && gained === null && (
        <button className="btn primary" onClick={finish}>Complete lesson ({correct}/{lesson.quiz.length} correct)</button>
      )}
      {gained !== null && (
        <div className="callout tip">
          <b className="k">Lesson complete</b>{correct}/{lesson.quiz.length} correct · +{gained} XP
        </div>
      )}
    </div>
  );
}

/** **bold** → <b>; everything else plain text (no HTML injection). */
function Rich({ text }: { text: string }) {
  return <>{text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") ? <b key={i}>{part.slice(2, -2)}</b> : <Fragment key={i}>{part}</Fragment>)}</>;
}
