import { $, esc, busy, stat, chip, bar, slider, wireSliders, fmt } from "../lib.js";
import { LIVE, liveGuard, liveStatus, APPS } from "./common.js";

const STEPS = [1, 2, 4, 8, 16, 32];

export default [
  {
    title: `${LIVE}find the saturation point`,
    intro: "Load-test a CPU-bound endpoint (<code>/cpu</code>) through the real Nginx load balancer with more and more concurrent clients. Then stop app2 and app3 and run it again on one server.",
    goal: "Run the sweep with <b>1 app</b> running and with <b>3 apps</b> running, and see the higher maximum throughput with 3.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["lb", "app1", "app2", "app3"]))) return;
      const runs = {}; // running-app count → [{c, rps, p99, errors}]
      const body = document.createElement("div");
      el.append(body);
      body.innerHTML = `
        <div class="row">
          <div>${slider("ls-cpu", "CPU work per request", { min: 5, max: 50, step: 5, value: 20, unit: " ms" })}</div>
        </div>
        <div class="actions">
          <span data-apps></span>
          <button class="btn ghost small" data-one>Scale in: stop app2 + app3</button>
          <button class="btn ghost small" data-all>Start all apps</button>
        </div>
        <div class="actions"><button class="btn" data-run>Run sweep (concurrency ${STEPS.join(", ")})</button><span data-goals></span></div>
        <div class="err" data-err></div>
        <div data-out></div>
        <p class="hint" style="margin-top:10px">Why p99 climbs: each container runs JavaScript on <b>one thread</b>, so a container can do only one <code>/cpu</code> request at a time.
        Once every container is busy, extra requests wait in line. Throughput stops growing (you've hit capacity) while latency keeps rising. Adding containers raises the ceiling: that's horizontal scaling.</p>`;
      wireSliders(body);
      const err = (m) => ($("[data-err]", body).textContent = m);

      const runningApps = async () => {
        const s = await liveStatus(ctx, { fresh: true });
        return s.containers.filter((c) => APPS.includes(c.service) && c.state === "running").map((c) => c.service);
      };
      const showApps = async () => {
        const up = await runningApps();
        $("[data-apps]", body).innerHTML = APPS.map((a) => chip(a, up.includes(a) ? "ok" : "bad")).join("") + ` <span class="hint" style="margin:0">${up.length} running</span>`;
        return up;
      };
      const goals = () => {
        const max = (k) => (runs[k] ? Math.max(...runs[k].map((r) => r.rps)) : null);
        const one = max(1), three = max(3);
        const ok = one !== null && three !== null && three > one * 1.3;
        $("[data-goals]", body).innerHTML = chip(`1 app ${one !== null ? `max ${one} req/s ✓` : ""}`, one !== null ? "ok" : "") +
          chip(`3 apps ${three !== null ? `max ${three} req/s ✓` : ""}`, three !== null ? "ok" : "") +
          (one !== null && three !== null ? chip(ok ? `${(three / one).toFixed(1)}× more throughput ✓` : "3 apps should beat 1: try again", ok ? "ok" : "warn") : "");
        if (ok) ctx.done();
      };
      const render = () => {
        const all = Object.values(runs).flat();
        const maxRps = Math.max(1, ...all.map((r) => r.rps));
        const maxP99 = Math.max(1, ...all.map((r) => r.p99));
        $("[data-out]", body).innerHTML = Object.keys(runs).sort().map((k) => `
          <h4 style="margin:16px 0 4px">${k} app${k === "1" ? "" : "s"} running</h4>
          <table><thead><tr><th>Concurrent clients</th><th>Throughput</th><th>p99 latency</th><th>Errors</th></tr></thead><tbody>
          ${runs[k].map((r) => `<tr><td class="mono">${r.c}</td>
            <td style="min-width:160px">${bar("", r.rps, maxRps, { unit: " req/s", kind: k === "1" ? "warn" : "ok" })}</td>
            <td style="min-width:160px">${bar("", r.p99, maxP99, { unit: " ms", kind: "bad" })}</td>
            <td class="mono">${r.errors}</td></tr>`).join("")}</tbody></table>`).join("") || "";
      };

      await showApps();
      goals();

      $("[data-one]", body).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        try { for (const a of ["app2", "app3"]) await ctx.api("/api/live/container", { service: a, action: "stop" }); } catch (x) { err(x.message); }
        await showApps();
      }));
      $("[data-all]", body).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        const s = await liveStatus(ctx, { fresh: true });
        try {
          for (const a of APPS) {
            const c = s.containers.find((x) => x.service === a);
            if (c?.state === "paused") await ctx.api("/api/live/container", { service: a, action: "unpause" });
            else if (c?.state !== "running") await ctx.api("/api/live/container", { service: a, action: "start" });
          }
        } catch (x) { err(x.message); }
        await showApps();
      }));
      $("[data-run]", body).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        const up = await showApps();
        if (!up.length) return err("No app containers are running. Press “Start all apps”.");
        const cpuMs = +$("#ls-cpu", body).value;
        const key = up.length;
        runs[key] = [];
        for (const c of STEPS) {
          $("[data-goals]", body).innerHTML = chip(`running: ${c} concurrent clients…`, "info");
          try {
            const r = await ctx.api("/api/live/burst", { path: "cpu", cpuMs, n: Math.min(200, Math.max(30, c * 6)), concurrency: c });
            runs[key].push({ c, rps: r.rps, p99: r.p99, errors: r.errors });
          } catch (x) { err(x.message); break; }
          render();
        }
        goals();
      }));
    },
  },
];
