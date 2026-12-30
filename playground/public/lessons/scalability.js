import { $, esc, stat, slider, wireSliders, ticker, fmt } from "../lib.js";

// Hockey-stick curve for the read section: M/M/1 response time W = S / (1 − ρ), normalised to S.
const curve = (() => {
  const pts = [];
  for (let r = 0; r <= 0.96; r += 0.02) {
    const w = 1 / (1 - r); // in multiples of the service time
    pts.push(`${(40 + r * 440).toFixed(1)},${(180 - Math.min(w, 25) * 6.4).toFixed(1)}`);
  }
  return pts.join(" ");
})();

const read = `
<h3>Two different questions</h3>
<p><b>Performance</b> asks: is the system fast for <i>one</i> user? <b>Scalability</b> asks: does it stay fast when the load grows?
A service can answer one request in 20 ms and still fall over at 1,000 requests per second. That service has good performance and poor scalability.</p>
<div class="callout">A system is <b>scalable</b> if adding resources increases the work it can do in proportion to the resources added.
Double the servers, roughly double the requests it can handle, and latency stays the same.</div>

<h3>Latency vs throughput</h3>
<dl class="terms">
  <dt>Latency</dt><dd>How long one request takes, from arrival to response (milliseconds).</dd>
  <dt>Throughput</dt><dd>How many requests finish per unit of time (requests per second).</dd>
  <dt>Utilisation</dt><dd>The fraction of time servers are busy. Load ÷ capacity.</dd>
  <dt>p50 / p99</dt><dd>Percentiles: 50% of requests are faster than p50, 99% are faster than p99. The p99 is what your unluckiest users feel.</dd>
</dl>
<p>The usual goal is <b>maximal throughput with acceptable latency</b>. They pull against each other: pushing more work through the same machines raises throughput, but requests start to wait.</p>

<h3>Why latency explodes near 100%</h3>
<p>Requests don't arrive evenly. They come in random bursts. When a burst lands on busy servers, the extra requests wait in a queue.
At 50% utilisation, a queue forms rarely and drains quickly. At 95%, there is almost no spare capacity to drain it, so waits pile up.</p>
<svg viewBox="0 0 500 220" role="img" aria-label="Response time grows slowly until about 70% utilisation, then shoots up towards infinity near 100%">
  <line x1="40" y1="180" x2="490" y2="180" stroke="currentColor" opacity=".4"/>
  <line x1="40" y1="20" x2="40" y2="180" stroke="currentColor" opacity=".4"/>
  <polyline points="${curve}" fill="none" stroke="var(--accent)" stroke-width="3"/>
  <line x1="${40 + 0.7 * 440}" y1="20" x2="${40 + 0.7 * 440}" y2="180" stroke="var(--ok)" stroke-dasharray="4 4"/>
  <text x="${44 + 0.7 * 440}" y="34" font-size="12" fill="var(--ok)">~70%: comfort zone ends</text>
  <text x="40" y="200" font-size="12" fill="currentColor">0%</text>
  <text x="250" y="200" font-size="12" fill="currentColor">utilisation</text>
  <text x="466" y="200" font-size="12" fill="currentColor">100%</text>
  <text x="46" y="16" font-size="12" fill="currentColor">response time</text>
</svg>
<p>For a single server, average response time is roughly <code>service time ÷ (1 − utilisation)</code>.
At 50% it's 2× the service time. At 90% it's 10×. At 99% it's 100×. That's why capacity planners aim for 60–70% peak utilisation, not 100%.</p>
<div class="analogy">A supermarket checkout. With half the tills busy, you walk straight up. With every till busy and people still arriving, the line grows faster than it shrinks, even though each cashier is working at the same speed.</div>

<h3>Vertical vs horizontal scaling</h3>
<ul>
  <li><b>Vertical (scale up):</b> a bigger machine with more CPU and RAM. It's simple and needs no code changes, but has a hard ceiling, costs grow steeply, and it's still one point of failure.</li>
  <li><b>Horizontal (scale out):</b> more machines behind a load balancer. There's practically no ceiling and you gain redundancy, but servers must be <b>stateless</b> (sessions and data live in shared stores), and you take on distributed-systems complexity.</li>
</ul>
<div class="pitfall">Adding servers only helps if the bottleneck is the servers. If every request waits on one database, ten app servers just queue at the database instead.</div>
`;

// ── Queue simulator ─────────────────────────────────────────────
function mountQueue(el, ctx) {
  el.innerHTML = `
  <style>
    .lab-q .lane { display:flex; align-items:center; gap:4px; flex-wrap:wrap; min-height:30px; padding:10px; }
    .lab-q .dot { width:10px; height:10px; border-radius:50%; background:var(--warn); }
    .lab-q .srv { width:54px; height:42px; border:2px solid var(--line); border-radius:8px; display:grid; place-items:center; font:500 11px var(--mono); background:var(--panel); transition:background .15s,border-color .15s; }
    .lab-q .srv.busy { background:var(--accent-soft); border-color:var(--accent); }
    .lab-q .servers { display:flex; flex-wrap:wrap; gap:8px; padding:10px; border-top:1px dashed var(--line); }
    .lab-q canvas { width:100%; height:90px; display:block; }
    .lab-q .phase { font-size:13px; margin-top:10px; }
  </style>
  <div class="lab-q">
    <div class="grid2">
      <div>
        ${slider("q-rate", "Arrival rate", { min: 1, max: 120, value: 20, unit: " req/s" })}
        ${slider("q-servers", "Servers", { min: 1, max: 16, value: 2 })}
        ${slider("q-svc", "Service time per request", { min: 10, max: 300, step: 10, value: 80, unit: " ms" })}
        <div class="actions"><button class="btn ghost small" data-preset="burst">Preset: flash sale (90 req/s)</button><button class="btn ghost small" data-preset="reset">Reset simulation</button></div>
      </div>
      <div class="stage">
        <div class="hint" style="padding:8px 10px 0;margin:0">Queue (waiting requests)</div>
        <div class="lane" data-queue></div>
        <div class="servers" data-servers></div>
      </div>
    </div>
    <div class="stats" data-stats></div>
    <div class="hint" style="margin:12px 0 4px">p99 latency over time (last 30 s)</div>
    <div class="stage" style="min-height:0"><canvas data-chart></canvas></div>
    <div class="phase" data-phase></div>
  </div>`;
  wireSliders(el);
  const root = $(".lab-q", el);
  const rateEl = $("#q-rate", el), srvEl = $("#q-servers", el), svcEl = $("#q-svc", el);

  // Exact FCFS multi-server simulation in simulated time (seconds).
  let t = 0, nextArrival = 0, queue = [], servers = [], inService = [], done = [], dropped = 0, history = [];
  const exp = (mean) => -Math.log(1 - Math.random()) * mean;
  function reset() {
    t = 0; queue = []; inService = []; done = []; dropped = 0; history = [];
    servers = Array.from({ length: +srvEl.value }, () => 0);
    nextArrival = exp(1 / +rateEl.value);
  }
  reset();

  let phase = 0; // 0: overload not seen yet · 1: saw p99 explode · 2: recovered (done)
  function step(dt) {
    const target = t + dt;
    const rate = +rateEl.value, svc = +svcEl.value / 1000;
    // Resize the server pool (removed servers finish their current job; it lives in inService).
    const want = +srvEl.value;
    while (servers.length < want) servers.push(t);
    if (servers.length > want) servers = servers.sort((a, b) => a - b).slice(0, want);

    while (nextArrival <= target) {
      if (queue.length < 3000) queue.push(nextArrival); else dropped++;
      nextArrival += exp(1 / rate);
    }
    // Assign queued requests to the earliest-free server while that start time has been reached.
    for (;;) {
      if (!queue.length) break;
      let si = 0;
      for (let i = 1; i < servers.length; i++) if (servers[i] < servers[si]) si = i;
      const start = Math.max(servers[si], queue[0]);
      if (start > target) break;
      const arrive = queue.shift();
      const finish = start + exp(svc);
      servers[si] = finish;
      inService.push({ arrive, start, finish });
    }
    t = target;
    inService = inService.filter((j) => {
      if (j.finish <= t) { done.push({ at: j.finish, lat: (j.finish - j.arrive) * 1000 }); return false; }
      return true;
    });
    done = done.filter((d) => d.at > t - 5);
  }

  function pct(arr, p) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  }

  const chart = $("[data-chart]", el);
  function drawChart() {
    const dpr = devicePixelRatio || 1, w = chart.clientWidth, h = 90;
    chart.width = w * dpr; chart.height = h * dpr;
    const g = chart.getContext("2d");
    g.scale(dpr, dpr);
    const cs = getComputedStyle(root);
    const max = Math.max(500, ...history.map((x) => x.p99));
    g.strokeStyle = cs.getPropertyValue("--line"); g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, h - (250 / max) * (h - 10)); g.lineTo(w, h - (250 / max) * (h - 10)); g.stroke();
    g.fillStyle = cs.getPropertyValue("--muted"); g.font = "11px IBM Plex Mono, monospace";
    g.fillText("250 ms", 4, h - (250 / max) * (h - 10) - 3);
    g.fillText(`${fmt(max)} ms`, 4, 11);
    g.strokeStyle = cs.getPropertyValue("--accent"); g.lineWidth = 2; g.beginPath();
    history.forEach((pt, i) => {
      const x = (i / 299) * w, y = h - (pt.p99 / max) * (h - 10);
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    });
    g.stroke();
  }

  let acc = 0;
  const stop = ticker((dt) => {
    step(dt);
    acc += dt;
    if (acc < 0.1) return;
    acc = 0;
    const rate = +rateEl.value, svc = +svcEl.value, c = servers.length;
    const rho = (rate * svc) / 1000 / c;
    // Waiting requests count with their age so far: a lower bound on their eventual latency.
    const lats = done.map((d) => d.lat).concat(queue.map((a) => (t - a) * 1000));
    const p50 = pct(lats, 50), p99 = pct(lats, 99);
    const thr = done.length / Math.min(5, Math.max(t, 0.001));
    history.push({ p99 }); if (history.length > 300) history.shift();

    const shown = Math.min(queue.length, 80);
    $("[data-queue]", el).innerHTML = Array.from({ length: shown }, () => '<i class="dot"></i>').join("")
      + (queue.length > shown ? `<span class="mono" style="font-size:12px">+${fmt(queue.length - shown)}</span>` : "")
      + (queue.length === 0 ? '<span class="hint" style="margin:0">empty: every request is served immediately</span>' : "");
    $("[data-servers]", el).innerHTML = servers.map((f, i) => `<div class="srv ${f > t ? "busy" : ""}">S${i + 1}</div>`).join("");
    $("[data-stats]", el).innerHTML =
      stat(`${fmt(rho * 100)}%`, "offered utilisation") + stat(fmt(queue.length), "queue length")
      + stat(`${fmt(p50)} ms`, "p50 latency") + stat(`${fmt(p99)} ms`, "p99 latency")
      + stat(`${fmt(thr, 1)}/s`, "throughput") + (dropped ? stat(fmt(dropped), "dropped (queue full)") : "");
    drawChart();

    if (phase === 0 && rho >= 0.9 && p99 >= 1000) phase = 1;
    if (phase === 1 && rho < 0.9 && p99 < 250 && done.length >= 20) { phase = 2; ctx.done(); }
    const ph = $("[data-phase]", el);
    ph.innerHTML = phase === 0
      ? `Step 1: raise the arrival rate (or service time) until utilisation is ≥ 90% and p99 passes 1,000 ms. ${rho >= 0.9 ? chip("utilisation ≥ 90%, now wait for the queue to build") : ""}`
      : phase === 1
        ? `<b>p99 exploded.</b> Step 2: add servers (scale out) until p99 drops back under 250 ms. Watch the queue drain.`
        : `✅ You saw it: the same per-request speed, but queueing at high utilisation multiplied latency. More servers lowered utilisation and the tail recovered.`;
  });

  el.addEventListener("click", (e) => {
    const p = e.target.dataset?.preset;
    if (p === "burst") { rateEl.value = 90; rateEl.dispatchEvent(new Event("input", { bubbles: true })); }
    if (p === "reset") reset();
  });
  return stop;
}
const chip = (t) => `<span class="chip warn">${esc(t)}</span>`;

export default {
  id: "scalability",
  section: "Foundations",
  title: "Performance & scalability",
  emoji: "📈",
  minutes: 12,
  summary: "Latency vs throughput, scaling up vs out, and why systems slow to a crawl near 100% utilisation.",
  primer: "performance-vs-scalability",
  read,
  labs: [{
    title: "Queue simulator",
    intro: "Requests arrive at random, wait in a queue, and are served by a pool of servers. Every number here is measured from a live simulation.",
    goal: "Push utilisation above 90% until p99 passes 1,000 ms, then add servers until p99 is back under 250 ms.",
    mount: mountQueue,
  }],
  quiz: [
    {
      q: "A service answers each request in 15 ms, but at 2,000 req/s responses take 4 seconds. What is the problem?",
      options: ["Performance", "Scalability", "Availability", "Consistency"],
      answer: 1,
      why: "It's fast for a single user (good performance) but doesn't stay fast as load grows. That's a scalability problem.",
    },
    {
      q: "A single server is at 90% utilisation. Roughly how does the average response time compare to the raw service time?",
      options: ["About the same", "About 2×", "About 10×", "About 100×"],
      answer: 2,
      why: "Using service ÷ (1 − utilisation): 1 ÷ 0.1 = 10×. At 99% it would be 100×.",
    },
    {
      q: "Why do teams plan for around 60–70% peak utilisation instead of 100%?",
      options: [
        "Servers overheat above 70%",
        "Queueing makes latency rise sharply as utilisation approaches 100%, and bursts need headroom",
        "Cloud providers charge extra above 70%",
        "Load balancers can't route above 70%",
      ],
      answer: 1,
      why: "Random bursts need spare capacity to drain. Without headroom, queues grow and tail latency explodes.",
    },
    {
      q: "What must be true of app servers before you can scale them horizontally behind a load balancer?",
      options: ["They must run on identical hardware", "They must be stateless: session and data state live in shared stores", "They must use the same database connection", "They must be scaled vertically first"],
      answer: 1,
      why: "If a user's session lives in one server's memory, the next request routed elsewhere loses it. Keep state outside the servers.",
    },
    {
      q: "Which metric best describes what your unluckiest users experience?",
      options: ["Average latency", "p50 latency", "p99 latency", "Throughput"],
      answer: 2,
      why: "p99 is the latency that only 1% of requests exceed. Averages hide the tail.",
    },
    {
      q: "Every request makes one query to a single overloaded database. What happens if you double the app servers?",
      options: ["Latency halves", "Throughput doubles", "Little improves: requests now queue at the database instead", "The database scales automatically"],
      answer: 2,
      why: "Scaling a non-bottleneck doesn't help. Find the bottleneck first, then scale that.",
    },
  ],
};
