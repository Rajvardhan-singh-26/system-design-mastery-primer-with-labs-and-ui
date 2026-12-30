// App shell: sidebar, routing (#/ and #/lesson/<id>), progress + XP, and rendering of the
// three steps of every lesson (Read → Try it → Check yourself). Lessons live in ./lessons/.
import { $, $$, esc, api, store, html } from "./lib.js";
import { SECTIONS, loadLessons } from "./lessons/index.js";
import VIDEOS from "./lessons/videos.js";
import { loadLiveLabs } from "./live/index.js";

const XP = { read: 10, watch: 5, lab: 20, quiz: 10 };
const videosFor = (l) => VIDEOS[l.id] ?? [];
const KEY = "sdp-progress-v1";
let progress = store.get(KEY, {});
let lessons = [];
let cleanups = [];

const save = () => store.set(KEY, progress);
const p = (id) => {
  const s = (progress[id] ??= { read: false, labs: {}, quiz: {} });
  s.watched ??= {};
  return s;
};

function lessonState(l) {
  const s = p(l.id);
  const labsDone = (l.labs ?? []).every((_, i) => s.labs[i]);
  const quizDone = (l.quiz ?? []).every((_, i) => s.quiz[i] !== undefined);
  return { read: s.read, labs: labsDone, quiz: quizDone, complete: s.read && labsDone && quizDone };
}

function xp() {
  let got = 0, max = 0;
  for (const l of lessons) {
    const s = p(l.id);
    const vids = videosFor(l);
    max += XP.read + vids.length * XP.watch + (l.labs?.length ?? 0) * XP.lab + (l.quiz?.length ?? 0) * XP.quiz;
    got += (s.read ? XP.read : 0) + Object.keys(s.labs).length * XP.lab
      + vids.filter((v) => s.watched[v.id]).length * XP.watch
      + (l.quiz ?? []).filter((q, i) => s.quiz[i] === q.answer).length * XP.quiz;
  }
  return { got, max };
}

function toast(msg) {
  $(".toast")?.remove();
  const t = html(`<div class="toast" role="status">${esc(msg)}</div>`);
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const colors = ["#c2410c", "#15803d", "#1d4ed8", "#a16207", "#f97316"];
  for (let i = 0; i < 60; i++) {
    const c = html(`<i class="confetti"></i>`);
    c.style.left = Math.random() * 100 + "vw";
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 1.2 + Math.random() * 1.6 + "s";
    c.style.animationDelay = Math.random() * 0.3 + "s";
    document.body.append(c);
    setTimeout(() => c.remove(), 3500);
  }
}

function award(lesson, what, amount) {
  save();
  renderSidebar();
  toast(`+${amount} XP · ${what}`);
  if (lessonState(lesson).complete) {
    setTimeout(() => { toast(`Lesson complete: ${lesson.title} 🎉`); confetti(); }, 400);
  }
}

// ── Sidebar ─────────────────────────────────────────
function renderSidebar() {
  const current = location.hash.match(/^#\/lesson\/([\w-]+)/)?.[1];
  const { got, max } = xp();
  const done = lessons.filter((l) => lessonState(l).complete).length;
  $("#side").innerHTML = `
    <a class="brand" href="#/"><span style="font-size:22px">🧭</span><b>System Design Lab</b></a>
    <div class="xp">${got} / ${max} XP · ${done}/${lessons.length} lessons
      <div class="xpbar"><div style="width:${max ? (got / max) * 100 : 0}%"></div></div></div>
    ${SECTIONS.map((sec) => {
      const items = lessons.filter((l) => l.section === sec);
      if (!items.length) return "";
      return `<h4>${esc(sec)}</h4>` + items.map((l) => {
        const st = lessonState(l);
        return `<a class="item ${l.id === current ? "active" : ""}" href="#/lesson/${l.id}">
          <span class="em">${l.emoji ?? "•"}</span><span>${esc(l.title)}</span>
          <span class="dots" title="read · try · quiz"><i class="${st.read ? "on" : ""}"></i><i class="${st.labs ? "on" : ""}"></i><i class="${st.quiz ? "on" : ""}"></i></span></a>`;
      }).join("");
    }).join("")}
    <h4>Reference</h4>
    <a class="item" href="/primer/" target="_blank" rel="noopener"><span class="em">📖</span><span>Full System Design Primer</span></a>
    <a class="item" href="#/reset"><span class="em">↺</span><span>Reset progress</span></a>`;
}

// ── Pages ─────────────────────────────────────────
function renderHome() {
  const next = lessons.find((l) => !lessonState(l).complete) ?? lessons[0];
  $("#main").innerHTML = `
    <div class="hero">
      <h1>Learn system design by breaking things</h1>
      <p>Every lesson has three steps: <b>read</b> a short explanation, <b>try it</b> in a hands-on lab, then <b>check yourself</b> with a quick quiz.
      The labs run real code. The caching, notification, pattern and consistency labs call the TypeScript modules in this repo.</p>
      ${next ? `<div class="actions"><a class="btn" href="#/lesson/${next.id}" style="text-decoration:none">${lessonState(next).read ? "Continue" : "Start"}: ${esc(next.title)} →</a>
        <a class="btn ghost" href="/primer/" target="_blank" rel="noopener" style="text-decoration:none">Open the full primer</a></div>` : ""}
    </div>
    ${SECTIONS.map((sec) => {
      const items = lessons.filter((l) => l.section === sec);
      if (!items.length) return "";
      return `<h3 style="margin:32px 0 4px">${esc(sec)}</h3><div class="path">${items.map((l) => {
        const st = lessonState(l);
        return `<a href="#/lesson/${l.id}"><div class="t"><span>${l.emoji ?? "•"}</span>${esc(l.title)}</div>
          <p>${esc(l.summary ?? "")}</p>
          <div class="meta">${l.minutes ? `<span>${l.minutes} min</span>` : ""}
            ${st.complete ? '<span class="chip ok">complete</span>' : st.read || st.labs ? '<span class="chip warn">in progress</span>' : ""}</div></a>`;
      }).join("")}</div>`;
    }).join("")}
    ${loadErrors.length ? `<div class="pitfall" style="margin-top:24px">Some lessons failed to load: ${loadErrors.map(esc).join("; ")}</div>` : ""}`;
}

function renderLesson(lesson) {
  const s = p(lesson.id);
  const idx = lessons.indexOf(lesson);
  const prev = lessons[idx - 1], next = lessons[idx + 1];
  const st = lessonState(lesson);
  const primerHref = lesson.primer ? `/primer/#/?id=${encodeURIComponent(lesson.primer)}` : "/primer/";
  const vids = videosFor(lesson);
  let n = 1;
  const num = { read: n++, watch: vids.length ? n++ : 0, try: lesson.labs?.length ? n++ : 0, quiz: lesson.quiz?.length ? n++ : 0 };

  $("#main").innerHTML = `
    <div class="crumbs"><a href="#/">Home</a> · ${esc(lesson.section)}</div>
    <div class="lesson-head"><h1><span>${lesson.emoji ?? ""}</span>${esc(lesson.title)}</h1><p>${esc(lesson.summary ?? "")}</p></div>
    <nav class="steps">
      <a href="#read" data-jump="read" class="${st.read ? "done" : ""}">${num.read} · Read</a>
      ${num.watch ? `<a href="#watch" data-jump="watch" class="${vids.every((v) => s.watched[v.id]) ? "done" : ""}">${num.watch} · Watch</a>` : ""}
      ${num.try ? `<a href="#try" data-jump="try" class="${st.labs ? "done" : ""}">${num.try} · Try it</a>` : ""}
      ${num.quiz ? `<a href="#quiz" data-jump="quiz" class="${st.quiz ? "done" : ""}">${num.quiz} · Check yourself</a>` : ""}
    </nav>

    <section class="step" id="read">
      <h2><span class="n">1</span>Read</h2>
      <div class="prose">${typeof lesson.read === "function" ? lesson.read() : lesson.read}
        <div class="read-foot">
          ${s.read ? '<span class="chip ok">✓ read</span>' : `<button class="btn" id="mark-read">I've read this · +${XP.read} XP</button>`}
          <a href="${primerHref}" target="_blank" rel="noopener">Go deeper in the primer ↗</a>
        </div>
      </div>
    </section>

    ${num.watch ? `<section class="step" id="watch"><h2><span class="n">${num.watch}</span>Watch</h2>
      <p class="hint">Hand-picked lectures and explainers on this topic. They play here (via youtube-nocookie.com) and need an internet connection.</p>
      <div class="videos">${vids.map((v) => `
        <div class="video" data-vid="${esc(v.id)}">
          <button class="thumb" data-play="${esc(v.id)}" aria-label="Play: ${esc(v.title)}">
            <img src="https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/hqdefault.jpg" alt="" loading="lazy"><span class="play">▶</span></button>
          <div class="vbody">
            <div class="vt">${esc(v.title)}</div>
            <div class="vmeta">${esc(v.channel)} ${v.kind ? `<span class="chip ${v.kind === "lecture" ? "info" : "acc"}">${esc(v.kind)}</span>` : ""}</div>
            ${v.why ? `<p class="vwhy">${esc(v.why)}</p>` : ""}
            <div class="actions" style="margin-top:8px">
              ${s.watched[v.id] ? '<span class="chip ok">✓ watched</span>' : `<button class="btn ghost small" data-watched="${esc(v.id)}">Mark watched · +${XP.watch} XP</button>`}
              <a href="https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}" target="_blank" rel="noopener" style="font-size:13px">Open on YouTube ↗</a>
            </div>
          </div>
        </div>`).join("")}</div></section>` : ""}
    ${num.try ? `<section class="step" id="try"><h2><span class="n">${num.try}</span>Try it</h2><div id="labs"></div></section>` : ""}
    ${num.quiz ? `<section class="step" id="quiz"><h2><span class="n">${num.quiz}</span>Check yourself</h2><div class="quiz" id="quiz-box"></div></section>` : ""}

    <div class="actions" style="justify-content:space-between;margin-top:8px">
      ${prev ? `<a class="btn ghost" style="text-decoration:none" href="#/lesson/${prev.id}">← ${esc(prev.title)}</a>` : "<span></span>"}
      ${next ? `<a class="btn" style="text-decoration:none" href="#/lesson/${next.id}">${esc(next.title)} →</a>` : `<a class="btn" style="text-decoration:none" href="#/">Back to the map</a>`}
    </div>`;

  $$("[data-jump]").forEach((a) => a.addEventListener("click", (e) => {
    e.preventDefault();
    document.getElementById(a.dataset.jump)?.scrollIntoView({ behavior: "smooth" });
  }));
  $("#mark-read")?.addEventListener("click", (e) => {
    s.read = true;
    // Update in place: re-rendering the page would restart labs without stopping the old ones.
    e.target.outerHTML = '<span class="chip ok">✓ read</span>';
    $('[data-jump="read"]')?.classList.add("done");
    award(lesson, "reading done", XP.read);
  });

  // Videos: load the player only when asked (keeps pages fast and private until you click).
  $("#watch")?.addEventListener("click", (e) => {
    const play = e.target.closest("[data-play]");
    if (play) {
      const id = encodeURIComponent(play.dataset.play);
      play.outerHTML = `<div class="thumb"><iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0" title="YouTube video"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`;
    }
    const w = e.target.closest("[data-watched]");
    if (w) {
      s.watched[w.dataset.watched] = true;
      w.outerHTML = '<span class="chip ok">✓ watched</span>';
      if (vids.every((v) => s.watched[v.id])) $('[data-jump="watch"]')?.classList.add("done");
      award(lesson, "video watched", XP.watch);
    }
  });

  // Labs
  (lesson.labs ?? []).forEach((lab, i) => {
    const card = html(`<div class="card">
      <h3>${esc(lab.title)}</h3>${lab.intro ? `<p class="hint">${lab.intro}</p>` : ""}
      ${lab.goal ? `<div class="lab-goal ${s.labs[i] ? "done" : ""}"><b>${s.labs[i] ? "✓ Done" : "Goal"}:</b> ${lab.goal}</div>` : ""}
      <div class="lab-body"></div></div>`);
    $("#labs").append(card);
    const ctx = {
      api,
      el: $(".lab-body", card),
      onCleanup: (fn) => cleanups.push(fn),
      done: () => {
        if (s.labs[i]) return;
        s.labs[i] = true;
        const goal = $(".lab-goal", card);
        if (goal) { goal.classList.add("done"); goal.firstElementChild.textContent = "✓ Done:"; }
        const step = $('[data-jump="try"]');
        if (step && lessonState(lesson).labs) step.classList.add("done");
        award(lesson, `lab done: ${lab.title}`, XP.lab);
      },
    };
    const fail = (err) => {
      ctx.el.innerHTML = `<div class="err">Lab failed to start: ${esc(err?.message ?? err)}</div>`;
      console.error(err);
    };
    try {
      const result = lab.mount(ctx.el, ctx);
      // Live labs mount asynchronously (they wait for Docker), so accept a promised cleanup too.
      const list = cleanups;
      Promise.resolve(result).then((fn) => {
        if (typeof fn !== "function") return;
        if (cleanups === list) list.push(fn); else fn(); // page already left: clean up now
      }, fail);
    } catch (err) { fail(err); }
  });

  // Quiz
  const box = $("#quiz-box");
  if (box) {
    const renderQuiz = () => {
      const answered = lesson.quiz.filter((_, i) => s.quiz[i] !== undefined).length;
      const right = lesson.quiz.filter((q, i) => s.quiz[i] === q.answer).length;
      box.innerHTML = lesson.quiz.map((q, qi) => {
        const chosen = s.quiz[qi];
        return `<div class="q"><p class="qt">${qi + 1}. ${q.q}</p>
          ${q.options.map((o, oi) => {
            const cls = chosen === undefined ? "" : oi === q.answer ? "right" : oi === chosen ? "wrong" : "";
            return `<button class="opt ${cls}" data-q="${qi}" data-o="${oi}" ${chosen !== undefined ? "disabled" : ""}>${o}</button>`;
          }).join("")}
          ${chosen !== undefined ? `<div class="why">${chosen === q.answer ? "✅ Correct." : "❌ Not quite."} ${q.why ?? ""}</div>` : ""}</div>`;
      }).join("") + `<div class="actions"><span class="score">${answered === lesson.quiz.length ? `Score: ${right}/${lesson.quiz.length}` : `${answered}/${lesson.quiz.length} answered`}</span>
        ${answered ? '<button class="btn ghost small" id="quiz-retry">Retry quiz</button>' : ""}</div>`;
    };
    renderQuiz();
    box.addEventListener("click", (e) => {
      const b = e.target.closest("button.opt");
      if (b) {
        const qi = +b.dataset.q, oi = +b.dataset.o;
        if (s.quiz[qi] !== undefined) return;
        s.quiz[qi] = oi;
        save();
        renderQuiz();
        if (oi === lesson.quiz[qi].answer) award(lesson, "correct answer", XP.quiz);
        else { renderSidebar(); }
        if (lessonState(lesson).quiz) $('[data-jump="quiz"]')?.classList.add("done");
      }
      if (e.target.id === "quiz-retry") {
        s.quiz = {};
        save();
        renderSidebar();
        $('[data-jump="quiz"]')?.classList.remove("done");
        renderQuiz();
      }
    });
  }
}

// ── Router ─────────────────────────────────────────
function route() {
  cleanups.forEach((fn) => { try { fn(); } catch {} });
  cleanups = [];
  $("#side").classList.remove("open");
  const h = location.hash;
  if (h === "#/reset") {
    if (confirm("Reset all progress and XP?")) { progress = {}; save(); }
    location.hash = "#/";
    return;
  }
  const id = h.match(/^#\/lesson\/([\w-]+)/)?.[1];
  const lesson = lessons.find((l) => l.id === id);
  if (lesson) renderLesson(lesson); else renderHome();
  renderSidebar();
  window.scrollTo(0, 0);
}

let loadErrors = [];
const [result, live] = await Promise.all([loadLessons(), loadLiveLabs()]);
// Live Docker labs are appended after each lesson's own labs.
lessons = result.lessons.map((l) => (live.byLesson[l.id] ? { ...l, labs: [...(l.labs ?? []), ...live.byLesson[l.id]] } : l));
loadErrors = [...result.errors, ...live.errors];
window.addEventListener("hashchange", route);
$("#menu").addEventListener("click", () => $("#side").classList.toggle("open"));
route();
