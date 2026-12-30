import { $, esc, busy, stat, chip, bar, slider, wireSliders, sleep } from "../lib.js";
import { liveGuard, LIVE, APP_COLORS } from "./common.js";

const NEED = ["lb", "app1", "app2", "app3"];

export default [
  {
    title: `${LIVE}chatty vs BFF across real containers`,
    intro: "One app container builds a \"page\" by calling the other containers over the Docker network: one after another (chatty), or all at once (a BFF fanning out in parallel).",
    goal: "Run both modes and see the BFF finish much faster.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, NEED))) return;
      const ui = document.createElement("div");
      el.append(ui);
      ui.innerHTML = `
        <div class="row">
          <div>${slider("pc-calls", "Downstream calls", { min: 2, max: 20, value: 6 })}</div>
          <div>${slider("pc-ms", "Work per call", { min: 10, max: 300, step: 10, value: 50, unit: " ms" })}</div>
        </div>
        <div class="actions"><button class="btn ghost" data-mode="chatty">Run chatty</button><button class="btn" data-mode="bff">Run BFF</button><span data-goals></span></div>
        <div class="err" data-err></div>
        <div class="grid2" style="margin-top:10px"><div data-chatty></div><div data-bff></div></div>`;
      wireSliders(ui);
      const res = { chatty: null, bff: null };
      const goals = () => {
        const ok = res.chatty && res.bff && res.bff.totalMs < res.chatty.totalMs;
        $("[data-goals]", ui).innerHTML = chip(`BFF faster ${ok ? `(${(res.chatty.totalMs / Math.max(1, res.bff.totalMs)).toFixed(1)}×) ✓` : ""}`, ok ? "ok" : "");
        if (ok) ctx.done();
      };
      goals();
      // Waterfall: sequential calls start when the previous ends; parallel ones all start at 0.
      const waterfall = (r) => {
        const starts = [];
        let t = 0;
        for (const c of r.calls) { starts.push(r.mode === "bff" ? 0 : t); t += c.ms; }
        const span = Math.max(r.totalMs, ...r.calls.map((c, i) => starts[i] + c.ms), 1);
        return r.calls.map((c, i) => `<div style="display:grid;grid-template-columns:44px 1fr 54px;gap:6px;align-items:center;font-size:12px;margin:3px 0">
          <span class="mono">${esc(c.to)}</span>
          <div style="position:relative;height:14px;background:var(--chip);border-radius:3px">
            <div style="position:absolute;left:${(starts[i] / span) * 100}%;width:${Math.max(1, (c.ms / span) * 100)}%;top:0;bottom:0;border-radius:3px;background:${APP_COLORS[c.to] ?? "var(--accent)"}"></div></div>
          <span class="mono" style="text-align:right">${c.ms} ms</span></div>`).join("");
      };
      ui.addEventListener("click", (e) => {
        const b = e.target.closest("[data-mode]");
        if (!b) return;
        busy(b, async () => {
          $("[data-err]", ui).textContent = "";
          const mode = b.dataset.mode;
          try {
            const r = await ctx.api("/api/live/call", { path: `/page?mode=${mode}&calls=${+$("#pc-calls", ui).value}&ms=${+$("#pc-ms", ui).value}`, timeoutMs: 20000 });
            if (r.status !== 200) throw new Error(r.body?.error ?? `HTTP ${r.status}`);
            res[mode] = r.body;
            $(`[data-${mode}]`, ui).innerHTML = `<div class="card" style="padding:12px">
              <h3>${mode === "bff" ? "BFF (parallel)" : "Chatty (sequential)"}</h3>
              <p class="hint">Built by <b>${esc(r.body.server)}</b>, ${r.body.calls.length} real HTTP calls</p>
              <div class="stats" style="margin:0 0 8px">${stat(r.body.totalMs + " ms", "page latency")}</div>${waterfall(r.body)}</div>`;
            goals();
          } catch (x) { $("[data-err]", ui).textContent = x.message; }
        });
      });
    },
  },

  {
    title: `${LIVE}bulkheads inside a real container`,
    intro: "app1 has a slow <code>/export</code> (1.5 s) and a fast <code>/login</code> (20 ms). With one <b>shared</b> pool, a flood of exports takes every slot and logins wait. With <b>isolated</b> pools (same total), logins keep their own slots.",
    goal: "Run the flood in both modes and get isolated login latency at least 5× lower than shared.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, NEED))) return;
      const ui = document.createElement("div");
      el.append(ui);
      ui.innerHTML = `
        <div class="row">
          <div>${slider("bk-pool", "Total slots on app1", { min: 2, max: 12, value: 4 })}</div>
          <div>${slider("bk-exp", "Export requests (flood)", { min: 2, max: 30, value: 8 })}</div>
          <div>${slider("bk-login", "Login requests", { min: 1, max: 10, value: 3 })}</div>
        </div>
        <div class="actions"><button class="btn ghost" data-mode="shared">Run · shared pool</button><button class="btn" data-mode="isolated">Run · isolated pools</button><span data-goals></span></div>
        <div class="err" data-err></div>
        <div data-out></div>`;
      wireSliders(ui);
      const res = {};
      const goals = () => {
        const ok = res.shared && res.isolated && res.isolated * 5 <= res.shared;
        $("[data-goals]", ui).innerHTML = chip(`isolated ≥5× faster ${ok ? "✓" : ""}`, ok ? "ok" : "");
        if (ok) ctx.done();
      };
      goals();
      const render = () => {
        const max = Math.max(1, res.shared ?? 0, res.isolated ?? 0);
        $("[data-out]", ui).innerHTML = `<div style="margin-top:12px">
          ${res.shared !== undefined ? bar("Shared pool", res.shared, max, { unit: " ms", kind: "bad" }) : ""}
          ${res.isolated !== undefined ? bar("Isolated pools", res.isolated, max, { unit: " ms", kind: "ok" }) : ""}</div>
          <p class="hint">Worst login latency (p99) while the export flood runs on the same container.</p>`;
      };
      ui.addEventListener("click", (e) => {
        const b = e.target.closest("[data-mode]");
        if (!b) return;
        busy(b, async () => {
          $("[data-err]", ui).textContent = "";
          const mode = b.dataset.mode, pool = +$("#bk-pool", ui).value, nExp = +$("#bk-exp", ui).value, nLogin = +$("#bk-login", ui).value;
          try {
            const cfg = await ctx.api("/api/live/call", { target: "app1", method: "POST", path: `/bulkhead?mode=${mode}&pool=${pool}` });
            if (cfg.status !== 200) throw new Error(cfg.body?.error ?? `HTTP ${cfg.status}`);
            $("[data-out]", ui).innerHTML = `<p class="empty">Flooding app1 with ${nExp} exports, then sending ${nLogin} logins…</p>`;
            const flood = ctx.api("/api/live/fanout", { target: "app1", path: "/export", n: nExp, concurrency: nExp, timeoutMs: 30000 });
            await sleep(300);
            const login = await ctx.api("/api/live/fanout", { target: "app1", path: "/login", n: nLogin, concurrency: nLogin, timeoutMs: 30000 });
            await flood;
            res[mode] = login.p99;
            render();
            goals();
          } catch (x) { $("[data-err]", ui).textContent = x.message; }
        });
      });
      // Leave app1 in its default mode when the learner navigates away.
      ctx.onCleanup(() => { ctx.api("/api/live/call", { target: "app1", method: "POST", path: "/bulkhead?mode=shared&pool=4" }).catch(() => {}); });
    },
  },
];
