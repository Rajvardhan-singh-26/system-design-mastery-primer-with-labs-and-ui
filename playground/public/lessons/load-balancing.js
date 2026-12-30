import { $, $$, esc, stat, chip, slider, wireSliders, ticker, fmt } from "../lib.js";

const ALGOS = {
  rr: "Round robin",
  wrr: "Weighted round robin",
  random: "Random",
  lc: "Least connections",
};
const SERVER_DEFS = [
  { name: "A", slots: 4 },
  { name: "B", slots: 4 },
  { name: "C", slots: 4 },
  { name: "D", slots: 2 },
];
const MAX_QUEUE = 30;

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

function mountLb(el, ctx) {
  el.innerHTML = `
    <style>
      .lab-lb .servers { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-top: 14px; }
      .lab-lb .srv { text-align: left; }
      .lab-lb .srv .top { display: flex; justify-content: space-between; align-items: center; font-weight: 600; }
      .lab-lb .slots { display: flex; gap: 4px; margin: 8px 0; flex-wrap: wrap; }
      .lab-lb .slot { width: 18px; height: 18px; border-radius: 4px; background: var(--chip); transition: background .1s; }
      .lab-lb .slot.light { background: var(--ok); }
      .lab-lb .slot.heavy { background: var(--accent); }
      .lab-lb .qbar { height: 6px; background: var(--chip); border-radius: 99px; overflow: hidden; margin: 4px 0; }
      .lab-lb .qbar div { height: 100%; background: var(--bad); transition: width .15s; }
      .lab-lb .meta { font: 12px var(--mono); color: var(--muted); }
      .lab-lb .toggles { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 12px; }
      .lab-lb .toggles label { display: inline-flex; gap: 6px; align-items: center; text-transform: none; letter-spacing: 0; font-size: 14px; color: var(--ink); margin: 0; }
      .lab-lb .legend { font-size: 12px; color: var(--muted); display: flex; gap: 12px; align-items: center; margin-top: 8px; }
      .lab-lb .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 4px; vertical-align: -1px; }
    </style>
    <div class="lab-lb">
      <div class="row">
        <div><label for="lb-algo">Algorithm</label><select id="lb-algo">${Object.entries(ALGOS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
        <div>${slider("lb-rate", "Incoming requests", { min: 5, max: 70, value: 45, unit: "/s" })}</div>
        <div>${slider("lb-hc", "Health check every", { min: 1, max: 10, value: 5, unit: " s" })}</div>
      </div>
      <div class="toggles">
        <label><input type="checkbox" id="lb-uneven" checked> Uneven requests (80% take 50 ms, 20% take 800 ms)</label>
        <label><input type="checkbox" id="lb-retry"> LB retries failed requests on another server</label>
      </div>
      <div class="legend"><span><i style="background:var(--ok)"></i>light request</span><span><i style="background:var(--accent)"></i>heavy request</span><span><i style="background:var(--bad)"></i>queue</span></div>
      <div class="servers" id="lb-servers"></div>
      <div class="stats" id="lb-stats"></div>
      <h3 style="margin-top:16px">Recorded p99 latency with uneven traffic, all servers up (needs 300+ requests)</h3>
      <table><thead><tr><th>Algorithm</th><th>p50</th><th>p99</th><th>Dropped</th></tr></thead><tbody id="lb-results"></tbody></table>
      <div class="hint" id="lb-goal" style="margin-top:10px"></div>
    </div>`;
  wireSliders(el);

  let now = 0, nextArrival = 0, rrIdx = 0, wrrIdx = 0;
  let servers, lat, errors, dropped, served, retries;
  const results = {};
  const goal = { compare: false, kill: false };
  let killEpisode = null;

  const cfg = () => ({
    algo: $("#lb-algo", el).value,
    rate: Number($("#lb-rate", el).value),
    hc: Number($("#lb-hc", el).value),
    uneven: $("#lb-uneven", el).checked,
    retry: $("#lb-retry", el).checked,
  });

  function resetAll() {
    servers = SERVER_DEFS.map((d) => ({ ...d, active: [], queue: [], up: true, inRotation: true, nextCheck: 0, done: 0 }));
    resetWindow();
    renderServers();
  }
  function resetWindow() {
    lat = []; errors = 0; dropped = 0; served = 0; retries = 0;
  }

  function renderServers() {
    $("#lb-servers", el).innerHTML = servers.map((s, i) => `
      <div class="node srv ${s.up ? "" : "down"}" data-i="${i}">
        <div class="top"><span>Server ${s.name}</span><span data-status></span></div>
        <div class="meta">${s.slots} worker slots</div>
        <div class="slots">${Array.from({ length: s.slots }, () => `<i class="slot"></i>`).join("")}</div>
        <div class="qbar"><div data-q style="width:0%"></div></div>
        <div class="meta" data-meta></div>
        <div class="actions" style="margin-top:8px"><button class="btn ghost small" data-kill="${i}">${s.up ? "Kill" : "Revive"}</button></div>
      </div>`).join("");
  }

  function costOf(uneven) {
    if (!uneven) return { cost: 0.2, heavy: false };
    const heavy = Math.random() < 0.2;
    return { cost: heavy ? 0.8 : 0.05, heavy };
  }

  function choose(exclude) {
    const c = cfg();
    const pool = servers.filter((s) => s.inRotation && s !== exclude);
    if (!pool.length) return null;
    if (c.algo === "rr") return pool[rrIdx++ % pool.length];
    if (c.algo === "random") return pool[Math.floor(Math.random() * pool.length)];
    if (c.algo === "wrr") {
      const ring = pool.flatMap((s) => Array(s.slots).fill(s));
      return ring[wrrIdx++ % ring.length];
    }
    // Least connections: fewest requests in flight (running + queued).
    return pool.reduce((best, s) => (s.active.length + s.queue.length < best.active.length + best.queue.length ? s : best));
  }

  function dispatch(req, exclude) {
    const target = choose(exclude);
    if (!target) { errors++; return; }
    if (!target.up) {
      // Connection refused: the LB hasn't noticed yet.
      if (cfg().retry && !req.retried) { req.retried = true; retries++; dispatch(req, target); }
      else errors++;
      return;
    }
    if (target.active.length < target.slots) target.active.push({ ...req, remaining: req.cost });
    else if (target.queue.length < MAX_QUEUE) target.queue.push(req);
    else dropped++;
  }

  function step(dt) {
    const c = cfg();
    now += dt;
    // Poisson arrivals.
    while (nextArrival <= now) {
      const { cost, heavy } = costOf(c.uneven);
      dispatch({ arrival: nextArrival, cost, heavy });
      nextArrival += -Math.log(1 - Math.random()) / c.rate;
    }
    for (const s of servers) {
      // Health check: the LB only learns a server is down (or back) when it checks.
      if (now >= s.nextCheck) {
        s.nextCheck = now + c.hc;
        if (s.inRotation && !s.up) {
          s.inRotation = false;
          if (killEpisode && killEpisode.server === s) {
            if (errors === killEpisode.errorsAtKill && killEpisode.retry) goal.kill = true;
            killEpisode.detected = true;
          }
        } else if (!s.inRotation && s.up) s.inRotation = true;
      }
      if (!s.up) continue;
      for (const r of s.active) r.remaining -= dt;
      const finished = s.active.filter((r) => r.remaining <= 0);
      s.active = s.active.filter((r) => r.remaining > 0);
      for (const r of finished) {
        s.done++; served++;
        lat.push((now - r.arrival) * 1000);
        if (lat.length > 600) lat.shift();
      }
      while (s.active.length < s.slots && s.queue.length) {
        const r = s.queue.shift();
        s.active.push({ ...r, remaining: r.cost });
      }
    }
    const allUp = servers.every((s) => s.up && s.inRotation);
    if (c.uneven && allUp && lat.length >= 300) {
      results[c.algo] = { p50: percentile(lat, 50), p99: percentile(lat, 99), dropped };
    }
    if (results.lc && results.rr && results.lc.p99 < results.rr.p99) goal.compare = true;
  }

  function render() {
    const c = cfg();
    servers.forEach((s, i) => {
      const card = $(`[data-i="${i}"]`, el);
      if (!card) return;
      $$(".slot", card).forEach((slot, k) => {
        const r = s.active[k];
        slot.className = "slot" + (r ? (r.heavy ? " heavy" : " light") : "");
      });
      $("[data-q]", card).style.width = `${(s.queue.length / MAX_QUEUE) * 100}%`;
      $("[data-meta]", card).textContent = `queue ${s.queue.length} · served ${s.done}`;
      $("[data-status]", card).innerHTML = s.up
        ? (s.inRotation ? chip("healthy", "ok") : chip("rejoining…", "warn"))
        : (s.inRotation ? chip("down, LB unaware", "bad") : chip("removed", ""));
    });
    $("#lb-stats", el).innerHTML = stat(`${fmt(percentile(lat, 50))} ms`, "p50 latency")
      + stat(`${fmt(percentile(lat, 99))} ms`, "p99 latency")
      + stat(fmt(served), "served")
      + stat(fmt(dropped), "dropped (queue full)")
      + stat(fmt(errors), "errors seen by users")
      + stat(fmt(retries), "retried by LB");
    $("#lb-results", el).innerHTML = Object.keys(ALGOS).map((k) => {
      const r = results[k];
      const best = Object.values(results).length > 1 && r && r.p99 === Math.min(...Object.values(results).map((x) => x.p99));
      return `<tr><td>${ALGOS[k]} ${k === c.algo ? chip("running", "info") : ""}</td><td class="mono">${r ? fmt(r.p50) + " ms" : "–"}</td>
        <td class="mono">${r ? fmt(r.p99) + " ms" : "–"} ${best ? chip("best", "ok") : ""}</td><td class="mono">${r ? fmt(r.dropped) : "–"}</td></tr>`;
    }).join("");
    $("#lb-goal", el).innerHTML = `${goal.compare ? chip("✓", "ok") : chip("1", "")} Record <b>round robin</b> and <b>least connections</b>, and get a lower p99 with least connections.<br>
      ${goal.kill ? chip("✓", "ok") : chip("2", "")} Kill a server and let the health check remove it with <b>zero</b> user-facing errors in between.
      ${killEpisode && killEpisode.detected && !goal.kill ? `<br>${chip("try again", "warn")} Users saw errors before the health check caught the dead server. Which checkbox would hide them?` : ""}`;
    if (goal.compare && goal.kill) ctx.done();
  }

  resetAll();
  let acc = 0;
  const stop = ticker((dt) => {
    // Fixed small steps keep the queueing maths stable.
    let left = dt;
    while (left > 0) { const h = Math.min(0.01, left); step(h); left -= h; }
    acc += dt;
    if (acc > 0.1) { acc = 0; render(); }
  });

  el.addEventListener("change", (e) => {
    if (["lb-algo", "lb-uneven", "lb-rate"].includes(e.target.id)) resetWindow();
  });
  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-kill]");
    if (!b) return;
    const s = servers[+b.dataset.kill];
    s.up = !s.up;
    if (!s.up) {
      // In-flight and queued work on the dead server is lost (or retried if allowed).
      const lost = [...s.active, ...s.queue];
      s.active = []; s.queue = [];
      killEpisode = { server: s, errorsAtKill: errors, retry: cfg().retry, detected: false };
      for (const r of lost) {
        if (cfg().retry && !r.retried) { r.retried = true; retries++; dispatch({ arrival: r.arrival, cost: r.cost, heavy: r.heavy, retried: true }, s); }
        else errors++;
      }
      killEpisode.errorsAtKill = errors;
    }
    b.textContent = s.up ? "Kill" : "Revive";
    $(`[data-i="${b.dataset.kill}"]`, el).classList.toggle("down", !s.up);
  });
  return stop;
}

export default {
  id: "load-balancing",
  section: "Building blocks",
  title: "Load balancing",
  emoji: "⚖️",
  minutes: 14,
  summary: "Spread traffic over many servers, route around dead ones, and pick an algorithm that copes with uneven work.",
  primer: "load-balancer",
  read: `<div class="callout">🐳 Want the real thing? After this lesson, try the <a href="#/lesson/live-infra">Live lab</a>: a real Nginx load balancer in front of 3 Docker containers.</div>
    <h3>Why one server isn't enough</h3>
    <p>A single server is a ceiling and a single point of failure. <b>Horizontal scaling</b> means adding more
    ordinary servers instead of buying one giant one (vertical scaling). Once you have several, something has to decide which one handles each request.
    That's the <b>load balancer</b> (LB).</p>
    <svg viewBox="0 0 560 170" role="img" aria-label="Clients to load balancer to three servers">
      <g font-family="var(--sans)" font-size="12" fill="currentColor">
        <rect x="10" y="65" width="90" height="40" rx="8" fill="none" stroke="currentColor" stroke-width="1.5"/><text x="55" y="90" text-anchor="middle">Clients</text>
        <rect x="200" y="60" width="120" height="50" rx="8" fill="none" stroke="var(--accent)" stroke-width="2"/><text x="260" y="82" text-anchor="middle">Load balancer</text><text x="260" y="98" text-anchor="middle" font-size="10" fill="var(--muted)">health checks</text>
        <path d="M100 85 H198" stroke="currentColor" stroke-width="1.5"/>
        ${[20, 70, 120].map((y, i) => `<rect x="420" y="${y}" width="110" height="34" rx="8" fill="none" stroke="${i === 2 ? "var(--bad)" : "var(--ok)"}" stroke-width="2" ${i === 2 ? 'stroke-dasharray="5 4"' : ""}/>
          <text x="475" y="${y + 21}" text-anchor="middle">${i === 2 ? "Server 3 ✗" : `Server ${i + 1}`}</text>
          <path d="M320 85 L418 ${y + 17}" stroke="${i === 2 ? "var(--bad)" : "currentColor"}" stroke-width="1.5" ${i === 2 ? 'stroke-dasharray="4 4" opacity=".5"' : ""}/>`).join("")}
      </g>
    </svg>
    <p>A load balancer:</p>
    <ul>
      <li><b>Distributes</b> requests so no server is overwhelmed.</li>
      <li><b>Health-checks</b> servers (for example, calls <code>/health</code> every few seconds) and stops sending traffic to ones that fail.</li>
      <li>Often <b>terminates TLS</b>, so the servers behind it don't each have to decrypt HTTPS.</li>
    </ul>
    <div class="analogy">A load balancer is the host at a busy restaurant. Diners don't choose their own table; the host seats each party where there's room, and stops seating at a section whose waiter has gone home.</div>

    <h3>Layer 4 vs layer 7</h3>
    <dl class="terms">
      <dt>Layer 4 (transport)</dt><dd>Looks only at IPs and ports. Very fast, but can't see URLs or headers.</dd>
      <dt>Layer 7 (application)</dt><dd>Reads the HTTP request, so it can send <code>/video</code> to video servers and <code>/api</code> to API servers. Costs more CPU per request.</dd>
    </dl>

    <h3>Algorithms</h3>
    <dl class="terms">
      <dt>Round robin</dt><dd>1, 2, 3, 1, 2, 3… Simple and fair <i>if</i> every request and every server is the same.</dd>
      <dt>Weighted round robin</dt><dd>Bigger servers get proportionally more turns.</dd>
      <dt>Random</dt><dd>Surprisingly decent at scale, but with bad luck streaks.</dd>
      <dt>Least connections</dt><dd>Send to whoever has the fewest requests in flight. It adapts automatically when some requests are slow.</dd>
      <dt>Hash (IP or session)</dt><dd>The same client always lands on the same server ("sticky sessions").</dd>
    </dl>
    <div class="callout">Round robin counts <i>requests</i>, not <i>work</i>. When one request in five is 16× heavier, a server that is unlucky with heavy ones builds a queue while others sit idle. Least connections notices the queue and steers around it. You'll measure this in the lab.</div>
    <div class="pitfall">Sticky sessions that keep user state in a server's memory. When that server dies or you scale down, those users are logged out. Keep session state in a shared store (Redis, a database) so any server can handle any request.</div>

    <h3>Don't let the LB become the single point of failure</h3>
    <p>Run at least two load balancers. In <b>active-passive</b>, the standby takes over the virtual IP when the active one stops sending heartbeats. In <b>active-active</b>, both serve traffic.</p>

    <h3>Reverse proxy</h3>
    <p>A <b>reverse proxy</b> (nginx, HAProxy, Envoy) sits in front of your servers even when there's only one. It hides internal addresses, terminates TLS, compresses responses, caches static files and enforces rate limits. Most load balancers are reverse proxies with a distribution algorithm.</p>`,
  labs: [
    {
      title: "Balance uneven traffic and survive a failure",
      intro: "Four servers sit behind one load balancer; server D has half the worker slots. Each square is a worker slot, the red bar is the queue, and a full queue drops requests.",
      goal: "(1) With uneven requests, record round robin and least connections and beat round robin's p99. (2) Kill a server and get it removed by the health check with zero errors reaching users.",
      mount: mountLb,
    },
  ],
  quiz: [
    {
      q: "Requests vary wildly in cost (some 50 ms, some 800 ms). Which algorithm tends to give the lowest tail latency?",
      options: ["Round robin", "Least connections", "Random", "IP hash"],
      answer: 1,
      why: "Least connections sends work to whoever is least busy right now, so slow requests don't pile up behind each other on one server.",
    },
    {
      q: "A server crashes. Between the crash and the next health check, what happens to requests sent to it?",
      options: ["They are queued until it comes back", "They fail, unless the LB retries them on another server", "The LB detects the crash instantly", "DNS redirects them"],
      answer: 1,
      why: "The LB only learns about the failure when a health check fails. Until then, requests routed there fail. Retries (for safe, idempotent requests) and shorter check intervals shrink that window.",
    },
    {
      q: "You need to send <code>/api/*</code> to one server pool and <code>/images/*</code> to another. What do you need?",
      options: ["A layer 4 load balancer", "A layer 7 load balancer", "DNS round robin", "Sticky sessions"],
      answer: 1,
      why: "Only a layer 7 balancer reads the HTTP path. Layer 4 sees just IPs and ports.",
    },
    {
      q: "What's the main downside of sticky sessions with state stored in server memory?",
      options: ["They make TLS slower", "Users lose their session when their server dies or is removed", "They need layer 4 balancing", "They double the number of requests"],
      answer: 1,
      why: "The state lives in one machine. Move session state to a shared store so servers become interchangeable (stateless).",
    },
    {
      q: "Your one load balancer fronts 20 healthy servers. What's the obvious remaining risk?",
      options: ["Too many servers", "The load balancer itself is a single point of failure", "Round robin is too slow", "Health checks use too much bandwidth"],
      answer: 1,
      why: "If the only LB dies, all 20 servers become unreachable. Run a pair in active-passive or active-active mode.",
    },
    {
      q: "Server D has half the capacity of the others. With plain round robin and heavy traffic, what happens?",
      options: ["D gets fewer requests automatically", "D gets the same share as everyone else, overloads and builds a queue", "The LB skips D", "Nothing; capacity doesn't matter"],
      answer: 1,
      why: "Round robin ignores capacity. Weighted round robin or least connections send D less work.",
    },
  ],
};
