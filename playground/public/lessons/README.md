# Lesson contract

Each `lessons/<id>.js` file default-exports one plain object. `app.js` renders it as three steps:
**Read → Try it → Check yourself**. The order of lessons is set in `index.js`.

```js
import { $, esc, api, busy, stat, chip, bar, slider, wireSliders, ticker, sleep, rand, randInt, fmt } from "../lib.js";

export default {
  id: "caching",                 // must equal the file name; used in #/lesson/<id>
  section: "Building blocks",    // one of SECTIONS in index.js
  title: "Caching",
  emoji: "⚡",
  minutes: 12,                   // rough time for all three steps
  summary: "One sentence shown on the map and under the title.",
  primer: "cache",               // docsify heading id in the primer README → /primer/#/?id=cache (optional)

  // HTML string (or a function returning one). Trusted, authored content.
  // Use <h3>, <p>, <ul>/<ol>, <table>, inline <svg> diagrams, and these blocks:
  //   <div class="callout">key idea</div>   <div class="analogy">real-world comparison</div>
  //   <div class="pitfall">common mistake</div>   <dl class="terms"><dt>Term</dt><dd>meaning</dd></dl>
  read: `<h3>…</h3><p>…</p>`,

  labs: [{
    title: "LRU cache",
    intro: "One or two sentences: what this lab shows.",       // HTML allowed
    goal: "Get the hit ratio above 80% with only 4 slots.",     // the task that completes the lab
    // Render into `el`. Call ctx.done() once the learner reaches the goal (first time only matters).
    // ctx = { el, api, done(), onCleanup(fn) }. Return a cleanup function (or register via onCleanup)
    // for anything that keeps running: ticker(), setInterval, event listeners on window/document.
    mount(el, ctx) { el.innerHTML = `…`; return () => {}; },
  }],

  quiz: [{
    q: "Question text (HTML allowed)",
    options: ["A", "B", "C", "D"],   // 3–4 options, HTML allowed
    answer: 1,                        // index into options
    why: "Short explanation shown after answering.",
  }],
};
```

## Rules

- Plain browser ES modules: no build step, no npm packages, no external scripts.
- Use the shared classes from `app.css`: `card grid2 row actions btn btn.ghost btn.small stats stat chip(.ok .bad .warn .acc .info)
  barrow bartrack bar(.ok .bad .warn .info) stage node(.hot .ok .down) log hint err empty mono slider`, or the
  helpers in `lib.js`. If you need extra CSS, put a `<style>` inside the lab markup with selectors scoped to a
  unique class on the lab root (for example `.lab-lru .slot { … }`). Use the CSS variables (`var(--accent)`,
  `var(--ok)` and so on) so dark mode works.
- Scope DOM queries to `el` (`$(".x", el)`), never to `document`, because several labs share a page.
- Labs that call the server use `ctx.api(path, body)`; the endpoints are in `playground/server.ts`.
- Animations: use `ticker()` from lib.js and return its stop function. Keep canvases responsive
  (size them from `el.clientWidth`, handle devicePixelRatio).
- Writing: short paragraphs, plain words, concrete numbers. Explain one idea at a time and define a term the
  first time you use it.
