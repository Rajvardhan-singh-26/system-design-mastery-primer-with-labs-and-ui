import { $, esc, busy, stat, chip, slider, wireSliders } from "../lib.js";
import { liveGuard, LIVE, APPS, APP_COLORS } from "./common.js";

// A real job queue: a Redis list ("jobs") consumed by worker loops inside app1..app3.
export default [
  {
    title: `${LIVE}a real job queue (Redis + worker containers)`,
    intro: "Jobs go into a real Redis list. Worker loops inside the 3 app containers pop them with <code>BRPOP</code> and process them. Watch the queue depth live.",
    goal: "① Overload the queue (depth ≥ 20), then add workers until it drains to 0. ② With idempotency <b>off</b>, send duplicates and see more charges than jobs; turn it <b>on</b> and see one charge per job.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["lb", "app1", "app2", "app3", "redis"]))) return;

      const ui = document.createElement("div");
      el.append(ui);
      ui.innerHTML = `
        <div class="grid2">
          <div>
            ${slider("aq-workers", "Workers per container", { min: 0, max: 8, value: 1 })}
            ${slider("aq-ms", "Job duration", { min: 20, max: 1000, step: 20, value: 200, unit: " ms" })}
            <div class="actions" style="margin-top:6px">
              <label style="margin:0;text-transform:none;display:flex;gap:6px;align-items:center"><input type="checkbox" data-idem checked> idempotent consumers</label>
            </div>
            <div class="actions"><button class="btn ghost" data-apply>Apply to all containers</button></div>
          </div>
          <div>
            ${slider("aq-n", "Jobs to produce", { min: 10, max: 1000, step: 10, value: 200 })}
            ${slider("aq-dup", "Duplicate rate (redeliveries)", { min: 0, max: 50, step: 5, value: 0, unit: "%" })}
            ${slider("aq-max", "Back-pressure cap (0 = unbounded)", { min: 0, max: 500, step: 10, value: 0 })}
            <div class="actions"><button class="btn" data-produce>Produce jobs</button><button class="btn ghost" data-reset>Reset queue</button><button class="btn ghost" data-defaults>Reset to defaults</button></div>
          </div>
        </div>
        <div class="err" data-err></div>
        <div data-goals style="margin:8px 0"></div>
        <div class="stats" data-stats></div>
        <p class="hint" style="margin:12px 0 4px">Queue depth, last 60 s</p>
        <svg data-chart viewBox="0 0 600 120" preserveAspectRatio="none" style="width:100%;height:120px;background:var(--panel-2);border:1px solid var(--line);border-radius:8px"></svg>
        <table style="margin-top:10px"><thead><tr><th>Container</th><th>Workers</th><th>Busy</th><th>Processed</th><th>Duplicates skipped</th><th>Charges</th></tr></thead><tbody data-apps></tbody></table>
        <p class="hint" data-last style="margin-top:8px"></p>`;
      wireSliders(ui);
      const err = (m) => ($("[data-err]", ui).textContent = m);
      const history = []; // {t, depth}
      const seen = { overload: false, scaledAfterOverload: false, drained: false, double: false, fixed: false };
      let idemBaseline = null; // global counters when a produce ran with idempotency on
      let lastStats = null;

      const goals = () => {
        const a = seen.drained, b = seen.double && seen.fixed;
        $("[data-goals]", ui).innerHTML =
          chip(`overload seen ${seen.overload ? "✓" : ""}`, seen.overload ? "ok" : "") +
          chip(`drained after adding workers ${a ? "✓" : ""}`, a ? "ok" : "") +
          chip(`double charges seen ${seen.double ? "✓" : ""}`, seen.double ? "ok" : "") +
          chip(`idempotency fixed it ${seen.fixed ? "✓" : ""}`, seen.fixed ? "ok" : "");
        if (a && b) ctx.done();
      };
      goals();

      const configure = (params) => Promise.all(APPS.map((a) =>
        ctx.api("/api/live/call", { target: a, method: "POST", path: `/queue/config?${params}` })));

      const draw = () => {
        const now = Date.now();
        const pts = history.filter((h) => now - h.t <= 60_000);
        const max = Math.max(10, ...pts.map((p) => p.depth));
        const line = pts.map((p) => `${(600 - ((now - p.t) / 60_000) * 600).toFixed(1)},${(115 - (p.depth / max) * 105).toFixed(1)}`).join(" ");
        $("[data-chart]", ui).innerHTML = `
          <text x="6" y="14" style="fill:var(--muted);font:11px var(--mono)">${max}</text>
          <text x="6" y="114" style="fill:var(--muted);font:11px var(--mono)">0</text>
          ${pts.length > 1 ? `<polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/>` : ""}`;
      };

      const poll = async () => {
        try {
          const [q, st] = await Promise.all([ctx.api("/api/live/call", { path: "/queue/stats" }), ctx.api("/api/live/stats")]);
          if (q.status !== 200) return err(q.body?.error ?? `queue stats failed (${q.status})`);
          const s = q.body;
          lastStats = s;
          history.push({ t: Date.now(), depth: s.depth });
          while (history.length && Date.now() - history[0].t > 65_000) history.shift();
          const totalWorkers = APPS.reduce((n, a) => n + (st[a]?.queue?.workers ?? 0), 0);
          const busyNow = APPS.reduce((n, a) => n + (st[a]?.queue?.busy ?? 0), 0);
          $("[data-stats]", ui).innerHTML = stat(s.depth, "jobs waiting") + stat(`${busyNow}/${totalWorkers}`, "workers busy") +
            stat(s.processed, "unique jobs processed") + stat(s.duplicates, "duplicates seen") + stat(s.sideEffects, "charges made");
          $("[data-apps]", ui).innerHTML = APPS.map((a) => {
            const qq = st[a]?.queue;
            return qq ? `<tr><td><b style="color:${APP_COLORS[a]}">${a}</b></td><td>${qq.workers}</td><td>${qq.busy}</td><td>${qq.processed}</td><td>${qq.duplicates}</td><td>${qq.sideEffects}</td></tr>`
              : `<tr><td><b>${a}</b></td><td colspan="5">${chip("not responding", "bad")}</td></tr>`;
          }).join("");
          draw();

          // Goal ①
          if (s.depth >= 20) seen.overload = true;
          if (seen.overload && seen.scaledAfterOverload && s.depth === 0 && busyNow === 0) seen.drained = true;
          // Goal ②
          if (!$("[data-idem]", ui).checked && s.sideEffects > s.processed) seen.double = true;
          if (idemBaseline && s.depth === 0 && busyNow === 0) {
            const dp = s.processed - idemBaseline.processed, dd = s.duplicates - idemBaseline.duplicates, ds = s.sideEffects - idemBaseline.sideEffects;
            if (dp > 0 && dd > 0 && ds === dp && seen.double) seen.fixed = true;
            idemBaseline = null;
          }
          goals();
        } catch (e) { err(e.message); }
      };
      poll();
      const timer = setInterval(poll, 500);

      $("[data-apply]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        try {
          const workers = +$("#aq-workers", ui).value;
          await configure(`workers=${workers}&jobMs=${+$("#aq-ms", ui).value}&idempotent=${$("[data-idem]", ui).checked ? 1 : 0}`);
          if (seen.overload) seen.scaledAfterOverload = true;
          $("[data-last]", ui).textContent = `Applied: ${workers} worker(s) per container (${workers * 3} total).`;
        } catch (x) { err(x.message); }
      }));
      $("[data-idem]", ui).addEventListener("change", async (e) => {
        try { await configure(`idempotent=${e.target.checked ? 1 : 0}`); } catch (x) { err(x.message); }
      });
      $("[data-produce]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        try {
          const n = +$("#aq-n", ui).value, dup = +$("#aq-dup", ui).value / 100, max = +$("#aq-max", ui).value;
          if ($("[data-idem]", ui).checked && dup > 0 && lastStats) idemBaseline = { ...lastStats };
          const r = await ctx.api("/api/live/call", { method: "POST", path: `/queue/produce?n=${n}&ms=${+$("#aq-ms", ui).value}&dup=${dup}&max=${max}` });
          if (r.status !== 200) return err(r.body?.error ?? `produce failed (${r.status})`);
          const b = r.body;
          $("[data-last]", ui).innerHTML = `Pushed <b>${b.pushed}</b> jobs (${b.duplicatesSent} duplicates)` +
            (b.rejected ? `, <b>${b.rejected} rejected</b> by back pressure (cap ${max})` : "") + `. Queue depth now ${b.depth}.`;
        } catch (x) { err(x.message); }
      }));
      $("[data-reset]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        try { await ctx.api("/api/live/call", { method: "POST", path: "/queue/reset" }); history.length = 0; idemBaseline = null; }
        catch (x) { err(x.message); }
      }));
      $("[data-defaults]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        try {
          await configure("workers=1&jobMs=200&idempotent=1");
          $("[data-idem]", ui).checked = true;
          for (const [id, v] of [["aq-workers", 1], ["aq-ms", 200]]) { $(`#${id}`, ui).value = v; $(`#${id}-out`, ui).textContent = v + (id === "aq-ms" ? " ms" : ""); }
          $("[data-last]", ui).textContent = "Back to defaults: 1 worker per container, 200 ms jobs, idempotent.";
        } catch (x) { err(x.message); }
      }));

      ctx.onCleanup(() => clearInterval(timer)); // async mount: a returned function would be ignored
    },
  },
];
