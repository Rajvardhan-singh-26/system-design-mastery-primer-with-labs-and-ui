import { $, esc, busy, stat, chip, slider, wireSliders, fmt } from "../lib.js";
import { LIVE, liveGuard, liveStatus, APPS, squares } from "./common.js";

const nines = (a) => (a >= 1 ? "no failures seen" : a <= 0 ? "0" : (-Math.log10(1 - a)).toFixed(1));
const downtime = (a) => {
  const min = (1 - a) * 365 * 24 * 60;
  return min < 1 ? `${Math.round(min * 60)} s` : min < 120 ? `${fmt(min, 1)} min` : min < 2880 ? `${fmt(min / 60, 1)} h` : `${fmt(min / 1440, 1)} days`;
};

export default [
  {
    title: `${LIVE}measure your nines`,
    intro: "Probe a real endpoint several times a second and count the failures. Break containers while the probe runs and see what your users would see.",
    goal: "① Probe the <b>load balancer</b>, stop or pause an app during the probe, and still get <b>100%</b>. ② Probe <b>app1 directly</b> while it's stopped and see availability drop below 100%.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["lb", "app1", "app2", "app3"]))) return;
      const seen = { lb: false, single: false };
      let chaosDuringProbe = false, poll = null, lastId = null, judged = null;
      const body = document.createElement("div");
      el.append(body);
      body.innerHTML = `
        <div class="row">
          <div><label for="la-target">Probe target</label>
            <select id="la-target"><option value="lb">Load balancer (app1–app3 behind Nginx)</option><option value="app1">app1 only (no load balancer)</option></select></div>
          <div>${slider("la-sec", "Duration", { min: 10, max: 60, step: 5, value: 30, unit: " s" })}</div>
        </div>
        <div class="actions"><button class="btn" data-start>Start probe</button><button class="btn ghost" data-stop>Stop</button><span data-goals></span></div>
        <label style="margin-top:14px">Chaos (use while the probe runs)</label>
        <table><tbody data-chaos></tbody></table>
        <p class="hint" style="margin-top:6px"><b>Stop</b> = the server crashes (connections refused, fast failure). <b>Pause</b> = the server hangs: each probe waits up to the 2 s timeout before failing, so failures arrive slowly.</p>
        <div class="err" data-err></div>
        <div data-out></div>`;
      wireSliders(body);
      const err = (m) => ($("[data-err]", body).textContent = m);
      const goals = () => {
        $("[data-goals]", body).innerHTML = chip(`① LB survives chaos ${seen.lb ? "✓" : ""}`, seen.lb ? "ok" : "") + chip(`② single server fails ${seen.single ? "✓" : ""}`, seen.single ? "ok" : "");
        if (seen.lb && seen.single) ctx.done();
      };
      const renderChaos = async () => {
        const s = await liveStatus(ctx, { fresh: true });
        $("[data-chaos]", body).innerHTML = APPS.map((a) => {
          const st = s.containers.find((c) => c.service === a)?.state ?? "missing";
          const acts = st === "running" ? ["stop", "pause"] : st === "paused" ? ["unpause"] : ["start"];
          return `<tr><td class="mono">${a}</td><td>${chip(st, st === "running" ? "ok" : st === "paused" ? "warn" : "bad")}</td>
            <td>${acts.map((x) => `<button class="btn ghost small" data-svc="${a}" data-act="${x}">${x}</button>`).join(" ")}</td></tr>`;
        }).join("");
      };
      const render = (p) => {
        if (!p) return;
        const a = p.availability ?? 1;
        $("[data-out]", body).innerHTML = `
          <div class="stats">${stat(p.total, "probes")}${stat(p.total - p.ok, "failed")}${stat(p.availability === null ? "—" : `${(a * 100).toFixed(2)}%`, "availability")}
            ${stat(p.availability === null ? "—" : nines(a), "nines")}${stat(p.availability === null ? "—" : downtime(a), "downtime / year at this rate")}</div>
          <p class="hint" style="margin-top:12px">${p.running ? "Probing" : "Finished probing"} <b>${esc(p.target)}</b>. One square per probe (green ok, red failed):</p>
          ${squares(p.samples.slice(-600), (x) => (x.ok ? "var(--ok)" : "var(--bad)"), (x) => `${(x.t / 1000).toFixed(1)}s · ${x.ok ? x.server : `failed (${x.status || "timeout"})`} · ${Math.round(x.ms)} ms`)}`;
        if (!p.running && judged !== p.id) {
          judged = p.id;
          if (p.target === "lb" && p.total > 0 && p.ok === p.total && chaosDuringProbe) seen.lb = true;
          if (p.target !== "lb" && p.total > 0 && p.ok < p.total) seen.single = true;
          goals();
        }
      };
      const tick = async () => {
        try { const r = await ctx.api("/api/live/probe"); render(r.probe); if (r.probe && !r.probe.running) { clearInterval(poll); poll = null; renderChaos(); } }
        catch (x) { err(x.message); }
      };
      const startPolling = () => { clearInterval(poll); poll = setInterval(tick, 500); };
      ctx.onCleanup(() => clearInterval(poll));

      await renderChaos();
      goals();
      // Pick up a probe that's already running (e.g. after navigating away and back).
      const cur = await ctx.api("/api/live/probe").catch(() => ({}));
      if (cur.probe) { lastId = cur.probe.id; render(cur.probe); if (cur.probe.running) startPolling(); }

      $("[data-start]", body).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        try {
          const r = await ctx.api("/api/live/probe/start", { target: $("#la-target", body).value, seconds: +$("#la-sec", body).value, intervalMs: 200 });
          chaosDuringProbe = false;
          lastId = r.probe.id;
          render(r.probe);
          startPolling();
        } catch (x) { err(x.message); }
      }));
      $("[data-stop]", body).addEventListener("click", async () => { try { await ctx.api("/api/live/probe/stop", {}); tick(); } catch (x) { err(x.message); } });
      body.addEventListener("click", (e) => {
        const b = e.target.closest("[data-svc]");
        if (!b) return;
        busy(b, async () => {
          err("");
          try {
            await ctx.api("/api/live/container", { service: b.dataset.svc, action: b.dataset.act });
            if (poll && (b.dataset.act === "stop" || b.dataset.act === "pause")) chaosDuringProbe = true;
          } catch (x) { err(x.message); }
          await renderChaos();
        });
      });
      void lastId;
    },
  },
];
