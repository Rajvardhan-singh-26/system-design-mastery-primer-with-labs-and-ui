import { $, esc, busy, stat, chip, slider, wireSliders, ticker, rand, fmt } from "../lib.js";

const css = (el, name) => getComputedStyle(el).getPropertyValue(name).trim() || "#888";

export default {
  id: "async",
  section: "Reliability & patterns",
  title: "Queues & asynchronism",
  emoji: "📬",
  minutes: 14,
  summary: "Move slow work off the request path with queues, protect it with back pressure, and make retries safe with idempotency keys.",
  primer: "asynchronism",

  read: `
    <h3>Why go asynchronous?</h3>
    <p>Some work is slow: sending an email, resizing a photo, generating a report. If the web server does it while the user waits, every request takes seconds and the server's threads stay busy the whole time.</p>
    <p>The fix is to <b>accept the request, put the work on a queue, and reply straight away</b>. Separate <b>workers</b> take jobs from the queue and do them in the background. The user sees "We're processing your upload" instead of a spinner.</p>

    <svg viewBox="0 0 560 150" role="img" aria-label="Producer sends jobs to a queue, workers pull from it">
      <g fill="none" stroke="currentColor" stroke-width="1.5">
        <rect x="10" y="50" width="110" height="50" rx="8"/>
        <rect x="190" y="50" width="170" height="50" rx="8" stroke="var(--accent)"/>
        <rect x="440" y="10" width="110" height="36" rx="8"/>
        <rect x="440" y="57" width="110" height="36" rx="8"/>
        <rect x="440" y="104" width="110" height="36" rx="8"/>
        <path d="M120 75 H185" marker-end="url(#aq-arrow)"/>
        <path d="M360 75 L435 28 M360 75 H435 M360 75 L435 122" marker-end="url(#aq-arrow)"/>
      </g>
      <g fill="var(--accent)"><rect x="205" y="62" width="22" height="26" rx="3"/><rect x="233" y="62" width="22" height="26" rx="3"/><rect x="261" y="62" width="22" height="26" rx="3"/><rect x="289" y="62" width="22" height="26" rx="3" opacity=".5"/></g>
      <g fill="currentColor" font-size="13" text-anchor="middle" font-family="IBM Plex Sans, sans-serif">
        <text x="65" y="80">Web server</text><text x="275" y="40">Queue</text>
        <text x="495" y="33">Worker 1</text><text x="495" y="80">Worker 2</text><text x="495" y="127">Worker 3</text>
      </g>
      <defs><marker id="aq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10z" fill="currentColor"/></marker></defs>
    </svg>

    <dl class="terms">
      <dt>Message queue</dt><dd>A buffer (RabbitMQ, SQS, Kafka) that holds messages until a consumer reads them.</dd>
      <dt>Task queue</dt><dd>A queue whose messages are jobs to run, such as Celery or Sidekiq jobs.</dd>
      <dt>Producer / consumer</dt><dd>Whoever puts work on the queue / whoever takes it off and does it.</dd>
      <dt>Back pressure</dt><dd>Refusing new work when the queue is full, so the system slows its callers down instead of falling over.</dd>
    </dl>

    <div class="analogy">A restaurant kitchen. The waiter (producer) pins orders on a rail (queue) and goes back to the tables. The cooks (workers) take orders off the rail in turn. If orders arrive faster than the cooks can cook, the rail gets longer and every meal arrives later.</div>

    <h3>Queues hide overload, they don't fix it</h3>
    <p>A queue smooths out short bursts. But if jobs arrive faster than workers finish them <i>for a long time</i>, the queue grows without limit. Each new job waits behind all the others, so latency keeps climbing until memory runs out.</p>
    <p>You have three ways out: <b>add workers</b> (more capacity), <b>slow the producers</b>, or <b>apply back pressure</b>: cap the queue size and reject new work with an HTTP 503 or 429 so clients back off and retry later. A fast "no" is better than a "yes" that times out ten minutes later.</p>
    <div class="callout"><b>Rule of thumb:</b> if arrival rate &gt; service rate, the queue grows forever. Utilisation near 100% means waiting times explode, even before you hit 100%.</div>

    <h3>At-least-once delivery and idempotency</h3>
    <p>Queues and networks lose acknowledgements. A worker might charge a card, then crash before saying "done", so the queue redelivers the job. Most queues therefore promise <b>at-least-once</b> delivery: you will get every message, sometimes twice.</p>
    <p>"Exactly-once delivery" is practically impossible. What you <i>can</i> build is <b>exactly-once processing</b>: give every operation an <b>idempotency key</b> (like <code>pay-123</code>). The first time you see the key, do the work and store the result. Any repeat of the same key just returns the stored result without doing the work again.</p>
    <div class="pitfall">Generating the idempotency key on the server per request defeats the point. The <i>client</i> must create it once and send the same key on every retry.</div>

    <h3>Costs of going async</h3>
    <ul>
      <li>More moving parts: a broker to run, monitor and scale.</li>
      <li>The user doesn't get the result immediately, so you need status pages, polling or notifications.</li>
      <li>Ordering, duplicates and poison messages (jobs that always fail) need handling; that's what dead-letter queues are for.</li>
      <li>For cheap, fast work, a queue adds latency and complexity for no gain. Do it inline.</li>
    </ul>`,

  labs: [
    {
      title: "Producer / consumer simulator",
      intro: "Jobs arrive at the producer rate. Each worker finishes about 4 jobs per second. Watch the queue depth chart and the latency.",
      goal: "Overload it: push the producer past what the workers can handle until the queue holds more than 50 jobs. Then <b>stabilise</b> it with more workers or back pressure, and keep it steady for 3 seconds.",
      mount(el, ctx) {
        el.innerHTML = `
          <style>
            .lab-queue .strip { display:flex; flex-wrap:wrap; gap:3px; min-height:24px; align-items:center; margin:8px 0; }
            .lab-queue .strip i { width:10px; height:16px; border-radius:2px; background:var(--accent); display:inline-block; }
            .lab-queue .workers { display:flex; gap:6px; flex-wrap:wrap; margin:6px 0 10px; }
            .lab-queue .workers .node { min-width:54px; padding:4px 6px; font-size:12px; }
            .lab-queue canvas { width:100%; height:150px; display:block; }
          </style>
          <div class="lab-queue">
            <div class="grid2">
              <div>
                ${slider("aq-rate", "Producer rate", { min: 1, max: 40, value: 6, unit: " jobs/s" })}
                ${slider("aq-workers", "Workers", { min: 1, max: 10, value: 2 })}
              </div>
              <div>
                ${slider("aq-max", "Queue max size", { min: 10, max: 200, step: 10, value: 60 })}
                <label style="display:flex;gap:8px;align-items:center;text-transform:none;letter-spacing:0;font-size:14px;color:var(--ink)">
                  <input type="checkbox" id="aq-bp"> Back pressure: reject jobs when the queue is full</label>
                <div class="actions" style="margin-top:6px"><button class="btn ghost small" id="aq-reset">Reset</button><span id="aq-phase"></span></div>
              </div>
            </div>
            <div class="workers" id="aq-workerbox"></div>
            <div class="hint" style="margin:0">Queue <span id="aq-depth-label"></span></div>
            <div class="strip" id="aq-strip"></div>
            <div class="stage" style="min-height:0;padding:6px"><canvas id="aq-chart"></canvas></div>
            <div class="stats" id="aq-stats"></div>
          </div>`;
        wireSliders(el);
        const SERVICE_S = 0.25; // each job takes ~250 ms → ~4 jobs/s per worker
        let queue = [], workers = [], now = 0, acc = 0, rejected = 0, completed = 0;
        let latencies = [], history = [], sampleAcc = 0;
        let overloaded = false, stableFor = 0, finished = false;

        const rate = () => Number($("#aq-rate", el).value);
        const nWorkers = () => Number($("#aq-workers", el).value);
        const maxQ = () => Number($("#aq-max", el).value);
        const bp = () => $("#aq-bp", el).checked;

        function reset() {
          queue = []; workers = []; now = 0; acc = 0; rejected = 0; completed = 0; latencies = []; history = [];
        }
        $("#aq-reset", el).addEventListener("click", () => { reset(); overloaded = false; stableFor = 0; });

        const canvas = $("#aq-chart", el);
        function draw() {
          const dpr = window.devicePixelRatio || 1;
          const w = canvas.clientWidth, h = canvas.clientHeight;
          if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
          const g = canvas.getContext("2d");
          g.setTransform(dpr, 0, 0, dpr, 0, 0);
          g.clearRect(0, 0, w, h);
          const top = Math.max(60, maxQ() * 1.1, ...history);
          const y = (v) => h - 6 - (v / top) * (h - 14);
          if (bp()) { // cap line
            g.strokeStyle = css(el, "--bad"); g.setLineDash([5, 4]); g.lineWidth = 1;
            g.beginPath(); g.moveTo(0, y(maxQ())); g.lineTo(w, y(maxQ())); g.stroke(); g.setLineDash([]);
          }
          g.strokeStyle = css(el, "--accent"); g.lineWidth = 2; g.beginPath();
          history.forEach((v, i) => { const x = (i / 299) * w; i ? g.lineTo(x, y(v)) : g.moveTo(x, y(v)); });
          g.stroke();
          g.fillStyle = css(el, "--muted"); g.font = "11px IBM Plex Mono, monospace";
          g.fillText(`queue depth (max on chart ${fmt(top)})`, 6, 13);
        }

        function step(dt) {
          now += dt;
          // Arrivals
          acc += rate() * dt;
          while (acc >= 1) {
            acc -= 1;
            if (bp() && queue.length >= maxQ()) rejected++;
            else queue.push(now);
          }
          // Workers
          const n = nWorkers();
          while (workers.length < n) workers.push({ busyUntil: 0 });
          if (workers.length > n) workers.length = n;
          for (const wk of workers) {
            if (wk.busyUntil > now) continue;
            if (wk.busyUntil > 0) { completed++; wk.busyUntil = 0; }
            if (queue.length) {
              const enq = queue.shift();
              const service = SERVICE_S * rand(0.7, 1.3);
              wk.busyUntil = now + service;
              latencies.push(now - enq + service);
              if (latencies.length > 60) latencies.shift();
            }
          }
          sampleAcc += dt;
          if (sampleAcc >= 0.1) { sampleAcc = 0; history.push(queue.length); if (history.length > 300) history.shift(); }

          // Goal tracking
          if (queue.length > 50) overloaded = true;
          // Steady = drained, or capped by back pressure (latency is bounded either way).
          const steady = queue.length < 10 || (bp() && queue.length <= maxQ());
          if (overloaded && steady) stableFor += dt; else stableFor = 0;
          if (overloaded && stableFor >= 3 && !finished) { finished = true; ctx.done(); }
        }

        function render() {
          const busyCount = workers.filter((w) => w.busyUntil > now).length;
          const capacity = nWorkers() / SERVICE_S;
          const avgLat = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
          $("#aq-workerbox", el).innerHTML = workers.map((w, i) => `<div class="node ${w.busyUntil > now ? "hot" : ""}">W${i + 1}<br>${w.busyUntil > now ? "busy" : "idle"}</div>`).join("");
          const shown = Math.min(queue.length, 120);
          $("#aq-strip", el).innerHTML = "<i></i>".repeat(shown) + (queue.length > shown ? `<span class="mono" style="font-size:12px">&nbsp;+${fmt(queue.length - shown)}</span>` : "") || '<span class="empty">empty</span>';
          $("#aq-depth-label", el).textContent = `(${fmt(queue.length)} waiting)`;
          const over = rate() > capacity;
          $("#aq-stats", el).innerHTML =
            stat(`${rate()}/s`, "arrival rate") + stat(`${fmt(capacity)}/s`, "worker capacity") +
            stat(fmt(queue.length), "queue depth") + stat(`${fmt(avgLat, 2)} s`, "avg latency (recent)") +
            stat(fmt(rejected), "rejected (back pressure)") + stat(`${fmt(Math.min(100, (busyCount / Math.max(1, nWorkers())) * 100))}%`, "workers busy");
          $("#aq-phase", el).innerHTML = finished ? chip("goal reached", "ok")
            : overloaded ? (stableFor > 0 ? chip(`stabilising… ${stableFor.toFixed(1)} s`, "warn") : chip("overloaded: now stabilise it", "bad"))
            : over ? chip("arrivals exceed capacity", "warn") : chip("healthy", "ok");
          draw();
        }

        let renderAcc = 0;
        const stop = ticker((dt) => {
          step(dt);
          renderAcc += dt;
          if (renderAcc > 0.1) { renderAcc = 0; render(); }
        });
        render();
        return stop;
      },
    },
    {
      title: "Idempotent payments",
      intro: "This calls the <code>IdempotentProcessor</code> in <code>consistency/src/idempotency.ts</code>. Each delivery is a retry of the same payment, as if the client never got the response.",
      goal: "Deliver the same idempotency key 3 or more times and confirm the card is charged only once.",
      mount(el, ctx) {
        el.innerHTML = `
          <form class="lab-pay">
            <div class="row">
              <div><label>Idempotency key</label><input name="key" value="pay-123" class="mono"></div>
              <div><label>Amount</label><input name="amount" type="number" value="100"></div>
              <div><label>Deliveries</label><input name="deliveries" type="number" value="3" min="1" max="20"></div>
            </div>
            <div class="actions"><button class="btn" type="submit">Deliver</button>
              <button class="btn ghost" type="button" data-act="new">New key</button>
              <button class="btn ghost" type="button" data-act="reset">Reset ledger</button></div>
            <div class="err"></div>
          </form>
          <div class="pay-out"></div>`;
        const form = $("form", el), out = $(".pay-out", el), err = $(".err", el);
        function render(r, key) {
          const charged = r.ledger.reduce((s, l) => s + l.amount, 0);
          const forKey = r.ledger.filter((l) => l.key === key).length;
          const receipts = r.results ? [...new Set(r.results)] : [];
          out.innerHTML = (r.results ? `<p>${r.results.length} deliveries of <code>${esc(key)}</code> → receipt${receipts.length > 1 ? "s" : ""}: ${receipts.map((x) => chip(x, "acc")).join("")}
              ${receipts.length === 1 ? chip("same receipt every time", "ok") : ""}</p>` : "")
            + `<div class="stats">${stat(r.ledger.length, "charges executed (all keys)")}${stat(forKey, `charges for ${key || "this key"}`)}${stat(fmt(charged), "total charged")}</div>`
            + (r.ledger.length ? `<table style="margin-top:10px"><thead><tr><th>Key</th><th>Amount</th><th>Receipt</th></tr></thead><tbody>${r.ledger.map((l) => `<tr><td class="mono">${esc(l.key)}</td><td>${fmt(l.amount)}</td><td class="mono">${esc(l.receipt)}</td></tr>`).join("")}</tbody></table>` : "");
          if (r.results && r.results.length >= 3 && forKey === 1) ctx.done();
        }
        form.addEventListener("submit", (e) => {
          e.preventDefault(); err.textContent = "";
          const key = form.key.value.trim();
          busy(e.submitter, async () => {
            try { render(await ctx.api("/api/consistency/pay", { key, amount: +form.amount.value, deliveries: +form.deliveries.value }), key); }
            catch (x) { err.textContent = x.message; }
          });
        });
        form.addEventListener("click", async (e) => {
          const act = e.target.dataset?.act;
          if (act === "new") form.key.value = `pay-${Math.random().toString(36).slice(2, 7)}`;
          if (act === "reset") render(await ctx.api("/api/consistency/pay/reset", {}), form.key.value);
        });
        render({ ledger: [] }, form.key.value);
      },
    },
  ],

  quiz: [
    {
      q: "Jobs arrive at 12 per second. You have 2 workers, each finishing 4 jobs per second. What happens to the queue over the next hour?",
      options: ["It stays small because queues smooth out bursts", "It grows by about 4 jobs every second, and latency keeps rising", "It stays at exactly 12 jobs", "The workers speed up to match"],
      answer: 1,
      why: "Capacity is 2 × 4 = 8 jobs/s, but 12/s arrive, so the backlog grows by about 4 jobs/s. A queue only absorbs <i>temporary</i> bursts.",
    },
    {
      q: "What is back pressure?",
      options: ["Retrying failed jobs faster", "Rejecting or slowing new work when the system is full, so callers back off", "Compressing messages to save bandwidth", "Processing the newest job first"],
      answer: 1,
      why: "Back pressure pushes the overload back to the caller (for example HTTP 429/503) instead of letting the queue and latency grow without limit.",
    },
    {
      q: "Your queue guarantees at-least-once delivery. What must your consumer handle?",
      options: ["Messages that never arrive", "The same message arriving more than once", "Messages arriving encrypted", "Nothing; at-least-once means exactly once"],
      answer: 1,
      why: "At-least-once means no message is lost, but some are redelivered (for example after a lost acknowledgement). The consumer must be idempotent.",
    },
    {
      q: "Where should the idempotency key for a payment be created?",
      options: ["On the server, fresh for each request", "By the client, once per payment, and resent unchanged on every retry", "By the database, as an auto-increment ID", "By the load balancer"],
      answer: 1,
      why: "The key must identify the <i>operation</i>, not the attempt. If the server made a new key per request, every retry would look like a new payment.",
    },
    {
      q: "Which task is the <b>worst</b> fit for a background queue?",
      options: ["Sending a welcome email", "Generating a monthly PDF report", "Checking a user's password at login", "Transcoding an uploaded video"],
      answer: 2,
      why: "Login needs the answer right now and the check is fast. Queues suit slow work whose result the user doesn't need immediately.",
    },
    {
      q: "A job crashes the worker every time it runs. What stops it blocking the queue forever?",
      options: ["Retrying it forever", "Moving it to a dead-letter queue after a few attempts", "Restarting the broker", "Adding more workers"],
      answer: 1,
      why: "After a set number of attempts, a poison message goes to a dead-letter queue for a human or tool to inspect, so other jobs keep flowing.",
    },
  ],
};
