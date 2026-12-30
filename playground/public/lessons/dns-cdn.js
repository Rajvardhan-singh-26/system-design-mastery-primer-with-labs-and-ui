import { $, $$, esc, stat, chip, slider, wireSliders, ticker, sleep, fmt } from "../lib.js";

// ── DNS lookup walkthrough ─────────────────────────────────────────
const DNS_STEPS = [
  { id: "browser", name: "Browser cache", ms: 1, cache: true },
  { id: "os", name: "OS resolver cache", ms: 2, cache: true },
  { id: "resolver", name: "Recursive resolver (your ISP / 1.1.1.1)", ms: 12, cache: true },
  { id: "root", name: "Root server (.)", ms: 30 },
  { id: "tld", name: "TLD server (.com / .org)", ms: 30 },
  { id: "auth", name: "Authoritative server (example.com)", ms: 40 },
];
const DOMAINS = {
  "www.example.com": "93.184.216.34",
  "api.example.com": "93.184.216.80",
  "shop.example.org": "203.0.113.25",
};

function mountDns(el, ctx) {
  // cache[layer][domain] = expiresAt (ms, real time)
  const cache = { browser: {}, os: {}, resolver: {} };
  let sawCold = false, coldMs = 0;
  el.innerHTML = `
    <style>
      .lab-dns .chain { display: grid; gap: 6px; margin-top: 12px; }
      .lab-dns .hop { display: grid; grid-template-columns: 24px 1fr auto; gap: 10px; align-items: center; padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel-2); font-size: 14px; transition: border-color .2s, background .2s; }
      .lab-dns .hop.ask { border-color: var(--accent); background: var(--accent-soft); }
      .lab-dns .hop.hit { border-color: var(--ok); background: var(--ok-soft); }
      .lab-dns .hop.skip { opacity: .4; }
      .lab-dns .hop .ic { text-align: center; }
    </style>
    <div class="lab-dns">
      <div class="row">
        <div><label for="dns-domain">Domain</label><select id="dns-domain">${Object.keys(DOMAINS).map((d) => `<option>${d}</option>`).join("")}</select></div>
        <div>${slider("dns-ttl", "Record TTL", { min: 5, max: 120, value: 30, unit: " s" })}</div>
      </div>
      <div class="actions">
        <button class="btn" id="dns-go">Resolve</button>
        <button class="btn ghost" id="dns-clear-browser">Clear browser + OS cache</button>
        <button class="btn ghost" id="dns-clear-all">Clear every cache</button>
      </div>
      <div class="chain">${DNS_STEPS.map((s) => `<div class="hop" data-hop="${s.id}"><span class="ic">·</span><span>${s.name}</span><span class="mono">${s.ms} ms</span></div>`).join("")}</div>
      <div class="stats" id="dns-stats"></div>
      <div class="log" id="dns-log" style="margin-top:12px"><div class="empty">Lookups will appear here.</div></div>
    </div>`;
  wireSliders(el);
  let running = false;

  async function resolve() {
    if (running) return;
    running = true;
    const domain = $("#dns-domain", el).value;
    const ttl = Number($("#dns-ttl", el).value) * 1000;
    const now = Date.now();
    $$(".hop", el).forEach((h) => { h.className = "hop"; $(".ic", h).textContent = "·"; });
    let total = 0, answeredBy = null;
    for (const step of DNS_STEPS) {
      const hop = $(`[data-hop="${step.id}"]`, el);
      hop.classList.add("ask");
      $(".ic", hop).textContent = "?";
      await sleep(Math.max(120, step.ms * 8)); // slowed down so you can watch it
      total += step.ms;
      const hit = step.cache && (cache[step.id][domain] ?? 0) > Date.now();
      if (hit || step.id === "auth") {
        hop.classList.replace("ask", "hit");
        $(".ic", hop).textContent = "✓";
        answeredBy = step;
        break;
      }
      hop.classList.remove("ask");
      $(".ic", hop).textContent = step.cache ? "✗" : "→";
    }
    const idx = DNS_STEPS.indexOf(answeredBy);
    DNS_STEPS.slice(idx + 1).forEach((s) => $(`[data-hop="${s.id}"]`, el).classList.add("skip"));
    // Every cache on the way back stores the answer for TTL.
    for (const s of DNS_STEPS.slice(0, idx)) if (s.cache) cache[s.id][domain] = now + ttl;

    const cold = answeredBy.id === "auth";
    if (cold) { sawCold = true; coldMs = total; }
    $("#dns-stats", el).innerHTML = stat(`${total} ms`, "lookup time") + stat(answeredBy.name.split(" (")[0], "answered by")
      + stat(DOMAINS[domain], "IP address") + stat(`${Math.round(ttl / 1000)} s`, "cached for (TTL)");
    const log = $("#dns-log", el);
    if (log.querySelector(".empty")) log.innerHTML = "";
    log.insertAdjacentHTML("afterbegin", `<div>${new Date().toLocaleTimeString()} · ${esc(domain)} → ${DOMAINS[domain]} in <b>${total} ms</b> (${esc(answeredBy.name)})</div>`);
    if (!cold && sawCold && total * 10 <= coldMs) ctx.done();
    running = false;
  }

  $("#dns-go", el).addEventListener("click", resolve);
  $("#dns-clear-browser", el).addEventListener("click", () => { cache.browser = {}; cache.os = {}; });
  $("#dns-clear-all", el).addEventListener("click", () => { cache.browser = {}; cache.os = {}; cache.resolver = {}; });
}

// ── CDN simulator ─────────────────────────────────────────
const REGIONS = [
  { id: "na", name: "N. America", x: 140, y: 100, rtt: 40, origin: true },
  { id: "sa", name: "S. America", x: 205, y: 225, rtt: 140 },
  { id: "eu", name: "Europe", x: 305, y: 85, rtt: 110 },
  { id: "af", name: "Africa", x: 315, y: 195, rtt: 220 },
  { id: "as", name: "Asia", x: 455, y: 105, rtt: 200 },
  { id: "oc", name: "Oceania", x: 505, y: 235, rtt: 230 },
];
const EDGE_MS = 20;
const ASSETS = 20;
const REQ_PER_SIM_SEC = 20;
const SIM_SPEED = 15; // simulated seconds per real second
// Zipf-ish popularity: asset k is requested with weight 1/k.
const WEIGHTS = Array.from({ length: ASSETS }, (_, k) => 1 / (k + 1));
const WSUM = WEIGHTS.reduce((a, b) => a + b, 0);
function pickAsset() {
  let r = Math.random() * WSUM;
  for (let k = 0; k < ASSETS; k++) { r -= WEIGHTS[k]; if (r <= 0) return k; }
  return ASSETS - 1;
}

function mountCdn(el, ctx) {
  const origin = REGIONS.find((r) => r.origin);
  el.innerHTML = `
    <style>
      .lab-cdn svg { width: 100%; height: auto; display: block; }
      .lab-cdn .region text { font: 12px var(--sans); fill: var(--ink); }
      .lab-cdn .region .lat { font: 11px var(--mono); fill: var(--muted); }
      .lab-cdn .toggles { display: flex; gap: 16px; flex-wrap: wrap; align-items: center; margin-top: 10px; font-size: 14px; }
      .lab-cdn .toggles label { display: inline-flex; gap: 6px; align-items: center; text-transform: none; letter-spacing: 0; font-size: 14px; color: var(--ink); margin: 0; }
    </style>
    <div class="lab-cdn">
      <div class="stage">
        <svg viewBox="0 0 600 300" role="img" aria-label="World map with user regions and the origin server">
          <g id="cdn-lines"></g>
          <g id="cdn-regions">${REGIONS.map((r) => `
            <g class="region" data-r="${r.id}">
              <circle cx="${r.x}" cy="${r.y}" r="${r.origin ? 20 : 15}" fill="var(--panel)" stroke="${r.origin ? "var(--accent)" : "var(--line)"}" stroke-width="2"/>
              <text x="${r.x}" y="${r.y + 4}" text-anchor="middle">${r.origin ? "🏛" : "👥"}</text>
              <text x="${r.x}" y="${r.y + (r.origin ? 36 : 30)}" text-anchor="middle">${r.name}${r.origin ? " (origin)" : ""}</text>
              <text class="lat" x="${r.x}" y="${r.y + (r.origin ? 50 : 44)}" text-anchor="middle" data-lat="${r.id}">–</text>
              <rect class="edge" x="${r.x + 14}" y="${r.y - 26}" width="16" height="12" rx="2" fill="var(--ok)" opacity="0" data-edge="${r.id}"><title>CDN edge</title></rect>
            </g>`).join("")}</g>
          <g id="cdn-pulses"></g>
        </svg>
      </div>
      <div class="toggles">
        <label><input type="checkbox" id="cdn-on"> CDN enabled</label>
        <label><input type="radio" name="cdn-mode" value="pull" checked> Pull (fetch on first miss)</label>
        <label><input type="radio" name="cdn-mode" value="push"> Push (upload ahead of time)</label>
      </div>
      <div class="row">
        <div>${slider("cdn-ttl", "Edge TTL (simulated)", { min: 5, max: 600, step: 5, value: 60, unit: " s" })}</div>
      </div>
      <div class="actions">
        <button class="btn" id="cdn-run">Start traffic</button>
        <button class="btn ghost" id="cdn-publish">Publish new version of all assets</button>
        <button class="btn ghost" id="cdn-reset">Reset stats</button>
      </div>
      <div class="stats" id="cdn-stats"></div>
      <p class="hint" id="cdn-verdict" style="margin-top:10px"></p>
    </div>`;
  wireSliders(el);

  const NS = "http://www.w3.org/2000/svg";
  const pulsesG = $("#cdn-pulses", el);
  let edges = {};       // edges[region][asset] = { expires, version }
  let version = 1;
  let simTime = 0;
  let stats;
  let pulses = [];
  let running = false;
  let carry = 0;

  const cfg = () => ({
    on: $("#cdn-on", el).checked,
    mode: $('input[name="cdn-mode"]:checked', el).value,
    ttl: Number($("#cdn-ttl", el).value),
  });

  function resetStats() {
    stats = { n: 0, lat: 0, base: 0, origin: 0, hits: 0, stale: 0, uploads: 0, perRegion: Object.fromEntries(REGIONS.map((r) => [r.id, { n: 0, lat: 0 }])) };
    render();
  }

  function pushAll() {
    edges = {};
    for (const r of REGIONS) {
      edges[r.id] = {};
      for (let a = 0; a < ASSETS; a++) edges[r.id][a] = { expires: Infinity, version };
    }
    stats.uploads += REGIONS.length * ASSETS;
  }

  function applyConfig() {
    const c = cfg();
    edges = {};
    resetStats();
    if (c.on && c.mode === "push") pushAll();
    $$("[data-edge]", el).forEach((e) => e.setAttribute("opacity", c.on ? "1" : "0"));
    $("#cdn-ttl", el).disabled = !c.on || c.mode === "push";
  }

  function addPulse(region, toOrigin) {
    if (pulses.length > 40) return;
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("r", toOrigin ? 4 : 5);
    c.setAttribute("fill", toOrigin ? "var(--accent)" : "var(--ok)");
    pulsesG.append(c);
    pulses.push({ c, region, toOrigin, t: 0 });
  }

  function request() {
    const c = cfg();
    const region = REGIONS[Math.floor(Math.random() * REGIONS.length)];
    const asset = pickAsset();
    const base = region.rtt;
    let latency, toOrigin = false;
    if (!c.on) {
      latency = base; toOrigin = true;
    } else {
      const edge = (edges[region.id] ??= {});
      const entry = edge[asset];
      if (entry && entry.expires > simTime) {
        latency = EDGE_MS;
        stats.hits++;
        if (entry.version !== version) stats.stale++;
      } else if (c.mode === "push") {
        // Push: content should always be there; a missing asset is a gap in the upload.
        latency = EDGE_MS + base; toOrigin = true;
      } else {
        latency = EDGE_MS + base; toOrigin = true;
        edge[asset] = { expires: simTime + c.ttl, version };
      }
    }
    if (toOrigin) stats.origin++;
    stats.n++; stats.lat += latency; stats.base += base;
    const pr = stats.perRegion[region.id]; pr.n++; pr.lat += latency;
    if (Math.random() < 0.08) addPulse(region, toOrigin);
  }

  function render() {
    const s = stats;
    const avg = s.n ? s.lat / s.n : 0, baseAvg = s.n ? s.base / s.n : 0;
    const latCut = s.n ? 1 - avg / baseAvg : 0;
    const originCut = s.n ? 1 - s.origin / s.n : 0;
    $("#cdn-stats", el).innerHTML = stat(fmt(s.n), "requests")
      + stat(`${fmt(avg)} ms`, `avg latency (no CDN: ${fmt(baseAvg)} ms)`)
      + stat(`${fmt(latCut * 100)}%`, "latency saved")
      + stat(fmt(s.origin), `origin requests (${fmt(originCut * 100)}% saved)`)
      + stat(`${fmt(s.n ? (s.hits / s.n) * 100 : 0)}%`, "edge hit ratio")
      + stat(fmt(s.stale), "stale responses served")
      + (s.uploads ? stat(fmt(s.uploads), "push uploads") : "");
    for (const r of REGIONS) {
      const pr = s.perRegion[r.id];
      $(`[data-lat="${r.id}"]`, el).textContent = pr.n ? `${fmt(pr.lat / pr.n)} ms` : "–";
    }
    const c = cfg();
    const v = $("#cdn-verdict", el);
    if (s.n < 500) v.textContent = s.n ? `Collecting data… (${s.n}/500 requests)` : "Start traffic to see per-region latency.";
    else if (!c.on) v.innerHTML = `Baseline: every request crosses the ocean to the origin. Now turn the CDN on.`;
    else {
      const ok = latCut > 0.5 && originCut > 0.8;
      v.innerHTML = ok
        ? `${chip("goal reached", "ok")} Latency down ${fmt(latCut * 100)}% and origin load down ${fmt(originCut * 100)}%.`
        : `${chip("not yet", "warn")} Need >50% latency saved and >80% origin requests saved. ${c.mode === "pull" && c.ttl < 60 ? "A very short TTL means edges keep going back to the origin." : ""}`;
      if (ok) ctx.done();
    }
  }

  let renderAcc = 0;
  const stop = ticker((dt) => {
    if (running) {
      simTime += dt * SIM_SPEED;
      carry += dt * SIM_SPEED * REQ_PER_SIM_SEC;
      while (carry >= 1) { request(); carry--; }
    }
    // Animate pulses: misses travel to the origin and back, hits blink at the edge.
    pulses = pulses.filter((p) => {
      p.t += dt * 1.6;
      if (p.t >= 1) { p.c.remove(); return false; }
      if (p.toOrigin) {
        const k = p.t < 0.5 ? p.t * 2 : 2 - p.t * 2;
        p.c.setAttribute("cx", p.region.x + (origin.x - p.region.x) * k);
        p.c.setAttribute("cy", p.region.y + (origin.y - p.region.y) * k);
      } else {
        p.c.setAttribute("cx", p.region.x + 22);
        p.c.setAttribute("cy", p.region.y - 20);
        p.c.setAttribute("opacity", String(1 - p.t));
      }
      return true;
    });
    renderAcc += dt;
    if (renderAcc > 0.25) { renderAcc = 0; if (running) render(); }
  });

  $("#cdn-run", el).addEventListener("click", (e) => {
    running = !running;
    e.target.textContent = running ? "Pause traffic" : "Start traffic";
  });
  $("#cdn-reset", el).addEventListener("click", resetStats);
  $("#cdn-publish", el).addEventListener("click", () => {
    version++;
    if (cfg().on && cfg().mode === "push") pushAll();
    render();
  });
  el.addEventListener("change", (e) => { if (e.target.id === "cdn-on" || e.target.name === "cdn-mode") applyConfig(); });
  $("#cdn-ttl", el).addEventListener("change", resetStats);

  resetStats();
  applyConfig();
  return stop;
}

export default {
  id: "dns-cdn",
  section: "Building blocks",
  title: "DNS & CDNs",
  emoji: "🌍",
  minutes: 14,
  summary: "How a name becomes an IP address, and how edge caches put your content a few milliseconds from every user.",
  primer: "domain-name-system",
  read: `
    <h3>DNS: the internet's phone book</h3>
    <p>Computers talk to IP addresses like <code>93.184.216.34</code>. People type names like <code>www.example.com</code>.
    The <b>Domain Name System</b> (DNS) turns the name into the address.</p>
    <p>No single server knows every name. Instead, the lookup walks down a hierarchy, and every layer caches the answer:</p>
    <svg viewBox="0 0 640 120" role="img" aria-label="DNS lookup chain">
      <g font-family="var(--sans)" font-size="12" fill="currentColor">
        ${["Browser cache", "OS cache", "Resolver", "Root (.)", "TLD (.com)", "Authoritative"].map((t, i) => `
          <rect x="${8 + i * 105}" y="30" width="92" height="44" rx="8" fill="none" stroke="${i < 3 ? "var(--ok)" : "var(--accent)"}" stroke-width="2"/>
          <text x="${54 + i * 105}" y="57" text-anchor="middle">${t}</text>
          ${i < 5 ? `<path d="M${100 + i * 105} 52 h12" stroke="currentColor" stroke-width="1.5" marker-end="url(#dns-arr)"/>` : ""}`).join("")}
        <text x="160" y="100" text-anchor="middle" fill="var(--ok)">caches: answer in ~1–10 ms</text>
        <text x="476" y="100" text-anchor="middle" fill="var(--accent)">full lookup: ~100 ms</text>
      </g>
      <defs><marker id="dns-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker></defs>
    </svg>
    <ol>
      <li>The <b>browser</b> and <b>operating system</b> check their own caches.</li>
      <li>Then a <b>recursive resolver</b> (your ISP's, or a public one like 1.1.1.1) is asked. It does the walking for you.</li>
      <li>A cold resolver asks a <b>root server</b>, which says "ask the <code>.com</code> servers".</li>
      <li>The <b>TLD server</b> for <code>.com</code> says "ask example.com's own name servers".</li>
      <li>The <b>authoritative server</b> gives the real answer.</li>
    </ol>
    <p>Each answer comes with a <b>TTL</b> (time to live): how many seconds anyone may cache it.</p>
    <dl class="terms">
      <dt>A record</dt><dd>name → IPv4 address</dd>
      <dt>CNAME</dt><dd>name → another name (e.g. <code>www</code> → <code>mysite.cdn.net</code>)</dd>
      <dt>NS record</dt><dd>which servers are authoritative for a domain</dd>
      <dt>MX record</dt><dd>where to deliver mail</dd>
    </dl>
    <div class="callout"><b>The TTL trade-off.</b> A long TTL means fewer lookups and faster pages. But when you change the IP (for example to fail over to another data centre), users keep the old answer until it expires. Teams often lower the TTL a day <i>before</i> a planned migration.</div>
    <p>Managed DNS services can also route traffic: <b>weighted</b> round robin, <b>latency-based</b> (send users to the nearest region) and <b>geolocation</b> routing.</p>

    <h3>CDNs: copies of your content near users</h3>
    <p>Light in fibre needs about 100 ms for a round trip from Sydney to Virginia, and no amount of engineering removes that.
    A <b>content delivery network</b> (CDN) avoids the trip. It keeps copies of your static files (images, JS, CSS, video) on <b>edge servers</b> in hundreds of cities.</p>
    <div class="analogy">A CDN is like a chain of local warehouses. Instead of shipping every parcel from the one factory, popular items are stocked in each city, so delivery takes hours instead of weeks.</div>
    <p>Users reach the nearest edge, usually through DNS: your <code>www</code> is a CNAME to the CDN, which answers with the closest edge's IP.</p>
    <table>
      <tr><th></th><th>Pull CDN</th><th>Push CDN</th></tr>
      <tr><td>How content arrives</td><td>Edge fetches from your origin on the first request (a miss), then caches it for the TTL</td><td>You upload content to the CDN ahead of time</td></tr>
      <tr><td>Good for</td><td>Lots of content, heavy traffic, little effort</td><td>Small sites, content that rarely changes</td></tr>
      <tr><td>Downside</td><td>First user in each region is slow; short TTLs cause extra origin trips; long TTLs serve stale content</td><td>You must re-upload on every change and pay to store everything everywhere</td></tr>
    </table>
    <div class="pitfall">Caching personalised or private responses at the edge. Make sure responses with user data are marked <code>Cache-Control: private</code> or <code>no-store</code>, or one user can be served another's page.</div>
    <p>Bonus: the origin now serves a fraction of the traffic, so it needs fewer servers, and the CDN absorbs traffic spikes and many DDoS attacks.</p>`,
  labs: [
    {
      title: "Follow a DNS lookup",
      intro: "Resolve a domain and watch which layer answers. Each cache keeps the answer for the record's TTL.",
      goal: "Do a cold lookup (answered by the authoritative server), then resolve again and get an answer at least 10× faster from a cache.",
      mount: mountDns,
    },
    {
      title: "Put a CDN in front of a global audience",
      intro: "Users in six regions request 20 assets (a few are very popular). The origin is in North America. Each simulated second has 20 requests, and time runs 15× faster than real time.",
      goal: "Run traffic with the CDN off for a baseline, then turn it on and cut average latency by more than 50% <i>and</i> origin requests by more than 80% (after 500+ requests).",
      mount: mountCdn,
    },
  ],
  quiz: [
    {
      q: "A user in Tokyo visits your site for the first time today. Their resolver has never looked up your domain. Who gives the <i>final</i> answer?",
      options: ["The root server", "The .com TLD server", "Your domain's authoritative name server", "The user's browser cache"],
      answer: 2,
      why: "Root and TLD servers only point to the next server down. The authoritative server holds the actual record.",
    },
    {
      q: "You plan to move your site to a new IP next week. What should you do with the DNS TTL first?",
      options: ["Raise it to a week so caches stay warm", "Lower it well before the move so old answers expire quickly", "Nothing; DNS changes are instant", "Delete the record during the move"],
      answer: 1,
      why: "Caches keep the old IP until the TTL expires. Lowering it ahead of time means the switch reaches users within minutes, not days.",
    },
    {
      q: "Which content should <b>not</b> be cached at a CDN edge with a shared cache key?",
      options: ["Your logo image", "A versioned JS bundle like app.3f9a.js", "A logged-in user's account page", "A public product photo"],
      answer: 2,
      why: "Personalised pages must stay private. If cached publicly, the next user in that region could see someone else's data.",
    },
    {
      q: "In a <b>pull</b> CDN, what happens on the first request for an asset in a region?",
      options: ["The edge returns 404", "The edge fetches it from the origin, serves it, and caches it for the TTL", "The origin pushes it to every edge worldwide", "DNS sends the user straight to the origin forever"],
      answer: 1,
      why: "That first miss pays the full trip to the origin. Every later request in that region is served from the edge until the TTL expires.",
    },
    {
      q: "In the lab, why does a very short edge TTL (5 s) hurt?",
      options: ["Edges run out of disk", "Cached copies expire before they're reused, so most requests still go back to the origin", "Short TTLs break HTTPS", "Users see stale content more often"],
      answer: 1,
      why: "A cache only helps if an entry gets reused before it expires. Less popular assets expire between requests and turn into origin trips. Short TTLs actually mean <i>less</i> staleness.",
    },
    {
      q: "What is the main reason a CDN lowers latency for faraway users?",
      options: ["It compresses packets more", "It reduces the physical distance (round-trip time) to the server", "It uses faster programming languages", "It skips TCP"],
      answer: 1,
      why: "Latency is mostly distance. Serving from a nearby edge turns a 200 ms intercontinental round trip into about 20 ms.",
    },
  ],
};
