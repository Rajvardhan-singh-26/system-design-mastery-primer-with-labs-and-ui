import { $, $$, esc, busy, stat, chip, bar, slider, wireSliders, fmt } from "../lib.js";

// Live infrastructure lab: everything here talks to REAL containers started with Docker Compose
// (playground/infra). The playground server proxies control commands and sends real HTTP traffic.

const APPS = ["app1", "app2", "app3"];
const SERVICES = ["lb", ...APPS, "redis", "db"];
const LABELS = { lb: "Nginx load balancer", app1: "App server 1", app2: "App server 2", app3: "App server 3", redis: "Redis cache", db: "Postgres DB" };
const COLORS = { app1: "var(--info)", app2: "var(--warn)", app3: "var(--ok)", error: "var(--bad)" };

const stateChip = (state) =>
  chip(state, state === "running" ? "ok" : state === "paused" ? "warn" : state === "missing" ? "" : "bad");

function notReady(s) {
  if (!s.docker) return `Docker isn't reachable: ${s.dockerError ?? "unknown error"}. Open Docker Desktop and wait for "Engine running".`;
  const down = s.containers.filter((c) => ["lb", "redis", "db"].includes(c.service) && c.state !== "running");
  if (down.length) return `Start the stack first (lab 1). Not running: ${down.map((c) => c.service).join(", ")}.`;
  return null;
}

const diagram = `
<svg viewBox="0 0 640 250" role="img" aria-label="Browser to playground server to Nginx to three app containers, which use Redis and Postgres">
  <style>.b{fill:var(--panel);stroke:var(--line);stroke-width:2}.a{fill:var(--accent-soft);stroke:var(--accent);stroke-width:2}.t{fill:currentColor;font:13px var(--sans);text-anchor:middle}.s{fill:var(--muted);font:11px var(--mono);text-anchor:middle}.l{stroke:var(--muted);stroke-width:1.5;fill:none;marker-end:url(#ar)}.d{stroke-dasharray:4 3}</style>
  <defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0L10,5L0,10z" fill="var(--muted)"/></marker></defs>
  <rect class="b" x="10" y="100" width="100" height="44" rx="8"/><text class="t" x="60" y="127">This app</text>
  <rect class="a" x="150" y="100" width="110" height="44" rx="8"/><text class="t" x="205" y="120">Nginx</text><text class="s" x="205" y="136">:8080</text>
  <g><rect class="b" x="310" y="20" width="110" height="44" rx="8"/><text class="t" x="365" y="47">app1</text>
     <rect class="b" x="310" y="100" width="110" height="44" rx="8"/><text class="t" x="365" y="127">app2</text>
     <rect class="b" x="310" y="180" width="110" height="44" rx="8"/><text class="t" x="365" y="207">app3</text></g>
  <rect class="b" x="490" y="50" width="130" height="44" rx="8"/><text class="t" x="555" y="70">Redis</text><text class="s" x="555" y="86">cache</text>
  <rect class="b" x="490" y="150" width="130" height="44" rx="8"/><text class="t" x="555" y="170">Postgres</text><text class="s" x="555" y="186">database</text>
  <path class="l" d="M110 122H148"/>
  <path class="l" d="M260 115L308 45"/><path class="l" d="M260 122H308"/><path class="l" d="M260 129L308 199"/>
  <path class="l d" d="M420 42L488 66"/><path class="l d" d="M420 122L488 78"/><path class="l d" d="M420 198L488 90"/>
  <path class="l d" d="M420 50L488 160"/><path class="l d" d="M420 128L488 170"/><path class="l d" d="M420 202L488 178"/>
</svg>`;

export default {
  id: "live-infra",
  section: "Live infrastructure",
  title: "Live lab: real servers",
  emoji: "🐳",
  minutes: 25,
  summary: "Run a real Nginx load balancer, 3 app containers, Redis and Postgres in Docker. Then break them on purpose.",
  primer: "load-balancer",

  read: `
<h3>Everything in this lesson is real</h3>
<p>The other labs simulate. This one doesn't. Docker runs six real <b>containers</b> on your PC: small isolated Linux machines, each running one program.</p>
${diagram}
<dl class="terms">
  <dt>Nginx</dt><dd>A real load balancer (the same software that fronts a large share of the web). It listens on <code>localhost:8080</code>.</dd>
  <dt>app1–app3</dt><dd>Three copies of the same Node.js server. Each one replies with its own name, so you can see who answered.</dd>
  <dt>Redis</dt><dd>An in-memory key-value store, used as the cache.</dd>
  <dt>Postgres</dt><dd>A real database with 1,000 products. Each read is made ~80 ms slow on purpose, so cache hits stand out.</dd>
</dl>

<h3>How Nginx decides where to send a request</h3>
<ul>
  <li><b>Round robin</b> (default): app1, app2, app3, app1… Fair only when every request costs the same and every server is healthy.</li>
  <li><b>Least connections</b> (<code>least_conn</code>): send to the server with the fewest requests in progress. A slow server holds connections longer, so it automatically gets less traffic.</li>
  <li><b>IP hash</b> (<code>ip_hash</code>): the same client IP always goes to the same server ("sticky sessions"). All traffic here comes from one IP, so watch what happens.</li>
  <li><b>Random, two choices</b>: pick two servers at random, use the less busy one. Cheap and surprisingly good.</li>
</ul>

<h3>How it survives a dead server</h3>
<p>Nginx does <b>passive health checks</b>. If a request to a server fails (<code>max_fails=1</code>), it stops using that server for 5 s (<code>fail_timeout</code>) and retries the request on another one (<code>proxy_next_upstream</code>). The user never sees the error.</p>
<div class="callout"><b>Stop vs pause</b> are different failures. <b>Stop</b> kills the container: connections are refused instantly, so failover is fast. <b>Pause</b> freezes it: connections hang until the 3 s timeout. Hanging servers are worse than dead ones, which is why timeouts matter so much.</div>

<h3>Real cache-aside</h3>
<p>For <code>/product/:id</code>, each app checks Redis first. On a miss it reads Postgres and writes the result to Redis with a TTL. Each app also has <b>single-flight</b>: concurrent misses for the same key share one database query. Single-flight lives inside one process, though, so with 3 containers you can still see up to 3 database reads for one cold key.</p>
<div class="analogy">Three librarians share one reference desk (Redis). If a book isn't on the desk, each librarian fetches it from the basement (Postgres) once, even if ten readers asked at the same time. But three librarians can still make three trips.</div>

<h3>Poke at it yourself</h3>
<p>Everything binds to localhost only. In a terminal inside <code>playground/infra</code> you can run:</p>
<ul>
  <li><code>docker compose ps</code>: list the containers.</li>
  <li><code>docker compose logs -f lb</code>: watch Nginx's access log live while you send traffic.</li>
  <li><code>curl -i localhost:8080/hello</code>: send one request and read the <code>X-Upstream</code> header.</li>
  <li><code>docker compose exec redis redis-cli KEYS '*'</code>: see what's cached.</li>
</ul>
<div class="pitfall">Docker Desktop must be running. If a lab says Docker isn't reachable, open Docker Desktop and wait for "Engine running".</div>`,

  labs: [
    {
      title: "Control room",
      intro: "Start, stop, pause and restart the real containers. The status refreshes every 3 seconds.",
      goal: "Get all 6 containers running.",
      mount(el, ctx) {
        el.innerHTML = `
          <div class="actions" style="margin-top:0">
            <button class="btn" data-up>Start stack</button>
            <button class="btn ghost" data-down>Stop stack</button>
            <span class="hint" data-msg style="margin:0"></span>
          </div>
          <div class="err" data-err></div>
          <table style="margin-top:8px"><thead><tr><th>Container</th><th>State</th><th>Status</th><th></th></tr></thead><tbody data-rows></tbody></table>
          <div class="log" data-log style="margin-top:12px;display:none"></div>`;
        const render = (s) => {
          $("[data-err]", el).textContent = s.docker ? "" : `Docker isn't reachable: ${s.dockerError}`;
          $("[data-rows]", el).innerHTML = SERVICES.map((svc) => {
            const c = s.containers.find((x) => x.service === svc) ?? { state: "missing", status: "" };
            const acts = c.state === "running" ? ["stop", "pause", "restart"] : c.state === "paused" ? ["unpause"] : c.state === "missing" ? [] : ["start"];
            return `<tr><td><b>${esc(LABELS[svc])}</b> <span class="mono hint">${svc}</span></td><td>${stateChip(c.state)}</td>
              <td class="mono" style="font-size:12px">${esc(c.status)}</td>
              <td style="white-space:nowrap">${acts.map((a) => `<button class="btn ghost small" data-svc="${svc}" data-act="${a}">${a}</button>`).join(" ")}</td></tr>`;
          }).join("");
          const log = $("[data-log]", el);
          if (s.job) {
            log.style.display = "";
            log.innerHTML = s.job.log.map((l) => `<div>${esc(l)}</div>`).join("") +
              (s.job.running ? `<div>… ${esc(s.job.action)} in progress</div>` : `<div>${esc(s.job.action)} finished (exit ${s.job.exitCode})</div>`);
            log.scrollTop = log.scrollHeight;
          }
          $("[data-msg]", el).textContent = s.job?.running ? `docker compose ${s.job.action} is running… the first start downloads images and can take a few minutes.` : "";
          if (s.docker && s.containers.every((c) => c.state === "running")) ctx.done();
        };
        const refresh = () => ctx.api("/api/live/status").then(render).catch((e) => ($("[data-err]", el).textContent = e.message));
        el.addEventListener("click", (e) => {
          const b = e.target.closest("button");
          if (!b) return;
          const call = b.dataset.up !== undefined ? ["/api/live/up", {}]
            : b.dataset.down !== undefined ? ["/api/live/down", {}]
            : b.dataset.svc ? ["/api/live/container", { service: b.dataset.svc, action: b.dataset.act }] : null;
          if (!call) return;
          if (b.dataset.down !== undefined && !confirm("Stop and remove all lab containers?")) return;
          busy(b, () => ctx.api(...call).then(render).catch((err) => ($("[data-err]", el).textContent = err.message)));
        });
        refresh();
        const t = setInterval(refresh, 3000);
        return () => clearInterval(t);
      },
    },

    {
      title: "Real load balancer",
      intro: "Pick an algorithm (Nginx is reconfigured and reloaded for real), make a server slow, then send real HTTP traffic through <code>localhost:8080</code>.",
      goal: "① Make app2 slow and show <b>least_conn</b> sends it fewer requests than <b>round_robin</b>. ② Stop or pause an app in the control room, send traffic, and get <b>0 errors</b>.",
      mount(el, ctx) {
        const seen = { rrShare: null, lcShare: null, failover: false };
        el.innerHTML = `
          <div class="lab-live-lb">
          <div class="grid2">
            <div>
              <label for="ll-alg">Algorithm</label>
              <select id="ll-alg"><option value="round_robin">Round robin</option><option value="least_conn">Least connections</option><option value="ip_hash">IP hash (sticky)</option><option value="random">Random, two choices</option></select>
              ${APPS.map((a) => slider(`ll-w-${a}`, `${a} weight`, { min: 1, max: 5, value: 1 })).join("")}
              <div class="actions"><button class="btn ghost" data-apply>Apply to Nginx</button><span data-alg-now class="hint" style="margin:0"></span></div>
            </div>
            <div>
              <label>Chaos: extra delay per server</label>
              ${APPS.map((a) => slider(`ll-d-${a}`, `${a} delay`, { min: 0, max: 1000, step: 50, value: 0, unit: " ms" })).join("")}
              <div class="actions"><button class="btn ghost" data-chaos>Apply delays</button></div>
            </div>
          </div>
          <div class="row" style="margin-top:6px">
            <div>${slider("ll-n", "Requests", { min: 10, max: 500, step: 10, value: 90 })}</div>
            <div>${slider("ll-c", "Concurrent", { min: 1, max: 50, value: 9 })}</div>
            <div>${slider("ll-work", "Work per request", { min: 0, max: 200, step: 10, value: 20, unit: " ms" })}</div>
          </div>
          <div class="actions"><button class="btn" data-send>Send traffic</button><span data-goals></span></div>
          <div class="err" data-err></div>
          <div data-out></div>
          </div>`;
        wireSliders(el);
        const err = (m) => ($("[data-err]", el).textContent = m);
        const goals = () => {
          const a = seen.rrShare !== null && seen.lcShare !== null && seen.lcShare < seen.rrShare;
          $("[data-goals]", el).innerHTML = chip(`① least_conn avoids slow app2 ${a ? "✓" : ""}`, a ? "ok" : "") + chip(`② failover with 0 errors ${seen.failover ? "✓" : ""}`, seen.failover ? "ok" : "");
          if (a && seen.failover) ctx.done();
        };
        const syncLb = (s) => {
          $("#ll-alg", el).value = s.algorithm;
          for (const a of APPS) { const i = $(`#ll-w-${a}`, el); i.value = s.weights[a]; $(`#ll-w-${a}-out`, el).textContent = s.weights[a]; }
          $("[data-alg-now]", el).textContent = `Nginx is using: ${s.algorithm}`;
        };
        ctx.api("/api/live/status").then((s) => { syncLb(s); const m = notReady(s); if (m) err(m); }).catch((e) => err(e.message));
        ctx.api("/api/live/stats").then((st) => {
          for (const a of APPS) if (st[a]) { $(`#ll-d-${a}`, el).value = st[a].delayMs; $(`#ll-d-${a}-out`, el).textContent = st[a].delayMs + " ms"; }
        }).catch(() => {});
        goals();

        $("[data-apply]", el).addEventListener("click", (e) => busy(e.target, async () => {
          err("");
          try {
            const weights = Object.fromEntries(APPS.map((a) => [a, +$(`#ll-w-${a}`, el).value]));
            syncLb(await ctx.api("/api/live/lb", { algorithm: $("#ll-alg", el).value, weights }));
          } catch (x) { err(x.message); }
        }));
        $("[data-chaos]", el).addEventListener("click", (e) => busy(e.target, async () => {
          err("");
          for (const a of APPS) {
            try { await ctx.api("/api/live/chaos", { service: a, delayMs: +$(`#ll-d-${a}`, el).value }); }
            catch (x) { err(`${a}: ${x.message}`); }
          }
        }));
        $("[data-send]", el).addEventListener("click", (e) => busy(e.target, async () => {
          err("");
          $("[data-out]", el).innerHTML = `<p class="empty">Sending real requests through Nginx…</p>`;
          try {
            const [s, st] = await Promise.all([ctx.api("/api/live/status"), ctx.api("/api/live/stats")]);
            const m = notReady(s);
            if (m) { err(m); $("[data-out]", el).innerHTML = ""; return; }
            const r = await ctx.api("/api/live/burst", { n: +$("#ll-n", el).value, concurrency: +$("#ll-c", el).value, work: +$("#ll-work", el).value });
            const max = Math.max(1, ...Object.values(r.byServer));
            const names = [...APPS, ...Object.keys(r.byServer).filter((k) => !APPS.includes(k))];
            $("[data-out]", el).innerHTML = `
              <div style="margin-top:12px">${names.map((a) => bar(`${a}${st[a]?.delayMs ? ` (+${st[a].delayMs}ms)` : ""}${s.containers.find((c) => c.service === a && c.state !== "running") ? " ✖" : ""}`, r.byServer[a] ?? 0, max, { kind: a === "error" ? "bad" : a === "app2" ? "warn" : a === "app3" ? "ok" : "info" })).join("")}</div>
              <div class="stats">${stat(r.errors, "errors")}${stat(r.avg + " ms", "average")}${stat(r.p50 + " ms", "p50")}${stat(r.p90 + " ms", "p90")}${stat(r.p99 + " ms", "p99")}${stat(r.slow, "requests > 200 ms")}${stat(r.rps, "req/s")}</div>
              <p class="hint" style="margin-top:12px">First ${r.sequence.length} requests, in order. Each square is the server that answered:</p>
              <div style="display:flex;flex-wrap:wrap;gap:3px">${r.sequence.map((x) => `<i title="${esc(x)}" style="width:12px;height:12px;border-radius:2px;background:${COLORS[x] ?? "var(--muted)"}"></i>`).join("")}</div>
              <p class="hint" style="margin-top:6px">${APPS.map((a) => `<span style="color:${COLORS[a]}">■</span> ${a}`).join(" · ")} · <span style="color:var(--bad)">■</span> error
              ${r.errorSamples.length ? ` · errors: ${r.errorSamples.map(esc).join("; ")}` : ""}</p>`;

            // Goal tracking: app2's share under round robin vs least_conn while app2 is slow.
            const app2Slow = (st.app2?.delayMs ?? 0) >= 100 && !(st.app1?.delayMs || st.app3?.delayMs);
            const share = (r.byServer.app2 ?? 0) / r.n;
            if (app2Slow && s.algorithm === "round_robin") seen.rrShare = share;
            if (app2Slow && s.algorithm === "least_conn") seen.lcShare = share;
            const anyDown = s.containers.some((c) => APPS.includes(c.service) && c.state !== "running");
            if (anyDown && r.errors === 0) seen.failover = true;
            goals();
          } catch (x) { err(x.message); $("[data-out]", el).innerHTML = ""; }
        }));
      },
    },

    {
      title: "Real cache: Redis in front of Postgres",
      intro: "Fetch one product many times at once. Each response says which server answered and whether the data came from Redis or Postgres.",
      goal: "Flush Redis, fetch a cold key with <b>single-flight off</b> and see more than 3 DB reads, then fetch again warm and see <b>0 DB reads</b>.",
      mount(el, ctx) {
        const seen = { stampede: false, warm: false };
        el.innerHTML = `
          <div class="row">
            <div>${slider("lc-id", "Product id", { min: 1, max: 1000, value: 42 })}</div>
            <div>${slider("lc-n", "Concurrent requests", { min: 1, max: 200, value: 50 })}</div>
            <div>${slider("lc-ttl", "Cache TTL", { min: 1, max: 120, value: 30, unit: " s" })}</div>
          </div>
          <div class="actions">
            <label style="margin:0;text-transform:none;display:flex;gap:6px;align-items:center"><input type="checkbox" data-cache checked> use cache</label>
            <label style="margin:0;text-transform:none;display:flex;gap:6px;align-items:center"><input type="checkbox" data-sf checked> single-flight</label>
          </div>
          <div class="actions"><button class="btn" data-fetch>Fetch</button><button class="btn ghost" data-flush>Flush Redis</button><span data-goals></span></div>
          <div class="err" data-err></div>
          <div data-out></div>`;
        wireSliders(el);
        const err = (m) => ($("[data-err]", el).textContent = m);
        const goals = () => {
          $("[data-goals]", el).innerHTML = chip(`stampede seen ${seen.stampede ? "✓" : ""}`, seen.stampede ? "ok" : "") + chip(`warm: 0 DB reads ${seen.warm ? "✓" : ""}`, seen.warm ? "ok" : "");
          if (seen.stampede && seen.warm) ctx.done();
        };
        goals();
        $("[data-flush]", el).addEventListener("click", (e) => busy(e.target, async () => {
          err("");
          try { await ctx.api("/api/live/cache/flush", {}); $("[data-out]", el).innerHTML = `<p class="hint" style="margin-top:12px">${chip("Redis flushed", "acc")} Every key is cold now.</p>`; }
          catch (x) { err(x.message); }
        }));
        $("[data-fetch]", el).addEventListener("click", (e) => busy(e.target, async () => {
          err("");
          const cache = $("[data-cache]", el).checked, singleFlight = $("[data-sf]", el).checked;
          try {
            const r = await ctx.api("/api/live/product", { id: +$("#lc-id", el).value, n: +$("#lc-n", el).value, ttl: +$("#lc-ttl", el).value, cache, singleFlight });
            $("[data-out]", el).innerHTML = `
              <div class="stats">${stat(r.dbReads, "Postgres reads")}${stat(r.fromCache, "served from Redis")}${stat(r.fromDb, "served via DB path")}${stat(r.p50 + " ms", "p50")}${stat(r.p99 + " ms", "p99")}${stat(r.errors, "errors")}</div>
              ${r.product ? `<p class="hint" style="margin-top:10px">Product: <b>${esc(r.product.name)}</b> · $${fmt(r.product.price, 2)}</p>` : ""}
              <table style="margin-top:8px"><thead><tr><th>Server</th><th>Source</th><th>Time</th></tr></thead><tbody>
              ${r.samples.map((s) => `<tr><td class="mono">${esc(s.server)}</td><td>${chip(s.source, s.source === "cache" ? "ok" : s.source === "db" ? "warn" : "bad")}</td><td class="mono">${s.ms} ms</td></tr>`).join("")}</tbody></table>
              <p class="hint">${r.dbReads > 0 && r.n > 1 ? (singleFlight
                ? `${r.n} concurrent requests caused ${r.dbReads} DB read(s). Single-flight works per container, so the floor is one read per app server that received a miss.`
                : `Without single-flight, concurrent misses each go to the database: ${r.dbReads} reads for one key. That's a cache stampede.`)
                : r.dbReads === 0 ? "No database reads at all: Redis answered everything." : ""}</p>`;
            if (cache && !singleFlight && r.dbReads > 3) seen.stampede = true;
            if (cache && r.dbReads === 0 && r.fromCache === r.n && seen.stampede) seen.warm = true;
            goals();
          } catch (x) { err(x.message); }
        }));
      },
    },
  ],

  quiz: [
    {
      q: "app2 has 400 ms of extra delay. Which algorithm sends it the fewest requests?",
      options: ["Round robin", "Least connections", "IP hash", "They all split traffic evenly"],
      answer: 1,
      why: "A slow server keeps connections open longer, so least_conn sees it as busy and routes elsewhere. Round robin keeps sending it a third of the traffic.",
    },
    {
      q: "With <code>ip_hash</code>, all traffic in this lab lands on one server. Why?",
      options: ["Nginx is broken", "All requests come from the same client IP, and ip_hash maps one IP to one server", "ip_hash only works with weights", "The other servers failed health checks"],
      answer: 1,
      why: "Sticky sessions pin a client to a server. With few clients (or one big one behind a NAT), that creates hot spots.",
    },
    {
      q: "Why can a <b>paused</b> server hurt latency more than a <b>stopped</b> one?",
      options: ["Paused servers use more CPU", "A stopped server refuses connections instantly, but a paused one hangs until the timeout", "Nginx can't detect paused servers at all", "Paused containers lose their data"],
      answer: 1,
      why: "A refused connection fails fast and Nginx retries elsewhere. A hang costs the full proxy timeout (3 s here) before the retry.",
    },
    {
      q: "How did Nginx keep errors at 0 when a container stopped?",
      options: ["It cached all responses", "Passive health checks plus retrying the request on another upstream (proxy_next_upstream)", "Docker restarted the container instantly", "The client retried"],
      answer: 1,
      why: "max_fails/fail_timeout take the server out of rotation, and proxy_next_upstream re-sends the failed request to a healthy server.",
    },
    {
      q: "With single-flight on, 50 concurrent cold requests still caused 2–3 database reads. Why not exactly 1?",
      options: ["Redis lost the writes", "Single-flight is per process, and the requests were spread over 3 app containers", "Postgres needs 3 reads per row", "The TTL was too short"],
      answer: 1,
      why: "Each container collapses its own concurrent misses. To get one read across all servers you'd need a distributed lock or request coalescing at a shared layer.",
    },
    {
      q: "Cache hits took ~25 ms and database reads ~90 ms here. What happens to average latency as the hit ratio rises from 50% to 95%?",
      options: ["Nothing", "It drops a lot, because most requests skip the slow path", "It rises because Redis gets busier", "It depends only on Nginx"],
      answer: 1,
      why: "Average ≈ hit% × 25 + miss% × 90. At 50% that's ~58 ms, and at 95% it's ~28 ms.",
    },
  ],
};
