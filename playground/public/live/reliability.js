import { $, esc, busy, stat, chip, bar, slider, wireSliders, sleep } from "../lib.js";
import { liveGuard, LIVE, APPS, APP_COLORS, squares } from "./common.js";

const NEED = ["lb", "app1", "app2", "app3", "redis"];

export default [
  {
    title: `${LIVE}distributed rate limiting (shared vs per-container counters)`,
    intro: "Each app container enforces a fixed-window limit. In <b>redis</b> mode all 3 share one counter in Redis; in <b>local</b> mode each container keeps its own counter in memory.",
    goal: "Send more requests than the limit in both modes: <b>local</b> lets through about 3× the limit, <b>redis</b> enforces it exactly.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, NEED))) return;
      const ui = document.createElement("div");
      el.append(ui);
      ui.innerHTML = `
        <div class="row">
          <div>${slider("rl-limit", "Limit per window", { min: 1, max: 50, value: 10 })}</div>
          <div>${slider("rl-window", "Window", { min: 2, max: 30, value: 10, unit: " s" })}</div>
          <div>${slider("rl-n", "Requests to send", { min: 5, max: 200, step: 5, value: 30 })}</div>
        </div>
        <div class="actions"><button class="btn" data-mode="redis">Send · shared counter (Redis)</button><button class="btn ghost" data-mode="local">Send · per-container counter</button><span data-goals></span></div>
        <div class="err" data-err></div>
        <div data-out></div>`;
      wireSliders(ui);
      const seen = { local: false, redis: false };
      const goals = () => {
        $("[data-goals]", ui).innerHTML = chip(`local lets ~3× through ${seen.local ? "✓" : ""}`, seen.local ? "ok" : "") + chip(`redis enforces exactly ${seen.redis ? "✓" : ""}`, seen.redis ? "ok" : "");
        if (seen.local && seen.redis) ctx.done();
      };
      goals();
      ui.addEventListener("click", (e) => {
        const b = e.target.closest("[data-mode]");
        if (!b) return;
        busy(b, async () => {
          $("[data-err]", ui).textContent = "";
          const mode = b.dataset.mode, limit = +$("#rl-limit", ui).value, win = +$("#rl-window", ui).value, n = +$("#rl-n", ui).value;
          const client = `c${Math.random().toString(36).slice(2, 8)}`; // fresh client = fresh window
          try {
            const r = await ctx.api("/api/live/fanout", { path: `/limited?client=${client}&limit=${limit}&window=${win}&mode=${mode}`, n, concurrency: 5 });
            const allowed = r.byStatus["200"] ?? 0, rejected = r.byStatus["429"] ?? 0;
            const per = {};
            for (const s of r.samples) { const k = s.srv ?? "error"; per[k] ??= { ok: 0, no: 0 }; s.s === 200 ? per[k].ok++ : per[k].no++; }
            const max = Math.max(1, ...Object.values(per).map((v) => v.ok + v.no));
            $("[data-out]", ui).innerHTML = `
              <div class="stats">${stat(allowed, "allowed (200)")}${stat(rejected, "rejected (429)")}${stat(limit, "limit")}${stat(r.errors, "errors")}</div>
              <p class="hint" style="margin-top:12px">Allowed requests per container:</p>
              ${APPS.map((a) => bar(`${a} allowed`, per[a]?.ok ?? 0, max, { kind: a === "app2" ? "warn" : a === "app3" ? "ok" : "info" })).join("")}
              <p class="hint" style="margin-top:8px">Each square is one request, in order: green = allowed, red = 429.</p>
              ${squares(r.samples, (s) => (s.s === 200 ? "var(--ok)" : s.s === 429 ? "var(--bad)" : "var(--muted)"), (s) => `${s.srv}: ${s.s}`)}
              <p class="hint" style="margin-top:8px">${mode === "local"
                ? `Per-container counters: each container allowed up to ${limit}, so ${allowed} got through, about ${(allowed / limit).toFixed(1)}× the limit. Behind a load balancer, a limiter must share its state.`
                : `One counter in Redis, shared by all containers: exactly ${allowed} allowed for a limit of ${limit}.`}</p>`;
            if (mode === "local" && n >= 2 * limit && allowed >= 2 * limit) seen.local = true;
            if (mode === "redis" && n > limit && allowed === limit) seen.redis = true;
            goals();
          } catch (x) { $("[data-err]", ui).textContent = x.message; }
        });
      });
    },
  },

  {
    title: `${LIVE}retries, backoff and a circuit breaker against a flaky service`,
    intro: "Your browser is the client. It calls a real endpoint that fails at random (<code>/flaky</code>) and applies a retry strategy. A circuit breaker stops calling once failures pile up.",
    goal: "Compare strategies (retries raise the success rate but cost extra attempts), then make app2 fail completely and watch the <b>circuit breaker open</b>.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, NEED))) return;
      const ui = document.createElement("div");
      el.append(ui);
      ui.innerHTML = `
        <div class="grid2">
          <div>
            ${slider("rb-p", "Failure probability of /flaky", { min: 0, max: 90, step: 5, value: 30, unit: "%" })}
            ${slider("rb-n", "Requests (logical calls)", { min: 5, max: 60, step: 5, value: 20 })}
            ${slider("rb-k", "Max attempts per call", { min: 1, max: 5, value: 3 })}
            <label for="rb-strat">Strategy</label>
            <select id="rb-strat"><option value="none">No retry</option><option value="immediate">Immediate retry</option><option value="backoff" selected>Exponential backoff + jitter</option></select>
          </div>
          <div>
            <label style="margin-top:10px;text-transform:none;display:flex;gap:6px;align-items:center"><input type="checkbox" data-breaker checked> circuit breaker</label>
            ${slider("rb-th", "Open after consecutive failures", { min: 2, max: 10, value: 4 })}
            ${slider("rb-cool", "Cooldown before half-open probe", { min: 500, max: 5000, step: 250, value: 1500, unit: " ms" })}
            <div class="actions"><button class="btn ghost small" data-fail="1">Make app2 fail completely</button><button class="btn ghost small" data-fail="0">Heal app2</button></div>
            <p class="hint" style="margin-top:6px">With app2 failing, every 3rd request through the load balancer hits it. Combine with a high failure rate to see the breaker trip.</p>
          </div>
        </div>
        <div class="actions"><button class="btn" data-run>Run</button><button class="btn ghost" data-reset>Reset (heal app2)</button><span data-goals></span></div>
        <div class="err" data-err></div>
        <div data-out></div>
        <table style="margin-top:10px"><thead><tr><th>Strategy</th><th>Breaker</th><th>Success</th><th>Attempts</th><th>Fast-failed</th><th>Time</th></tr></thead><tbody data-hist></tbody></table>`;
      wireSliders(ui);
      const err = (m) => ($("[data-err]", ui).textContent = m);
      const seen = { none: null, retry: null, breakerOpened: false };
      const history = [];
      const goals = () => {
        const cmp = seen.none !== null && seen.retry !== null && seen.retry > seen.none;
        $("[data-goals]", ui).innerHTML = chip(`retries beat no-retry ${cmp ? "✓" : ""}`, cmp ? "ok" : "") + chip(`breaker opened ${seen.breakerOpened ? "✓" : ""}`, seen.breakerOpened ? "ok" : "");
        if (cmp && seen.breakerOpened) ctx.done();
      };
      goals();
      let cancelled = false;

      const setFail = (on) => ctx.api("/api/live/chaos", { service: "app2", fail: on });
      ui.addEventListener("click", (e) => {
        const f = e.target.closest("[data-fail]");
        if (f) busy(f, () => setFail(f.dataset.fail === "1").then(() => err(f.dataset.fail === "1" ? "" : "")).catch((x) => err(x.message)));
      });
      $("[data-reset]", ui).addEventListener("click", (e) => busy(e.target, () => setFail(false).catch((x) => err(x.message))));

      $("[data-run]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        const p = +$("#rb-p", ui).value / 100, n = +$("#rb-n", ui).value, k = +$("#rb-k", ui).value;
        const strat = $("#rb-strat", ui).value, useBreaker = $("[data-breaker]", ui).checked;
        const threshold = +$("#rb-th", ui).value, cooldown = +$("#rb-cool", ui).value;
        const maxAttempts = strat === "none" ? 1 : k;
        let breaker = "closed", consecutive = 0, openedAt = 0, opened = false;
        let ok = 0, attempts = 0, fastFailed = 0;
        const timeline = []; // per attempt: {kind: ok|fail|fast, state}
        const t0 = performance.now();
        const out = $("[data-out]", ui);
        const render = (done) => {
          out.innerHTML = `
            <div class="stats">${stat(`${ok}/${n}`, "calls succeeded")}${stat(attempts, "attempts sent")}${stat(fastFailed, "fast-failed by breaker")}
              ${stat(useBreaker ? breaker : "off", "breaker state")}${stat(Math.round(performance.now() - t0) + " ms", done ? "total time" : "elapsed")}</div>
            <p class="hint" style="margin-top:10px">Every attempt in order: green = success, red = failure, grey = not sent (breaker open), outline colour = breaker state.</p>
            ${squares(timeline, (x) => (x.kind === "ok" ? "var(--ok)" : x.kind === "fail" ? "var(--bad)" : "var(--chip)"),
              (x) => `${x.kind} · breaker ${x.state}${x.srv ? ` · ${x.srv}` : ""}`)}`;
        };
        for (let i = 0; i < n && !cancelled; i++) {
          let success = false;
          for (let a = 1; a <= maxAttempts && !cancelled; a++) {
            if (useBreaker) {
              if (breaker === "open" && Date.now() - openedAt >= cooldown) breaker = "half-open";
              if (breaker === "open") { fastFailed++; timeline.push({ kind: "fast", state: breaker }); break; }
            }
            attempts++;
            const r = await ctx.api("/api/live/call", { path: `/flaky?p=${p}`, timeoutMs: 3000 });
            const good = r.status === 200;
            timeline.push({ kind: good ? "ok" : "fail", state: breaker, srv: r.server });
            if (good) { success = true; consecutive = 0; if (breaker === "half-open") breaker = "closed"; break; }
            consecutive++;
            if (useBreaker && (breaker === "half-open" || consecutive >= threshold)) { breaker = "open"; openedAt = Date.now(); opened = true; }
            if (a < maxAttempts && strat === "backoff") await sleep(50 * 2 ** (a - 1) + Math.random() * 50);
          }
          if (success) ok++;
          render(false);
          if (useBreaker && breaker === "open") await sleep(100); // pace calls so the cooldown can pass
        }
        render(true);
        const rate = ok / n;
        history.unshift({ strat, useBreaker, ok, n, attempts, fastFailed, ms: Math.round(performance.now() - t0) });
        $("[data-hist]", ui).innerHTML = history.slice(0, 8).map((h) => `<tr><td>${esc(h.strat)}</td><td>${h.useBreaker ? "on" : "off"}</td><td>${Math.round((h.ok / h.n) * 100)}%</td><td>${h.attempts}</td><td>${h.fastFailed}</td><td class="mono">${h.ms} ms</td></tr>`).join("");
        if (strat === "none") seen.none = rate; else seen.retry = rate;
        if (opened) seen.breakerOpened = true;
        goals();
      }));
      ctx.onCleanup(() => { cancelled = true; }); // async mount: a returned function would be ignored
    },
  },
];
