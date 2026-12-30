import { $, esc, busy, stat, chip, slider, wireSliders, fmt } from "../lib.js";
import { LIVE, APPS, liveGuard } from "./common.js";

const NEEDED = ["lb", "app1", "app2", "app3", "redis", "db"];

export default [
  {
    title: LIVE + "Docker's real DNS",
    intro: "Every container asks Docker's built-in DNS server (<code>127.0.0.11</code>) to turn names like <code>redis</code> into IP addresses. Stop a container and its name disappears from DNS.",
    goal: "Stop a container, look it up again, and see its name fail to resolve. Then start it back up.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, NEEDED))) return;
      const seen = { failedWhileStopped: false };
      const ui = document.createElement("div");
      ui.innerHTML = `
        <div class="row">
          <div><label for="ld-from">Ask from container</label><select id="ld-from">${APPS.map((a) => `<option>${a}</option>`).join("")}</select></div>
          <div><label for="ld-victim">Container to stop</label><select id="ld-victim"><option>app3</option><option>app2</option><option>redis-replica</option><option>edge</option></select></div>
        </div>
        <div class="actions">
          <button class="btn" data-lookup>Look up all names</button>
          <button class="btn ghost" data-stop>Stop it</button>
          <button class="btn ghost" data-start>Start it</button>
          <span data-goal></span>
        </div>
        <div class="err" data-err></div>
        <div data-out></div>`;
      el.append(ui);
      const err = (m) => ($("[data-err]", ui).textContent = m);
      const goal = () => {
        $("[data-goal]", ui).innerHTML = chip(`name failed while stopped ${seen.failedWhileStopped ? "✓" : ""}`, seen.failedWhileStopped ? "ok" : "");
        if (seen.failedWhileStopped) ctx.done();
      };
      goal();

      // Keep "ask from" and "victim" different so the lookup itself still works.
      const fix = () => {
        const from = $("#ld-from", ui), victim = $("#ld-victim", ui).value;
        if (from.value === victim) from.value = APPS.find((a) => a !== victim);
      };
      $("#ld-victim", ui).addEventListener("change", fix);
      $("#ld-from", ui).addEventListener("change", () => {
        if ($("#ld-from", ui).value === $("#ld-victim", ui).value) $("#ld-victim", ui).value = $("#ld-from", ui).value === "app3" ? "app2" : "app3";
      });
      fix();

      const lookup = async () => {
        err("");
        $("[data-out]", ui).innerHTML = `<p class="empty">Asking Docker's DNS… (the failing lookup takes a few seconds to time out)</p>`;
        const [r, net, st] = await Promise.all([
          ctx.api("/api/live/call", { target: $("#ld-from", ui).value, path: "/dns", timeoutMs: 20000 }),
          ctx.api("/api/live/network").catch(() => ({ containers: [] })),
          ctx.api("/api/live/status"),
        ]);
        if (r.status !== 200) throw new Error(r.body?.error ?? `HTTP ${r.status}`);
        const ipOf = Object.fromEntries(net.containers.map((c) => [c.name, c.ip]));
        const stateOf = Object.fromEntries(st.containers.map((c) => [c.service, c.state]));
        const rows = r.body.lookups.map((l) => {
          const match = l.ips ? (ipOf[l.name] ? (l.ips.includes(ipOf[l.name]) ? chip("matches network", "ok") : chip("differs", "warn")) : "") : "";
          const state = stateOf[l.name];
          return `<tr><td class="mono"><b>${esc(l.name)}</b>${state && state !== "running" ? ` ${chip(state, "bad")}` : ""}</td>
            <td class="mono">${l.ips ? esc(l.ips.join(", ")) : chip(l.error ?? "failed", "bad")}</td>
            <td class="mono">${fmt(l.ms, 2)} ms</td><td>${match}</td></tr>`;
        }).join("");
        $("[data-out]", ui).innerHTML = `
          <div class="stats">${stat(r.body.resolver || "?", "resolver (Docker's embedded DNS)")}${stat(r.body.server, "asked from")}${stat(r.body.lookups.filter((l) => l.ips).length + " / " + r.body.lookups.length, "names resolved")}</div>
          <table style="margin-top:10px"><thead><tr><th>Name</th><th>IP address</th><th>Lookup</th><th>vs docker network</th></tr></thead><tbody>${rows}</tbody></table>
          <p class="hint" style="margin-top:8px"><code>does-not-exist</code> always fails: no container has that name, so DNS answers "not found" (ENOTFOUND). Lookups are fast because the resolver runs on the same machine.</p>`;
        // Goal: a stopped container's name fails to resolve.
        for (const l of r.body.lookups) if (!l.ips && stateOf[l.name] && stateOf[l.name] !== "running") seen.failedWhileStopped = true;
        goal();
      };

      $("[data-lookup]", ui).addEventListener("click", (e) => busy(e.target, () => lookup().catch((x) => err(x.message))));
      for (const [sel, action] of [["[data-stop]", "stop"], ["[data-start]", "start"]]) {
        $(sel, ui).addEventListener("click", (e) => busy(e.target, async () => {
          err("");
          try {
            await ctx.api("/api/live/container", { service: $("#ld-victim", ui).value, action });
            await lookup();
          } catch (x) { err(x.message); }
        }));
      }
    },
  },

  {
    title: LIVE + "A real CDN edge (Nginx proxy_cache)",
    intro: "An Nginx <b>edge cache</b> sits in front of the load balancer (the \"origin\"). The origin is slow (250 ms) and says how long a response may be cached. The edge stamps each response with <code>X-Cache-Status</code>: MISS, HIT or EXPIRED.",
    goal: "Get a MISS then a HIT that is at least 10× faster. Then see either a TTL expiry (EXPIRED) or a new version bypass the cache.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["edge", ...NEEDED]))) return;
      const seen = { missMs: null, fastHit: false, expiry: false, versioned: false };
      let version = 1;
      const hitVersions = new Set();
      const log = [];
      const ui = document.createElement("div");
      ui.innerHTML = `
        <div class="row">
          <div><label for="lc-asset">Asset</label><input id="lc-asset" value="logo.png" class="mono"></div>
          <div>${slider("lc-ttl", "Cache TTL (max-age)", { min: 0, max: 60, value: 10, unit: " s" })}</div>
        </div>
        <div class="actions">
          <button class="btn" data-edge>Request via edge</button>
          <button class="btn ghost" data-origin>Request origin directly</button>
          <button class="btn ghost" data-version>Publish new version</button>
          <button class="btn ghost" data-purge>Purge edge cache</button>
        </div>
        <div class="actions"><button class="btn ghost" data-burst>Burst 50 at a cold asset</button><span data-goal></span></div>
        <div class="err" data-err></div>
        <div data-burst-out></div>
        <table style="margin-top:10px"><thead><tr><th>Via</th><th>URL</th><th>Cache</th><th>Time</th><th>Version</th><th>Generated</th></tr></thead><tbody data-log></tbody></table>`;
      el.append(ui);
      wireSliders(ui);
      const err = (m) => ($("[data-err]", ui).textContent = m);
      const goal = () => {
        const a = seen.fastHit, b = seen.expiry || seen.versioned;
        $("[data-goal]", ui).innerHTML = chip(`MISS → HIT ≥10× faster ${a ? "✓" : ""}`, a ? "ok" : "") + chip(`expiry or new version ${b ? "✓" : ""}`, b ? "ok" : "");
        if (a && b) ctx.done();
      };
      goal();
      const cacheChip = (c) => (c ? chip(c, c === "HIT" ? "ok" : c === "MISS" ? "warn" : c === "EXPIRED" ? "info" : "") : chip("no edge", ""));
      const path = () => `/asset/${encodeURIComponent($("#lc-asset", ui).value.replace(/[^\w.-]/g, "") || "logo.png")}?ttl=${$("#lc-ttl", ui).value}&v=${version}`;
      const renderLog = () => {
        $("[data-log]", ui).innerHTML = log.slice(0, 15).map((r) => `<tr><td>${r.via}</td><td class="mono" style="font-size:12px">${esc(r.path)}</td>
          <td>${cacheChip(r.cache)}</td><td class="mono">${fmt(r.ms, 1)} ms</td><td class="mono">v${esc(r.version ?? "?")}</td>
          <td class="mono" style="font-size:12px">${r.generatedAt ? new Date(r.generatedAt).toLocaleTimeString() : "—"}</td></tr>`).join("");
      };
      const request = async (target) => {
        err("");
        const p = path();
        const r = await ctx.api("/api/live/call", { target, path: p });
        if (r.status !== 200) throw new Error(r.body?.error ?? `HTTP ${r.status}`);
        const row = { via: target === "edge" ? "edge" : "origin", path: p, cache: r.headers.cache, ms: r.ms, version: r.body.version, generatedAt: r.body.generatedAt };
        log.unshift(row);
        renderLog();
        if (target === "edge") {
          if (row.cache === "MISS" || row.cache === "EXPIRED") seen.missMs = row.ms;
          if (row.cache === "HIT" && seen.missMs && seen.missMs >= row.ms * 10) seen.fastHit = true;
          if (row.cache === "EXPIRED") seen.expiry = true;
          if (row.cache === "HIT") hitVersions.add(version);
          // A new version is a new URL, so the edge must go to the origin even though the old one is cached.
          if (row.cache === "MISS" && [...hitVersions].some((v) => v < version)) seen.versioned = true;
          goal();
        }
      };
      $("[data-edge]", ui).addEventListener("click", (e) => busy(e.target, () => request("edge").catch((x) => err(x.message))));
      $("[data-origin]", ui).addEventListener("click", (e) => busy(e.target, () => request("lb").catch((x) => err(x.message))));
      $("[data-version]", ui).addEventListener("click", () => {
        version++;
        log.unshift({ via: "—", path: `published v${version}: the URL now ends in v=${version}`, cache: "", ms: 0, version, generatedAt: null });
        renderLog();
      });
      $("[data-purge]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        try { await ctx.api("/api/live/edge/purge", {}); log.unshift({ via: "—", path: "edge cache purged: every key is cold", cache: "", ms: 0, version: null, generatedAt: null }); renderLog(); }
        catch (x) { err(x.message); }
      }));
      $("[data-burst]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        $("[data-burst-out]", ui).innerHTML = `<p class="empty">Sending 50 simultaneous requests for an asset nobody has requested yet…</p>`;
        try {
          const p = `/asset/burst-${Date.now().toString(36)}.jpg?ttl=${Math.max(5, +$("#lc-ttl", ui).value)}&v=1`;
          const r = await ctx.api("/api/live/fanout", { target: "edge", path: p, n: 50, concurrency: 50 });
          const misses = (r.byCache.MISS ?? 0) + (r.byCache.EXPIRED ?? 0);
          $("[data-burst-out]", ui).innerHTML = `<div class="stats">${stat(r.n, "requests at once")}${stat(misses, "went to the origin")}${stat(r.byCache.HIT ?? 0, "served by the edge")}${stat(r.p50 + " ms", "p50")}</div>
            <p class="hint" style="margin-top:8px"><code>proxy_cache_lock on</code> lets only one request fetch a cold key from the origin; the other ${r.n - misses} wait for it and get the cached copy. Without it, all ${r.n} would hit the origin at once (a stampede).</p>`;
        } catch (x) { $("[data-burst-out]", ui).innerHTML = ""; err(x.message); }
      }));
      renderLog();
    },
  },
];
