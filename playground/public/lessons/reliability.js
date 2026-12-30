import { $, $$, esc, busy, stat, chip, fmt } from "../lib.js";

const css = (el, name) => getComputedStyle(el).getPropertyValue(name).trim() || "#888";
const CH = ["push", "email", "sms", "in-app"];

export default {
  id: "reliability",
  section: "Reliability & patterns",
  title: "Failing gracefully",
  emoji: "🛡️",
  minutes: 16,
  summary: "Rate limits, retries with backoff and jitter, circuit breakers, dedup and dead-letter queues: how systems stay up when parts of them fail.",
  primer: "availability-patterns",

  read: `
    <h3>Failure is normal</h3>
    <p>With enough machines, something is always broken: a provider times out, a disk fills up, a deploy goes wrong. Reliable systems don't avoid failure. They <b>contain</b> it, so one bad part doesn't take everything else down.</p>
    <p>This lesson covers six tools. The lab uses all of them inside a notification system (push, email, SMS, in-app).</p>

    <h3>1. Deduplication</h3>
    <p>Upstream services retry, and queues redeliver. Give every event an ID and remember the IDs you've seen (for example in Redis with a 24-hour TTL). If an ID repeats, drop the event. Nobody should get the same "Your order shipped" text twice.</p>

    <h3>2. Rate limiting</h3>
    <p>A rate limiter caps how often something may happen, such as "at most 3 marketing notifications per user per minute". It protects users from spam and protects your system from a buggy caller that suddenly sends 10,000 requests.</p>
    <dl class="terms">
      <dt>Fixed window</dt><dd>Count requests per clock window (say 12:00–12:01). Simple, but allows a burst at window edges.</dd>
      <dt>Sliding window</dt><dd>Count over the last N seconds from now. Smoother, slightly more memory.</dd>
      <dt>Token bucket</dt><dd>Tokens refill at a steady rate; each request spends one. Allows short bursts up to the bucket size.</dd>
    </dl>

    <h3>3. Retries with exponential backoff and jitter</h3>
    <p>Many failures are temporary, so retrying is sensible. But how you retry matters:</p>
    <ul>
      <li><b>Immediate retries</b> hammer a server that is already struggling.</li>
      <li><b>Exponential backoff</b> waits 1 s, 2 s, 4 s, 8 s… between attempts, giving the server room to recover.</li>
      <li><b>Jitter</b> adds randomness to each wait. Without it, every client that failed at the same moment retries at the same moment, creating a synchronised spike: the <b>thundering herd</b>.</li>
    </ul>
    <div class="analogy">A shop's doors open after a power cut. If everyone outside was told "come back in exactly 5 minutes", the whole crowd rushes the door at once. If each person waits a random 0–5 minutes, people trickle in and the staff can cope.</div>

    <h3>4. Circuit breaker</h3>
    <p>If a provider is clearly down, retrying every request wastes time and threads. A circuit breaker watches for failures and <b>stops calling</b> for a while.</p>
    <svg viewBox="0 0 560 170" role="img" aria-label="Circuit breaker states: closed, open, half-open">
      <defs><marker id="rl-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10z" fill="currentColor"/></marker></defs>
      <g fill="none" stroke-width="2">
        <rect x="20" y="55" width="120" height="50" rx="25" stroke="var(--ok)"/>
        <rect x="420" y="55" width="120" height="50" rx="25" stroke="var(--bad)"/>
        <rect x="220" y="115" width="120" height="44" rx="22" stroke="var(--warn)"/>
      </g>
      <g fill="none" stroke="currentColor" stroke-width="1.3">
        <path d="M140 70 Q280 20 420 70" marker-end="url(#rl-arrow)"/>
        <path d="M470 105 Q440 140 342 137" marker-end="url(#rl-arrow)"/>
        <path d="M220 137 Q110 140 85 107" marker-end="url(#rl-arrow)"/>
        <path d="M300 115 Q380 95 430 100" marker-end="url(#rl-arrow)" stroke-dasharray="4 3"/>
      </g>
      <g fill="currentColor" font-family="IBM Plex Sans, sans-serif" font-size="13" text-anchor="middle">
        <text x="80" y="85">Closed</text><text x="480" y="85">Open</text><text x="280" y="142">Half-open</text>
        <text x="280" y="30" font-size="12">N failures in a row</text>
        <text x="500" y="150" font-size="12">cooldown ends</text>
        <text x="120" y="160" font-size="12">probe succeeds</text>
        <text x="390" y="118" font-size="12">probe fails</text>
      </g>
    </svg>
    <ul>
      <li><b>Closed</b>: calls go through normally. Count consecutive failures.</li>
      <li><b>Open</b>: after N failures, fail fast without calling the provider.</li>
      <li><b>Half-open</b>: after a cooldown, let one probe through. Success closes the circuit; failure opens it again.</li>
    </ul>

    <h3>5. Dead-letter queue (DLQ)</h3>
    <p>When a job has used all its retries, don't silently drop it. Put it in a dead-letter queue. 50,000 messages in a DLQ is an alert someone can act on and replay. 50,000 silently lost messages is a support disaster.</p>

    <h3>6. Graceful degradation</h3>
    <p>When a dependency fails, serve something reduced instead of an error page: show cached recommendations, hide the "people also bought" widget, or send by email when push is down. Decide <i>in advance</i> which features are essential.</p>
    <div class="callout"><b>Channel-aware retries:</b> a push notification that arrives an hour late is useless, so retry it 1–2 times. A password-reset email matters, so retry it many times over longer gaps.</div>
    <div class="pitfall">Retries multiply load. If 3 layers each retry 3 times, one user click can become 27 calls to the bottom service during an outage.</div>`,

  labs: [
    {
      title: "Notification system",
      intro: "This drives the real router, rate limiter, dedup cache, circuit breakers and channel workers from <code>notification-system/src</code>. Breakers open after 3 straight failures and cool down for 5 s.",
      goal: "Make a provider fail, send events until its <b>circuit breaker opens</b>, and see jobs go to the dead-letter queue with <code>circuit-open</code>.",
      mount(el, ctx) {
        el.innerHTML = `
          <div class="lab-notify">
            <div class="grid2">
              <div class="card">
                <h3>Send an event</h3>
                <p class="hint">Reuse an event ID to see dedup. Use Burst to hit the rate limit.</p>
                <form>
                  <div class="row">
                    <div><label>User</label><select name="user"></select></div>
                    <div><label>Category</label><select name="cat"><option>marketing</option><option>order-updates</option><option>security</option></select></div>
                  </div>
                  <label>Event ID (blank = new)</label><input name="eid" placeholder="evt-1" class="mono">
                  <div class="actions"><button class="btn" type="submit">Send</button>
                    <button class="btn ghost" type="button" data-act="burst">Burst ×5</button>
                    <button class="btn ghost" type="button" data-act="reset">Reset</button></div>
                  <div class="err"></div>
                </form>
                <div class="n-last" style="margin-top:10px;font-size:14px"></div>
              </div>
              <div class="card">
                <h3>Channel providers</h3>
                <p class="hint">Tick <b>fail</b> to make a provider return HTTP 503.</p>
                <div class="n-channels"></div>
              </div>
            </div>
            <div class="card">
              <h3>User preferences</h3>
              <p class="hint">Highest authority first: regulatory (security always sends) → category opt-out → channel override → global default (SMS off unless opted in).</p>
              <div class="n-prefs" style="overflow-x:auto"></div>
            </div>
            <div class="card">
              <h3>Event log</h3>
              <table><thead><tr><th>Event</th><th>User</th><th>Category</th><th>Outcome</th></tr></thead><tbody class="n-log"></tbody></table>
            </div>
          </div>`;
        const form = $("form", el);
        let users = {};

        const breakerChip = (s) => chip(s, s === "closed" ? "ok" : s === "open" ? "bad" : "warn");
        const outcomeHtml = (e) => e.suppressed ? chip(`suppressed: ${e.suppressed}`, "warn")
          : e.outcomes.map((o) => chip(`${o.channel}: ${o.result}${o.detail ? ` (${o.detail})` : ""}`, o.result === "delivered" ? "ok" : o.result === "dead-lettered" ? "bad" : "")).join("");

        function checkGoal(s) {
          const open = CH.some((c) => s.channels[c].breaker === "open");
          const circuitDlq = s.log.some((e) => e.outcomes?.some((o) => o.detail === "circuit-open"));
          if (open || circuitDlq) ctx.done();
        }

        function render(s) {
          users = s.users;
          const cur = form.user.value || "alice";
          form.user.innerHTML = Object.keys(s.users).map((u) => `<option ${u === cur ? "selected" : ""}>${esc(u)}</option>`).join("");
          $(".n-channels", el).innerHTML = CH.map((c) => {
            const ch = s.channels[c];
            return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--line)">
              <div><b>${c}</b> ${breakerChip(ch.breaker)}<br><span class="mono" style="font-size:12px;color:var(--muted)">max ${ch.maxAttempts} attempts · delivered ${ch.delivered} · DLQ ${ch.deadLetters}</span></div>
              <label style="margin:0;display:flex;gap:6px;align-items:center;text-transform:none;letter-spacing:0;font-size:13px;color:var(--ink)">
                <input type="checkbox" data-fail="${c}" ${s.failing[c] ? "checked" : ""}> fail</label></div>`;
          }).join("") + `<div style="display:flex;justify-content:space-between;align-items:center;padding-top:8px;font-size:14px">
              <span>Rate limit (events/user/min)</span><input class="n-rl" type="number" min="1" max="100" value="${s.rateLimit}" style="width:70px"></div>`;
          const sel = (u, attr, v, opts) => `<select data-pref-user="${esc(u)}" ${attr} style="padding:3px 4px;font-size:12px;min-width:84px">${opts.map(([val, lab]) => `<option value="${val}" ${v === val ? "selected" : ""}>${lab}</option>`).join("")}</select>`;
          $(".n-prefs", el).innerHTML = `<table><thead><tr><th>User</th>${CH.map((c) => `<th>${c}</th>`).join("")}<th>Marketing</th></tr></thead><tbody>` +
            Object.entries(s.users).map(([u, p]) => `<tr><td><b>${esc(u)}</b></td>${CH.map((c) => {
              const v = p.channels[c] === undefined ? "" : p.channels[c] ? "1" : "0";
              return `<td>${sel(u, `data-pref-ch="${c}"`, v, [["", "default"], ["1", "on"], ["0", "off"]])}</td>`;
            }).join("")}<td>${sel(u, 'data-pref-cat="marketing"', p.categories.marketing === false ? "0" : "", [["", "default"], ["0", "opt-out"]])}</td></tr>`).join("") + `</tbody></table>`;
          $(".n-log", el).innerHTML = s.log.length ? s.log.map((e) => `<tr><td class="mono">${esc(e.id)}</td><td>${esc(e.userId)}</td><td>${esc(e.category)}</td><td>${outcomeHtml(e)}</td></tr>`).join("")
            : `<tr><td colspan="4" class="empty">No events yet.</td></tr>`;
          checkGoal(s);
        }

        const load = () => ctx.api("/api/notify").then(render).catch(() => {});
        async function sendOne(id) {
          const r = await ctx.api("/api/notify/send", { userId: form.user.value, category: form.cat.value, id });
          $(".n-last", el).innerHTML = `<b class="mono">${esc(r.entry.id)}</b> → ${outcomeHtml(r.entry)}`;
          render(r.state);
        }

        form.addEventListener("submit", (e) => {
          e.preventDefault(); $(".err", el).textContent = "";
          busy(e.submitter, () => sendOne(form.eid.value).catch((x) => { $(".err", el).textContent = x.message; }));
        });
        form.addEventListener("click", (e) => {
          const act = e.target.dataset?.act;
          if (act === "burst") busy(e.target, async () => { for (let i = 0; i < 5; i++) await sendOne(""); });
          if (act === "reset") ctx.api("/api/notify/reset", { rateLimit: +($(".n-rl", el)?.value || 3) }).then((s) => { $(".n-last", el).innerHTML = ""; render(s); });
        });
        el.addEventListener("change", async (e) => {
          const t = e.target;
          if (t.dataset.fail) return render(await ctx.api("/api/notify/failing", { channel: t.dataset.fail, failing: t.checked }));
          if (t.classList.contains("n-rl")) {
            $(".n-last", el).innerHTML = chip("rate limit changed: state reset", "acc");
            return render(await ctx.api("/api/notify/reset", { rateLimit: +t.value }));
          }
          if (t.dataset.prefUser) {
            const u = t.dataset.prefUser, p = structuredClone(users[u]);
            if (t.dataset.prefCh) { if (t.value === "") delete p.channels[t.dataset.prefCh]; else p.channels[t.dataset.prefCh] = t.value === "1"; }
            if (t.dataset.prefCat) { if (t.value === "") delete p.categories.marketing; else p.categories.marketing = false; }
            render(await ctx.api("/api/notify/prefs", { userId: u, ...p }));
          }
        });

        load();
        // Poll so breakers visibly move from open → half-open after the cooldown.
        const timer = setInterval(() => {
          if (!el.isConnected) return;
          if (el.contains(document.activeElement) && document.activeElement.tagName === "SELECT") return;
          load();
        }, 2000);
        return () => clearInterval(timer);
      },
    },
    {
      title: "Retry storm visualiser",
      intro: "200 clients send a request at the same moment. The server is down for the first 3 seconds, then serves at most 40 requests per 100 ms tick. Every failed request is retried using the strategy you choose.",
      goal: "Run all three strategies and compare them. Notice how plain exponential backoff retries in synchronised spikes, and jitter flattens them.",
      mount(el, ctx) {
        el.innerHTML = `
          <div class="lab-storm">
            <div class="actions" style="margin-top:0">
              <label style="margin:0;display:flex;gap:6px;align-items:center;text-transform:none;letter-spacing:0;font-size:14px;color:var(--ink)"><input type="radio" name="rs" value="none" checked> Immediate retry</label>
              <label style="margin:0;display:flex;gap:6px;align-items:center;text-transform:none;letter-spacing:0;font-size:14px;color:var(--ink)"><input type="radio" name="rs" value="exp"> Exponential backoff</label>
              <label style="margin:0;display:flex;gap:6px;align-items:center;text-transform:none;letter-spacing:0;font-size:14px;color:var(--ink)"><input type="radio" name="rs" value="jitter"> Exponential + jitter</label>
              <button class="btn" data-act="run">Run</button>
            </div>
            <div class="stage" style="min-height:0;padding:6px;margin-top:12px"><canvas style="width:100%;height:190px;display:block"></canvas></div>
            <p class="hint" style="margin-top:6px">Bars: requests that reached the server each tick (green = served, red = rejected). Shaded area: server down. Dashed line: capacity.</p>
            <table style="margin-top:6px"><thead><tr><th>Strategy</th><th>Peak req/tick</th><th>Requests while down</th><th>Total requests</th><th>All served by</th></tr></thead><tbody class="rs-table"><tr><td colspan="5" class="empty">Run a strategy to compare.</td></tr></tbody></table>
          </div>`;
        const CLIENTS = 200, DOWN = 30, CAP = 40, TICKS = 150, CAP_DELAY = 16;
        const NAMES = { none: "Immediate retry", exp: "Exponential backoff", jitter: "Exponential + jitter" };
        const results = {};
        const canvas = $("canvas", el);

        function simulate(strategy) {
          const next = new Array(CLIENTS).fill(0), attempts = new Array(CLIENTS).fill(0), served = new Array(CLIENTS).fill(false);
          const ticks = [];
          let whileDown = 0, total = 0, doneAt = null;
          for (let t = 0; t < TICKS; t++) {
            const arriving = [];
            for (let c = 0; c < CLIENTS; c++) if (!served[c] && next[c] === t) arriving.push(c);
            // Server picks requests in random order up to capacity.
            arriving.sort(() => Math.random() - 0.5);
            const cap = t < DOWN ? 0 : CAP;
            let ok = 0;
            arriving.forEach((c, i) => {
              total++;
              if (t < DOWN) whileDown++;
              if (i < cap) { served[c] = true; ok++; return; }
              attempts[c]++;
              const base = Math.min(CAP_DELAY, 2 ** (attempts[c] - 1));
              const delay = strategy === "none" ? 1 : strategy === "exp" ? base : 1 + Math.floor(Math.random() * base * 2);
              next[c] = t + delay;
            });
            ticks.push({ ok, fail: arriving.length - ok });
            if (doneAt === null && served.every(Boolean)) doneAt = t;
          }
          return { ticks, whileDown, total, doneAt, peak: Math.max(...ticks.map((x) => x.ok + x.fail)) };
        }

        function draw(r) {
          const dpr = window.devicePixelRatio || 1;
          const w = canvas.clientWidth, h = canvas.clientHeight;
          canvas.width = w * dpr; canvas.height = h * dpr;
          const g = canvas.getContext("2d");
          g.setTransform(dpr, 0, 0, dpr, 0, 0);
          const top = CLIENTS * 1.05, bw = w / TICKS;
          const y = (v) => h - 4 - (v / top) * (h - 10);
          g.fillStyle = css(el, "--bad-soft");
          g.fillRect(0, 0, DOWN * bw, h);
          r.ticks.forEach((tk, i) => {
            g.fillStyle = css(el, "--ok");
            g.fillRect(i * bw, y(tk.ok), Math.max(1, bw - 1), h - 4 - y(tk.ok));
            g.fillStyle = css(el, "--bad");
            g.fillRect(i * bw, y(tk.ok + tk.fail), Math.max(1, bw - 1), y(tk.ok) - y(tk.ok + tk.fail));
          });
          g.strokeStyle = css(el, "--ink"); g.setLineDash([5, 4]); g.lineWidth = 1;
          g.beginPath(); g.moveTo(DOWN * bw, y(CAP)); g.lineTo(w, y(CAP)); g.stroke(); g.setLineDash([]);
          g.fillStyle = css(el, "--muted"); g.font = "11px IBM Plex Mono, monospace";
          g.fillText("server down", 6, 14); g.fillText(`capacity ${CAP}/tick`, DOWN * bw + 6, y(CAP) - 4);
        }

        function renderTable() {
          $(".rs-table", el).innerHTML = Object.entries(results).map(([k, r]) => `<tr><td>${NAMES[k]}</td><td class="mono">${r.peak}</td><td class="mono">${fmt(r.whileDown)}</td><td class="mono">${fmt(r.total)}</td>
            <td class="mono">${r.doneAt === null ? `not within ${TICKS / 10} s` : `${((r.doneAt + 1) / 10).toFixed(1)} s`}</td></tr>`).join("");
        }

        $("[data-act=run]", el).addEventListener("click", () => {
          const strategy = $("input[name=rs]:checked", el).value;
          const r = simulate(strategy);
          results[strategy] = r;
          draw(r);
          renderTable();
          if (Object.keys(results).length === 3) ctx.done();
        });
        const onResize = () => { const last = Object.values(results).at(-1); if (last) draw(last); };
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
      },
    },
  ],

  quiz: [
    {
      q: "Why add <b>jitter</b> to exponential backoff?",
      options: ["To make retries faster", "So clients that failed together don't all retry at the same instant", "To encrypt the retry", "To reduce the number of attempts"],
      answer: 1,
      why: "Without jitter, clients stay in lockstep and retry as one synchronised wave: the thundering herd. Randomness spreads them out.",
    },
    {
      q: "A circuit breaker is <b>open</b>. What happens to a new call?",
      options: ["It is sent to the provider normally", "It fails fast without calling the provider", "It waits until the provider recovers", "It is sent twice"],
      answer: 1,
      why: "Open means \"the provider is down; don't waste time on it\". Calls fail immediately until the cooldown lets a half-open probe through.",
    },
    {
      q: "What happens in the <b>half-open</b> state?",
      options: ["Half the calls go through", "One trial call is allowed; success closes the circuit, failure reopens it", "The breaker resets its counters and stays closed", "Calls are queued"],
      answer: 1,
      why: "Half-open is a careful test. One probe decides whether the provider has recovered.",
    },
    {
      q: "A job has failed all its retries. What should happen?",
      options: ["Drop it silently", "Retry forever", "Move it to a dead-letter queue and alert", "Restart the worker"],
      answer: 2,
      why: "A DLQ keeps failed jobs visible and replayable. Silent loss is the worst outcome.",
    },
    {
      q: "The notification router checks dedup, then preferences, then the rate limit, <i>before</i> creating delivery jobs. Why check early?",
      options: ["It's required by law", "Dropping unwanted work early is far cheaper than discarding it at the end of the pipeline", "Workers can't read preferences", "It makes the queue ordered"],
      answer: 1,
      why: "Every stage a doomed message passes through costs queue space, worker time and provider calls. Cheap checks belong at the front.",
    },
    {
      q: "A fixed-window limiter allows 100 requests per minute. A client sends 100 at 12:00:59 and 100 at 12:01:00. What happens?",
      options: ["Only 100 are allowed in total", "All 200 are allowed: each burst falls in a different window", "All 200 are rejected", "The limiter crashes"],
      answer: 1,
      why: "That's the known weakness of fixed windows: bursts at the boundary. Sliding windows or token buckets smooth it out.",
    },
    {
      q: "Your recommendations service is down. What is graceful degradation?",
      options: ["Show an error page for the whole site", "Show the page without recommendations, or with cached ones", "Retry until it works", "Restart the database"],
      answer: 1,
      why: "Serve the essential experience and drop or fake the non-essential part, instead of failing everything.",
    },
  ],
};
