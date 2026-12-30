import { $, esc, busy, bar, chip, fmt } from "../lib.js";

const CATALOG = "https://github.com/ruchit07/system-architecture-catalog";

export default {
  id: "patterns",
  section: "Reliability & patterns",
  title: "Service patterns",
  emoji: "🧩",
  minutes: 12,
  summary: "Why chatty microservices are slow, how a backend-for-frontend fixes it, and how bulkheads stop one workload starving another.",
  primer: "microservices",

  read: `
    <h3>Microservices and their hidden cost</h3>
    <p>Splitting a system into small services lets teams deploy independently. But every boundary you add is now a <b>network call</b>, and network calls are slow and can fail.</p>
    <p>An <b>anti-pattern</b> is a common design that looks reasonable but causes trouble. A classic one is the <b>chatty</b> page: to render one screen, the app calls service A, then uses the answer to call B, then C… Each call waits for the one before.</p>

    <h3>Chatty calls: latency adds up</h3>
    <p>15 calls in sequence at 50 ms each take <b>15 × 50 = 750 ms</b>, before anything goes wrong. Latency is the <b>sum</b>.</p>
    <p>A <b>backend-for-frontend (BFF)</b>, or API gateway, sits between the client and the services. The client makes one request; the BFF calls the services <b>in parallel</b>, waits for the slowest, and returns one combined response. Latency becomes the <b>max</b>: about 50 ms.</p>
    <svg viewBox="0 0 560 190" role="img" aria-label="Chatty sequential calls versus a BFF calling services in parallel">
      <defs><marker id="pt-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10z" fill="currentColor"/></marker></defs>
      <g font-family="IBM Plex Sans, sans-serif" font-size="12" fill="currentColor">
        <text x="10" y="18" font-weight="600">Chatty: one after another (sum)</text>
        <text x="300" y="18" font-weight="600">BFF: in parallel (max)</text>
      </g>
      <g fill="none" stroke="currentColor" stroke-width="1.4">
        <rect x="10" y="30" width="56" height="28" rx="6"/>
        <rect x="90" y="30" width="40" height="28" rx="6"/><rect x="150" y="30" width="40" height="28" rx="6"/><rect x="210" y="30" width="40" height="28" rx="6"/>
        <path d="M66 44 H86" marker-end="url(#pt-arrow)"/><path d="M130 44 H146" marker-end="url(#pt-arrow)"/><path d="M190 44 H206" marker-end="url(#pt-arrow)"/>
        <rect x="300" y="80" width="56" height="28" rx="6"/>
        <rect x="390" y="80" width="56" height="28" rx="6" stroke="var(--accent)"/>
        <rect x="490" y="30" width="56" height="26" rx="6"/><rect x="490" y="81" width="56" height="26" rx="6"/><rect x="490" y="132" width="56" height="26" rx="6"/>
        <path d="M356 94 H386" marker-end="url(#pt-arrow)"/>
        <path d="M446 94 L486 43 M446 94 H486 M446 94 L486 145" marker-end="url(#pt-arrow)"/>
      </g>
      <g font-family="IBM Plex Sans, sans-serif" font-size="12" fill="currentColor" text-anchor="middle">
        <text x="38" y="48">Client</text><text x="110" y="48">A</text><text x="170" y="48">B</text><text x="230" y="48">C</text>
        <text x="328" y="98">Client</text><text x="418" y="98">BFF</text>
        <text x="518" y="47">A</text><text x="518" y="98">B</text><text x="518" y="149">C</text>
        <rect x="10" y="80" width="250" height="18" fill="var(--bad-soft)" rx="3"/><text x="135" y="93" fill="var(--bad)">50 + 50 + 50 = 150 ms</text>
        <rect x="300" y="160" width="180" height="18" fill="var(--ok-soft)" rx="3"/><text x="390" y="173" fill="var(--ok)">max(50, 50, 50) = 50 ms</text>
      </g>
    </svg>
    <div class="callout">Parallel only works when calls are <b>independent</b>. If B really needs A's answer, look at the data model instead: maybe A's data should be copied (denormalised) next to B, or the two services shouldn't be separate.</div>

    <h3>Bulkheads: isolate resources</h3>
    <p>A ship is split into watertight compartments called bulkheads, so a hole in one doesn't sink the whole ship. In software, a bulkhead is a <b>separate pool of resources</b> (threads, connections, concurrency slots) per workload.</p>
    <p>Without one, a slow, heavy endpoint like "export all data" can occupy every worker thread. Then the cheap, important requests like <b>login</b> queue behind it and the whole site looks down. With separate pools, exports can only use their own slots and login keeps working.</p>
    <div class="analogy">A supermarket with an "express: 10 items or fewer" lane. Shoppers with full trolleys can fill every normal lane, but someone buying milk still gets through quickly.</div>
    <div class="pitfall">Bulkheads trade peak efficiency for isolation: an idle pool can't lend its slots to a busy one. Size pools for the work you must protect.</div>

    <h3>Other patterns worth knowing</h3>
    <dl class="terms">
      <dt>Sidecar</dt><dd>A helper process deployed next to each service (logging, TLS, retries), as in a service mesh like Istio or Linkerd.</dd>
      <dt>Strangler fig</dt><dd>Replace a legacy system gradually: route one feature at a time to the new system until the old one can be removed.</dd>
      <dt>CQRS</dt><dd>Use separate models for writes (commands) and reads (queries), so each can be optimised and scaled on its own.</dd>
      <dt>Event sourcing</dt><dd>Store every change as an event and rebuild current state by replaying them. You get a full audit log for free.</dd>
      <dt>Saga</dt><dd>A multi-service transaction as a chain of local steps, each with a "compensating" undo step if a later one fails.</dd>
    </dl>
    <p>Runnable examples of these are in the sibling repo <a href="${CATALOG}" target="_blank" rel="noopener">system-architecture-catalog</a>.</p>`,

  labs: [
    {
      title: "Chatty microservices vs BFF",
      intro: "The server makes the calls for real with timers: first one after another, then all in parallel. It calls <code>chattySequentialLatency</code> and <code>bffParallelLatency</code> from <code>patterns/src</code> for the predicted numbers.",
      goal: "Set some service latencies and run both. Check that sequential ≈ the sum and parallel ≈ the slowest call.",
      mount(el, ctx) {
        el.innerHTML = `
          <style>.lab-chatty .svcs { display:flex; flex-wrap:wrap; gap:6px; margin-top:6px; } .lab-chatty .svcs input { width:64px; text-align:center; font-family:var(--mono); padding:6px; }</style>
          <div class="lab-chatty">
            <p class="hint">Latency of each downstream service, in ms:</p>
            <div class="svcs"></div>
            <div class="actions"><button class="btn ghost" data-act="add">+ service</button><button class="btn ghost" data-act="del">− service</button>
              <button class="btn ghost" data-act="rand">Randomise</button><button class="btn" data-act="run">Run both</button></div>
            <div class="err"></div><div class="out"></div>
          </div>`;
        let services = Array.from({ length: 6 }, () => 50);
        const box = $(".svcs", el);
        const renderSvcs = () => { box.innerHTML = services.map((ms, i) => `<input type="number" min="0" max="1000" value="${ms}" data-svc="${i}" aria-label="service ${i + 1} latency">`).join(""); };
        box.addEventListener("input", (e) => { if (e.target.dataset.svc) services[+e.target.dataset.svc] = +e.target.value; });
        el.addEventListener("click", (e) => {
          const act = e.target.dataset?.act;
          if (act === "add" && services.length < 30) { services.push(50); renderSvcs(); }
          if (act === "del" && services.length > 1) { services.pop(); renderSvcs(); }
          if (act === "rand") { services = services.map(() => 20 + Math.round(Math.random() * 180)); renderSvcs(); }
          if (act === "run") busy(e.target, async () => {
            $(".err", el).textContent = "";
            $(".out", el).innerHTML = `<p class="empty">Running ${services.length} calls one after another, then in parallel…</p>`;
            try {
              const r = await ctx.api("/api/patterns/latency", { services });
              const max = Math.max(r.chatty.measured, 1);
              $(".out", el).innerHTML = bar("Chatty (sum)", r.chatty.measured, max, { unit: " ms", kind: "bad" })
                + bar("BFF (max)", r.bff.measured, max, { unit: " ms", kind: "ok" })
                + `<p class="hint">Predicted ${fmt(r.chatty.predicted)} ms vs ${fmt(r.bff.predicted)} ms; measured ${fmt(r.chatty.measured)} ms vs ${fmt(r.bff.measured)} ms.
                   The BFF is <b>${(r.chatty.measured / Math.max(r.bff.measured, 1)).toFixed(1)}×</b> faster. (Measured is a little higher because timers aren't exact.)</p>`;
              ctx.done();
            } catch (x) { $(".out", el).innerHTML = ""; $(".err", el).textContent = x.message; }
          });
        });
        renderSvcs();
      },
    },
    {
      title: "Bulkhead isolation",
      intro: "A flood of slow exports arrives, then a few logins. Both runs have the same total number of slots, using <code>Bulkhead</code> from <code>patterns/src/bulkhead.ts</code>: one shared pool vs two separate pools (half for exports, half for logins).",
      goal: "Run it and see the worst login with bulkheads come in far below the shared pool (at least 3× faster).",
      mount(el, ctx) {
        el.innerHTML = `
          <div class="lab-bulkhead">
            <div class="row">
              <div><label>Total slots</label><input name="pool" type="number" value="4" min="2" max="20"></div>
              <div><label>Export requests</label><input name="exp" type="number" value="8" min="0" max="50"></div>
              <div><label>Export ms</label><input name="expms" type="number" value="1200" min="50" max="3000"></div>
            </div>
            <div class="row">
              <div><label>Login requests</label><input name="login" type="number" value="3" min="1" max="20"></div>
              <div><label>Login ms</label><input name="loginms" type="number" value="20" min="1" max="500"></div>
            </div>
            <div class="actions"><button class="btn" data-act="run">Run</button></div>
            <div class="out"></div>
          </div>`;
        const v = (n) => +$(`[name=${n}]`, el).value;
        $("[data-act=run]", el).addEventListener("click", (e) => busy(e.target, async () => {
          $(".out", el).innerHTML = `<p class="empty">Flooding the export pool…</p>`;
          try {
            const r = await ctx.api("/api/patterns/bulkhead", { poolSize: v("pool"), exportRequests: v("exp"), exportMs: v("expms"), loginRequests: v("login"), loginMs: v("loginms") });
            const max = Math.max(r.shared.worstLoginMs, r.isolated.worstLoginMs, 1);
            const [ex, lg] = r.config.isolatedSplit;
            const ratio = r.shared.worstLoginMs / Math.max(1, r.isolated.worstLoginMs);
            $(".out", el).innerHTML = bar(`Shared pool (${r.config.pool})`, r.shared.worstLoginMs, max, { unit: " ms", kind: "bad" })
              + bar(`Bulkheads (${ex}+${lg})`, r.isolated.worstLoginMs, max, { unit: " ms", kind: "ok" })
              + `<p class="hint">Worst login latency. Shared pool, each login: ${r.shared.logins.join(", ")} ms. With bulkheads: ${r.isolated.logins.join(", ")} ms.
                 ${ratio >= 3 ? chip(`${ratio.toFixed(0)}× faster with bulkheads`, "ok") : chip("Not much difference: try more exports or fewer slots", "warn")}</p>`;
            if (ratio >= 3) ctx.done();
          } catch (x) { $(".out", el).innerHTML = `<div class="err">${esc(x.message)}</div>`; }
        }));
      },
    },
  ],

  quiz: [
    {
      q: "A page makes 10 <b>dependent</b> calls in sequence, each taking 40 ms. What's the minimum latency?",
      options: ["40 ms", "100 ms", "400 ms", "4,000 ms"],
      answer: 2,
      why: "Sequential latency is the sum: 10 × 40 = 400 ms, and that's with no failures.",
    },
    {
      q: "The same 10 calls are independent, and a BFF makes them in parallel. The slowest takes 90 ms. Roughly how long does the BFF take?",
      options: ["About 40 ms", "About 90 ms", "About 400 ms", "About 900 ms"],
      answer: 1,
      why: "In parallel you wait for the slowest call, so latency is the max: about 90 ms.",
    },
    {
      q: "What problem does a bulkhead solve?",
      options: ["Slow database queries", "One overloaded workload using up shared resources and starving unrelated ones", "Duplicate messages", "Network partitions"],
      answer: 1,
      why: "Separate resource pools mean a flood of exports can only exhaust the export pool, not the one login uses.",
    },
    {
      q: "What's the downside of bulkheads?",
      options: ["They make every request slower", "Idle capacity in one pool can't help a busy pool", "They need a message queue", "They only work in Java"],
      answer: 1,
      why: "Isolation costs some efficiency. Spare slots in the login pool can't be lent to exports.",
    },
    {
      q: "You must replace a large legacy system without a risky big-bang rewrite. Which pattern fits?",
      options: ["Saga", "Strangler fig", "Bulkhead", "Sidecar"],
      answer: 1,
      why: "The strangler fig moves features to the new system one at a time behind a router, until the old system can be switched off.",
    },
    {
      q: "Two services always need each other's data, on every request, in sequence. What does that usually suggest?",
      options: ["Add a third service between them", "The boundary may be in the wrong place; consider merging them or copying the data", "Use more retries", "Add a bulkhead"],
      answer: 1,
      why: "Constant chattiness between two services is a sign they belong to the same bounded context.",
    },
  ],
};
