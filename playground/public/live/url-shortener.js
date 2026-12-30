import { $, esc, busy, stat, chip } from "../lib.js";
import { liveGuard, LIVE, liveStatus, APP_COLORS } from "./common.js";

// The real shortener: Postgres sequence → base62 code, Redis read cache, 302 redirects via Nginx.
export default [
  {
    title: `${LIVE}the real shortener (Postgres + Redis + Nginx)`,
    intro: "Codes come from one Postgres sequence (base62-encoded), so the 3 app containers never hand out the same code. Redirects are real <code>302</code>s through Nginx, and reads are cached in Redis.",
    goal: "Create a link, resolve it twice (first from the <b>db</b>, then from the <b>cache</b>), and follow it in your browser.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["lb", "app1", "app2", "app3", "redis", "db"]))) return;
      const lbBase = ((await liveStatus(ctx)).ports?.lb ?? "http://127.0.0.1:8080").replace("127.0.0.1", "localhost");
      const ui = document.createElement("div");
      el.append(ui);
      ui.innerHTML = `
        <label for="lu-url">Long URL</label>
        <div class="row"><input id="lu-url" value="https://github.com/donnemartin/system-design-primer" style="flex:3"><button class="btn" data-create style="flex:0 0 auto">Shorten</button></div>
        <div class="err" data-err></div>
        <div data-goals style="margin:8px 0"></div>
        <div data-resolve></div>
        <table style="margin-top:12px"><thead><tr><th>Code</th><th>Short link (real redirect)</th><th>Destination</th><th>Clicks</th><th></th></tr></thead><tbody data-rows></tbody></table>`;
      const err = (m) => ($("[data-err]", ui).textContent = m);
      const sources = {}; // code → list of x-source values seen
      const seen = { created: false, dbThenCache: false, followed: false };
      const goals = () => {
        $("[data-goals]", ui).innerHTML = chip(`created ${seen.created ? "✓" : ""}`, seen.created ? "ok" : "") +
          chip(`db then cache ${seen.dbThenCache ? "✓" : ""}`, seen.dbThenCache ? "ok" : "") +
          chip(`followed in browser ${seen.followed ? "✓" : ""}`, seen.followed ? "ok" : "");
        if (seen.created && seen.dbThenCache && seen.followed) ctx.done();
      };
      goals();

      const load = async () => {
        const r = await ctx.api("/api/live/call", { path: "/urls/recent" });
        if (r.status !== 200) return err(r.body?.error ?? `HTTP ${r.status}`);
        $("[data-rows]", ui).innerHTML = r.body.urls.length ? r.body.urls.map((u) => `<tr>
            <td class="mono">${esc(u.code)}</td>
            <td><a class="mono" href="${esc(lbBase)}/s/${encodeURIComponent(u.code)}" target="_blank" rel="noopener" data-follow>${esc(lbBase.replace(/^https?:\/\//, ""))}/s/${esc(u.code)}</a></td>
            <td>${esc(u.url)}</td><td class="mono">${u.clicks}</td>
            <td style="white-space:nowrap"><button class="btn ghost small" data-resolve-code="${esc(u.code)}">Resolve via API</button>
              <button class="btn ghost small" data-hammer="${esc(u.code)}">100 resolves</button></td></tr>`).join("")
          : `<tr><td colspan="5" class="empty">No links yet. Shorten one above.</td></tr>`;
      };
      await load();

      $("[data-create]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        const url = $("#lu-url", ui).value.trim();
        if (!/^https?:\/\/\S+$/.test(url)) return err("Enter a URL starting with http:// or https://");
        try {
          const r = await ctx.api("/api/live/call", { method: "POST", path: `/urls?url=${encodeURIComponent(url)}` });
          if (r.status !== 200) return err(r.body?.error ?? `HTTP ${r.status}`);
          seen.created = true;
          $("[data-resolve]", ui).innerHTML = `<p>${chip("created", "ok")} id <b>${r.body.id}</b> → base62 code <b class="mono">${esc(r.body.code)}</b>, assigned by <b style="color:${APP_COLORS[r.body.server] ?? "inherit"}">${esc(r.body.server)}</b>. Now resolve it twice.</p>`;
          goals();
          await load();
        } catch (x) { err(x.message); }
      }));

      ui.addEventListener("click", (e) => {
        if (e.target.closest("[data-follow]")) {
          seen.followed = true; // the browser follows the real 302 in a new tab
          goals();
          setTimeout(() => load().catch(() => {}), 800);
          return;
        }
        const rb = e.target.closest("[data-resolve-code]");
        if (rb) busy(rb, async () => {
          err("");
          const code = rb.dataset.resolveCode;
          try {
            const r = await ctx.api("/api/live/call", { path: `/s/${code}` });
            const src = r.headers.source ?? "?";
            (sources[code] ??= []).push(src);
            const list = sources[code];
            if (list.includes("db") && list.indexOf("cache") > list.indexOf("db")) seen.dbThenCache = true;
            $("[data-resolve]", ui).innerHTML = `<div class="stats">${stat(r.status, "HTTP status")}${stat(src, "served from")}${stat(r.server ?? "?", "container")}${stat(r.ms + " ms", "time")}</div>
              <p class="hint" style="margin-top:8px">Location: <span class="mono">${esc(r.headers.location ?? "(none)")}</span>. History for <b class="mono">${esc(code)}</b>: ${list.map((s) => chip(s, s === "cache" ? "ok" : "warn")).join(" ")}</p>`;
            goals();
            await load();
          } catch (x) { err(x.message); }
        });
        const hb = e.target.closest("[data-hammer]");
        if (hb) busy(hb, async () => {
          err("");
          try {
            const r = await ctx.api("/api/live/fanout", { path: `/s/${hb.dataset.hammer}`, n: 100, concurrency: 20 });
            const servers = Object.entries(r.byServer).map(([k, v]) => `${k}: ${v}`).join(", ");
            $("[data-resolve]", ui).innerHTML = `<div class="stats">${stat(r.byStatus["302"] ?? 0, "302 redirects")}${stat(r.p50 + " ms", "p50")}${stat(r.p99 + " ms", "p99")}${stat(r.errors, "errors")}</div>
              <p class="hint" style="margin-top:8px">Spread across ${esc(servers)}. After the first lookup every container reads the URL from the shared Redis cache, and each click is counted with <code>INCR</code> in Redis.</p>`;
            await load();
          } catch (x) { err(x.message); }
        });
      });
    },
  },
];
