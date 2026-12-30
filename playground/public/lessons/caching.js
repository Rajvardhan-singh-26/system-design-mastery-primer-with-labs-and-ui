import { $, esc, busy, stat, chip, slider, wireSliders, fmt } from "../lib.js";

// ── Lab 1: LRU / LFU visualiser ─────────────────────────────────────────
const KEYS = "ABCDEFGHIJKLMNOPQRST".split("");
const ZIPF_S = 1.2;
const ZW = KEYS.map((_, k) => 1 / Math.pow(k + 1, ZIPF_S));
const ZSUM = ZW.reduce((a, b) => a + b, 0);
function zipfKey() {
  let r = Math.random() * ZSUM;
  for (let k = 0; k < KEYS.length; k++) { r -= ZW[k]; if (r <= 0) return KEYS[k]; }
  return KEYS[KEYS.length - 1];
}
const WINDOW = 200;

function mountLru(el, ctx) {
  el.innerHTML = `
    <style>
      .lab-lru .slots { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0 6px; min-height: 58px; }
      .lab-lru .sl { width: 52px; height: 52px; border-radius: 8px; border: 2px solid var(--line); background: var(--panel); display: grid; place-items: center; font: 600 18px var(--mono); position: relative; transition: border-color .2s, background .2s, transform .2s; }
      .lab-lru .sl.empty { border-style: dashed; color: var(--muted); font-weight: 400; }
      .lab-lru .sl.hit { border-color: var(--ok); background: var(--ok-soft); transform: scale(1.08); }
      .lab-lru .sl.new { border-color: var(--accent); background: var(--accent-soft); }
      .lab-lru .sl small { position: absolute; bottom: 2px; right: 4px; font: 10px var(--mono); color: var(--muted); }
      .lab-lru .ends { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); max-width: 100%; }
      .lab-lru .evicted { font-size: 13px; min-height: 22px; margin-top: 6px; }
      .lab-lru .evicted .gone { display: inline-block; animation: lru-out 1s forwards; font: 600 14px var(--mono); color: var(--bad); }
      @keyframes lru-out { to { opacity: 0; transform: translateY(10px); } }
      .lab-lru .keys { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 6px; }
      .lab-lru .keys button { font-family: var(--mono); min-width: 34px; }
      .lab-lru .hist { display: flex; gap: 2px; margin-top: 10px; height: 14px; }
      .lab-lru .hist i { flex: 1; border-radius: 2px; background: var(--bad); opacity: .8; }
      .lab-lru .hist i.h { background: var(--ok); }
    </style>
    <div class="lab-lru">
      <div class="row">
        <div><label for="lru-policy">Eviction policy</label><select id="lru-policy"><option value="lru">LRU (least recently used)</option><option value="lfu">LFU (least frequently used)</option></select></div>
        <div><label for="lru-traffic">Traffic</label><select id="lru-traffic"><option value="zipf">Skewed (a few keys are hot)</option><option value="uniform">Uniform (every key equally likely)</option></select></div>
      </div>
      <div class="row">
        <div>${slider("lru-size", "Cache slots", { min: 2, max: 16, value: 4 })}</div>
        <div>${slider("lru-speed", "Auto traffic speed", { min: 1, max: 40, value: 12, unit: " req/s" })}</div>
      </div>
      <div class="ends"><span>← most recent</span><span>evicted next →</span></div>
      <div class="slots" id="lru-slots"></div>
      <div class="evicted" id="lru-evicted"></div>
      <div class="actions">
        <button class="btn" id="lru-auto">Start auto traffic</button>
        <button class="btn ghost" id="lru-clear">Empty cache</button>
      </div>
      <p class="hint" style="margin:10px 0 0">Or request a key by hand (A is the hottest, T the coldest):</p>
      <div class="keys">${KEYS.map((k) => `<button class="btn ghost small" data-key="${k}">${k}</button>`).join("")}</div>
      <div class="hist" id="lru-hist" title="last 60 requests: green = hit, red = miss"></div>
      <div class="stats" id="lru-stats"></div>
      <p class="hint" id="lru-verdict" style="margin-top:10px"></p>
    </div>`;
  wireSliders(el);

  let cache = [];          // keys, index 0 = most recent
  let freq = {};           // for LFU
  let recent = [];         // last WINDOW results (true = hit)
  let total = 0, hits = 0;
  let timer = null;
  let lastKey = null, lastHit = false;

  const size = () => Number($("#lru-size", el).value);
  const policy = () => $("#lru-policy", el).value;

  function access(key) {
    total++;
    freq[key] = (freq[key] ?? 0) + 1;
    const i = cache.indexOf(key);
    let evicted = null;
    const hit = i !== -1;
    if (hit) {
      hits++;
      cache.splice(i, 1);
      cache.unshift(key);
    } else {
      if (cache.length >= size()) {
        let victim;
        if (policy() === "lru") victim = cache.length - 1;
        else {
          // LFU: lowest count; ties broken by least recent (furthest right).
          victim = cache.length - 1;
          for (let j = cache.length - 1; j >= 0; j--) if (freq[cache[j]] < freq[cache[victim]]) victim = j;
        }
        evicted = cache.splice(victim, 1)[0];
      }
      cache.unshift(key);
    }
    recent.push(hit);
    if (recent.length > WINDOW) recent.shift();
    lastKey = key; lastHit = hit;
    render(evicted);
  }

  function render(evicted) {
    const n = size();
    $("#lru-slots", el).innerHTML = Array.from({ length: n }, (_, j) => {
      const k = cache[j];
      if (!k) return `<div class="sl empty">–</div>`;
      const cls = k === lastKey ? (lastHit ? "hit" : "new") : "";
      return `<div class="sl ${cls}">${k}${policy() === "lfu" ? `<small>${freq[k]}</small>` : ""}</div>`;
    }).join("");
    if (evicted) $("#lru-evicted", el).innerHTML = `Evicted: <span class="gone">${evicted}</span>`;
    else if (lastKey) $("#lru-evicted", el).innerHTML = lastHit ? `${chip(`${lastKey}: hit`, "ok")}` : `${chip(`${lastKey}: miss, loaded from the database`, "warn")}`;
    $("#lru-hist", el).innerHTML = recent.slice(-60).map((h) => `<i class="${h ? "h" : ""}"></i>`).join("");
    const ratio = recent.length ? recent.filter(Boolean).length / recent.length : 0;
    $("#lru-stats", el).innerHTML = stat(fmt(total), "requests") + stat(fmt(hits), "hits")
      + stat(`${fmt(ratio * 100)}%`, `hit ratio (last ${recent.length})`) + stat(`${n} / ${KEYS.length}`, "slots / distinct keys");
    const traffic = $("#lru-traffic", el).value;
    const v = $("#lru-verdict", el);
    if (recent.length < WINDOW) v.textContent = `Hit ratio is measured over the last ${WINDOW} requests (${recent.length} so far).`;
    else if (traffic === "zipf" && ratio >= 0.8) { v.innerHTML = `${chip("goal reached", "ok")} ${fmt(ratio * 100)}% of requests never touched the database.`; ctx.done(); }
    else if (traffic === "uniform") v.innerHTML = `With uniform traffic the hit ratio is roughly slots ÷ keys = ${fmt((n / KEYS.length) * 100)}%. Caches shine when access is <b>skewed</b>.`;
    else v.innerHTML = `${chip("not yet", "warn")} ${fmt(ratio * 100)}%. How many slots does it take to hold the hot set?`;
  }

  function resetWindow() { recent = []; render(); }

  $("#lru-auto", el).addEventListener("click", (e) => {
    if (timer) { clearInterval(timer); timer = null; e.target.textContent = "Start auto traffic"; return; }
    const tick = () => access($("#lru-traffic", el).value === "zipf" ? zipfKey() : KEYS[Math.floor(Math.random() * KEYS.length)]);
    const restart = () => { clearInterval(timer); timer = setInterval(tick, 1000 / Number($("#lru-speed", el).value)); };
    restart();
    $("#lru-speed", el).onchange = () => timer && restart();
    e.target.textContent = "Pause auto traffic";
  });
  $("#lru-clear", el).addEventListener("click", () => { cache = []; freq = {}; lastKey = null; resetWindow(); $("#lru-evicted", el).innerHTML = ""; });
  el.addEventListener("click", (e) => { const b = e.target.closest("[data-key]"); if (b) access(b.dataset.key); });
  $("#lru-size", el).addEventListener("input", () => { cache = cache.slice(0, size()); resetWindow(); });
  $("#lru-policy", el).addEventListener("change", resetWindow);
  $("#lru-traffic", el).addEventListener("change", resetWindow);
  render();
  return () => clearInterval(timer);
}

// ── Lab 2: cache stampede against the real url-shortener module ─────────
function mountStampede(el, ctx) {
  el.innerHTML = `
    <div class="row">
      <div><label for="st-n">Concurrent requests</label><input id="st-n" type="number" min="1" max="10000" value="1000"></div>
      <div><label for="st-code">Target short code</label><select id="st-code"><option value="">(a brand-new link)</option></select></div>
    </div>
    <div class="actions">
      <button class="btn" id="st-cold">Cold stampede (new, uncached link)</button>
      <button class="btn ghost" id="st-warm">Stampede the selected code</button>
    </div>
    <div class="err" id="st-err"></div>
    <div class="stats" id="st-stats"></div>
    <p class="hint" id="st-note" style="margin-top:10px"></p>`;

  async function loadLinks() {
    const { links } = await ctx.api("/api/links");
    const sel = $("#st-code", el), cur = sel.value;
    sel.innerHTML = `<option value="">(a brand-new link)</option>` + links.map((l) => `<option ${l.shortCode === cur ? "selected" : ""}>${esc(l.shortCode)}</option>`).join("");
  }

  async function run(btn, fresh) {
    $("#st-err", el).textContent = "";
    await busy(btn, async () => {
      try {
        const code = $("#st-code", el).value;
        const r = await ctx.api("/api/stampede", { n: Number($("#st-n", el).value), code, fresh: fresh || !code, url: "https://example.com/viral-post" });
        $("#st-stats", el).innerHTML = stat(fmt(r.requests), "concurrent requests") + stat(fmt(r.resolved), "redirects resolved")
          + stat(r.dbReads, r.dbReads === 0 ? "database reads (already cached)" : "database reads") + stat(`${r.ms} ms`, "wall clock");
        $("#st-note", el).innerHTML = r.dbReads === 0
          ? `Code <code>${esc(r.code)}</code> was already in the cache, so every request was a hit. Try a <b>cold</b> stampede to see the interesting case.`
          : `Code <code>${esc(r.code)}</code> wasn't cached. All ${fmt(r.requests)} requests missed at the same moment, yet only <b>${r.dbReads}</b> went to the database: the first miss started the load and the other ${fmt(r.requests - 1)} waited on that same promise. Without single-flight it would have been ${fmt(r.requests)} database reads.`;
        if (r.dbReads === 1 && r.requests >= 100) ctx.done();
        await loadLinks();
      } catch (err) { $("#st-err", el).textContent = err.message; }
    });
  }
  $("#st-cold", el).addEventListener("click", (e) => run(e.target, true));
  $("#st-warm", el).addEventListener("click", (e) => run(e.target, false));
  loadLinks().catch((err) => { $("#st-err", el).textContent = `Server not reachable: ${err.message}`; });
}

export default {
  id: "caching",
  section: "Building blocks",
  title: "Caching",
  emoji: "⚡",
  minutes: 16,
  summary: "Keep hot data in fast memory: where caches live, how they're updated and evicted, and how to stop a stampede.",
  primer: "cache",
  read: `<div class="callout">🐳 Want the real thing? The <a href="#/lesson/live-infra">Live lab</a> runs cache-aside with a real Redis in front of a real Postgres.</div>
    <h3>The idea</h3>
    <p>Reading from memory takes about 100 nanoseconds. A database query that hits disk or the network takes milliseconds, which is <b>10,000× slower</b>.
    A <b>cache</b> keeps a copy of frequently read data somewhere fast, so most reads never reach the slow system.</p>
    <p>It works because real traffic is <b>skewed</b>: a small set of items (today's top post, the home page, a celebrity's profile) gets most of the reads.
    Cache that hot set and you absorb most of the load.</p>
    <div class="analogy">A cache is the stack of papers on your desk. Filing everything in the cabinet down the hall is tidy, but you keep the five documents you use every hour within arm's reach.</div>

    <h3>Where caches live</h3>
    <dl class="terms">
      <dt>Client</dt><dd>Browser cache, mobile app storage. Zero network cost.</dd>
      <dt>CDN</dt><dd>Static files and public pages at the edge (see the DNS & CDNs lesson).</dd>
      <dt>Web server / reverse proxy</dt><dd>Cache whole responses, e.g. nginx or Varnish.</dd>
      <dt>Database</dt><dd>The database's own buffer pool and query cache.</dd>
      <dt>Application cache</dt><dd>Redis or Memcached between your app and the database: the one you'll design most often.</dd>
    </dl>
    <p>What to store: either the result of a <b>query</b> (hard to invalidate when any underlying row changes) or an assembled <b>object</b> like "user 42's profile" (easy to delete when the user changes). Prefer objects.</p>

    <h3>How the cache gets updated</h3>
    <svg viewBox="0 0 600 150" role="img" aria-label="Cache-aside flow">
      <g font-family="var(--sans)" font-size="12" fill="currentColor">
        <rect x="20" y="55" width="100" height="40" rx="8" fill="none" stroke="currentColor" stroke-width="1.5"/><text x="70" y="80" text-anchor="middle">App</text>
        <rect x="250" y="10" width="110" height="40" rx="8" fill="none" stroke="var(--ok)" stroke-width="2"/><text x="305" y="35" text-anchor="middle">Cache (Redis)</text>
        <rect x="250" y="100" width="110" height="40" rx="8" fill="none" stroke="var(--accent)" stroke-width="2"/><text x="305" y="125" text-anchor="middle">Database</text>
        <path d="M120 65 L248 32" stroke="currentColor" stroke-width="1.5"/><text x="160" y="38">1. get</text>
        <path d="M120 85 L248 118" stroke="currentColor" stroke-width="1.5"/><text x="140" y="128">2. on miss: read</text>
        <path d="M360 120 C 430 120, 430 30, 362 30" fill="none" stroke="currentColor" stroke-dasharray="4 3" stroke-width="1.5"/><text x="430" y="80">3. app writes it into the cache</text>
      </g>
    </svg>
    <dl class="terms">
      <dt>Cache-aside (lazy loading)</dt><dd>The app checks the cache; on a miss it reads the database and fills the cache. Only data that is actually read gets cached. Downside: every miss costs three trips, and data can go stale until the TTL expires. This is the most common pattern.</dd>
      <dt>Write-through</dt><dd>Every write goes to the cache and the database together. Reads are always fresh, but writes are slower and you cache data nobody reads.</dd>
      <dt>Write-behind (write-back)</dt><dd>Write to the cache, then flush to the database asynchronously. Very fast writes, but data is lost if the cache dies before flushing.</dd>
      <dt>Refresh-ahead</dt><dd>Reload popular entries <i>before</i> they expire, so users rarely see a miss. Wasted work if you guess wrong.</dd>
    </dl>

    <h3>Eviction and expiry</h3>
    <p>Memory is limited, so when the cache is full something must go:</p>
    <ul>
      <li><b>LRU</b> (least recently used): evict whatever hasn't been touched for longest. A good default.</li>
      <li><b>LFU</b> (least frequently used): evict the least popular. Better for stable hot sets, slow to forget yesterday's hits.</li>
    </ul>
    <p>A <b>TTL</b> also expires each entry after a fixed time, which caps how stale it can get.</p>
    <div class="callout"><b>"There are only two hard things in computer science: cache invalidation and naming things."</b> When data changes, either delete the cached copy at the same time (explicit invalidation) or accept staleness up to the TTL. Pick per use case: a like counter can be 30 s stale, a bank balance can't.</div>

    <h3>The cache stampede</h3>
    <p>A hot key expires. In the next millisecond, 1,000 requests miss together and all 1,000 query the database, which may fall over.
    The fix is <b>single-flight</b> (request coalescing): the first miss starts the load and every other request for that key waits on the same in-flight result.
    1,000 misses become one database read. The URL-shortener module in this repo does exactly this, and lab 2 runs it.</p>
    <div class="pitfall">Treating the cache as the source of truth. A cache can be emptied by a restart, an eviction or a deploy at any moment. The system must stay correct (if slower) when every read misses.</div>`,
  labs: [
    {
      title: "Watch an LRU cache work",
      intro: "20 keys, a few slots. With skewed traffic, key A is requested far more often than key T. Each request either hits the cache (green) or misses and loads from the database (red).",
      goal: "With <b>skewed</b> traffic, reach a hit ratio of at least 80% over the last 200 requests. Then try uniform traffic and see why skew matters.",
      mount: mountLru,
    },
    {
      title: "Stampede a cold key (real code)",
      intro: "This calls the <code>UrlShortener</code> from <code>url-shortener/src</code>. Its reads go through <code>CacheAside</code>, which uses single-flight. The server fires N resolves for one short code at the same instant.",
      goal: "Run a <b>cold</b> stampede of at least 100 requests and confirm they cause exactly <b>1</b> database read.",
      mount: mountStampede,
    },
  ],
  quiz: [
    {
      q: "Why does caching work so well for most real systems?",
      options: ["Memory is cheaper than disk", "Access is skewed: a small hot set gets most reads", "Databases can't handle reads", "Caches never go stale"],
      answer: 1,
      why: "Caching only a small slice of the data can absorb most traffic because a few keys get most requests. With uniform access, the hit ratio is just cache size ÷ data size.",
    },
    {
      q: "In <b>cache-aside</b>, what happens on a miss?",
      options: ["The cache loads the data itself from the database", "The app reads the database, then writes the result into the cache", "The request fails", "The write is queued for later"],
      answer: 1,
      why: "The application owns the logic: check cache → on miss read DB → populate cache. Write-through and read-through caches put that logic in the cache layer instead.",
    },
    {
      q: "Which write strategy risks losing data if the cache node crashes?",
      options: ["Cache-aside", "Write-through", "Write-behind", "Refresh-ahead"],
      answer: 2,
      why: "Write-behind acknowledges the write once it's in the cache and flushes to the database later. Anything not yet flushed is lost in a crash.",
    },
    {
      q: "A hot key expires and 5,000 requests miss at once. Which technique keeps the database at one read?",
      options: ["A longer TTL", "Single-flight / request coalescing", "LFU eviction", "Write-through"],
      answer: 1,
      why: "Single-flight lets one loader run per key while everyone else waits on its result. A longer TTL only delays the stampede.",
    },
    {
      q: "You cache user profiles. A user changes their name. What's the cleanest fix so others see it quickly?",
      options: ["Wait for the TTL", "Delete (invalidate) that user's cache entry when the write commits", "Flush the entire cache", "Switch to LFU"],
      answer: 1,
      why: "Caching whole objects makes invalidation targeted: delete <code>user:42</code> when user 42 changes. Flushing everything causes a stampede.",
    },
    {
      q: "Your cache cluster restarts and comes back empty. In a well-designed system, what happens?",
      options: ["Users see errors until it warms up", "Reads are slower for a while but still correct", "Data is lost permanently", "Writes are rejected"],
      answer: 1,
      why: "The database is the source of truth. An empty cache means misses, and more database load, but never wrong answers. Plan database capacity (and stampede protection) for this cold start.",
    },
  ],
};
