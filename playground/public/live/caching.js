import { $, esc, busy, chip, slider, wireSliders, fmt } from "../lib.js";
import { LIVE, liveGuard } from "./common.js";
import liveInfra from "../lessons/live-infra.js";

const POLICIES = [
  ["noeviction", "noeviction: refuse new writes when full"],
  ["allkeys-lru", "allkeys-lru: evict least recently used"],
  ["allkeys-lfu", "allkeys-lfu: evict least frequently used"],
  ["allkeys-random", "allkeys-random: evict any key"],
];

export default [
  { ...liveInfra.labs[2], title: LIVE + "Real cache: Redis in front of Postgres" },

  {
    title: LIVE + "Redis under memory pressure",
    intro: "Give Redis a small memory budget, keep a few <b>hot</b> keys in constant use, and pour in thousands of <b>cold</b> keys. The eviction policy decides what survives. Redis approximates LRU: it samples a handful of keys and evicts the oldest of the sample, instead of tracking a perfect order.",
    goal: "Run <b>noeviction</b> plus at least two eviction policies, and compare how many hot keys survive.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["redis"]))) return;
      const runs = [];
      const ui = document.createElement("div");
      ui.innerHTML = `
        <label for="le-policy">Eviction policy</label>
        <select id="le-policy">${POLICIES.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join("")}</select>
        <div class="row">
          <div>${slider("le-mb", "Data budget", { min: 1, max: 8, value: 1, unit: " MB" })}</div>
          <div>${slider("le-hot", "Hot keys (read constantly)", { min: 10, max: 200, step: 10, value: 50 })}</div>
        </div>
        <div class="row">
          <div>${slider("le-cold", "Cold keys (written once)", { min: 1000, max: 10000, step: 500, value: 4000 })}</div>
          <div>${slider("le-size", "Value size", { min: 128, max: 2048, step: 128, value: 512, unit: " B" })}</div>
        </div>
        <div class="actions"><button class="btn" data-run>Run experiment</button><span class="hint" data-msg style="margin:0"></span><span data-goal></span></div>
        <div class="err" data-err></div>
        <table style="margin-top:10px"><thead><tr><th>Policy</th><th>Budget</th><th>Keys evicted</th><th>Writes refused (OOM)</th><th>Hot keys surviving</th><th>Hits / misses</th></tr></thead><tbody data-rows></tbody></table>
        <p class="hint" style="margin-top:8px">Each run empties Redis first and puts it back to normal afterwards, so the Redis cache lab above starts cold again.</p>`;
      el.append(ui);
      wireSliders(ui);
      const err = (m) => ($("[data-err]", ui).textContent = m);
      const goal = () => {
        const policies = new Set(runs.map((r) => r.policy));
        const evicting = [...policies].filter((p) => p !== "noeviction").length;
        const ok = policies.has("noeviction") && evicting >= 2;
        $("[data-goal]", ui).innerHTML = chip(`noeviction ${policies.has("noeviction") ? "✓" : ""}`, policies.has("noeviction") ? "ok" : "") + chip(`eviction policies run: ${evicting}/2`, evicting >= 2 ? "ok" : "");
        if (ok) ctx.done();
      };
      const render = () => {
        $("[data-rows]", ui).innerHTML = runs.length ? runs.map((r) => `<tr>
          <td class="mono"><b>${esc(r.policy)}</b></td><td>${r.maxmemoryMb} MB</td><td class="mono">${fmt(r.evicted)}</td>
          <td>${r.oomErrors ? chip(fmt(r.oomErrors), "bad") : chip("0", "ok")}</td>
          <td>${chip(`${r.hotAlive} / ${r.hotKeys}`, r.hotAlive === r.hotKeys ? "ok" : r.hotAlive >= r.hotKeys * 0.7 ? "warn" : "bad")}</td>
          <td class="mono">${fmt(r.hits)} / ${fmt(r.misses)}</td></tr>`).join("")
          : `<tr><td colspan="6" class="empty">No runs yet. Try noeviction first, then allkeys-lfu and allkeys-random.</td></tr>`;
      };
      render();
      goal();
      $("[data-run]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        const t0 = Date.now();
        const tick = setInterval(() => ($("[data-msg]", ui).textContent = `Filling Redis… ${Math.round((Date.now() - t0) / 1000)} s (usually ~10 s)`), 500);
        ctx.onCleanup(() => clearInterval(tick));
        try {
          const r = await ctx.api("/api/live/redis/evict", {
            policy: $("#le-policy", ui).value, maxmemoryMb: +$("#le-mb", ui).value, hotKeys: +$("#le-hot", ui).value,
            coldKeys: +$("#le-cold", ui).value, valueBytes: +$("#le-size", ui).value,
          });
          runs.unshift(r);
          render();
          $("[data-msg]", ui).textContent = r.policy === "noeviction"
            ? `noeviction kept every hot key but refused ${fmt(r.oomErrors)} writes: the cache is full and stays full.`
            : `${r.policy} made room by evicting ${fmt(r.evicted)} keys; ${r.hotAlive} of ${r.hotKeys} hot keys survived.`;
          goal();
        } catch (x) { err(x.message); $("[data-msg]", ui).textContent = ""; }
        finally { clearInterval(tick); }
      }));
    },
  },
];
