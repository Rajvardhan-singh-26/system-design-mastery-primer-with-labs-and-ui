import { $, esc, busy, stat, chip, fmt } from "../lib.js";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
function encode(n) {
  if (n < 0n) throw new RangeError("cannot encode a negative number");
  if (n === 0n) return "0";
  let out = "";
  while (n > 0n) { out = ALPHABET[Number(n % 62n)] + out; n /= 62n; }
  return out;
}
function decode(s) {
  let n = 0n;
  for (const ch of s) {
    const i = ALPHABET.indexOf(ch);
    if (i === -1) throw new RangeError(`'${ch}' is not a base62 character`);
    n = n * 62n + BigInt(i);
  }
  return n;
}
const big = (n) => n.toLocaleString("en-US");

export default {
  id: "url-shortener",
  section: "Put it together",
  title: "Case study: URL shortener",
  emoji: "🔗",
  minutes: 18,
  summary: "Design a Bit.ly-style service end to end with the four-step interview method, then use a working one.",
  primer: "design-pastebincom-or-bitly",

  read: `
    <p>This lesson ties the course together. We'll design a URL shortener using the four steps from the primer's
    <a href="/primer/#/?id=how-to-approach-a-system-design-interview-question" target="_blank" rel="noopener">interview approach</a>.
    The primer's full worked answer is in <a href="/primer/#/solutions/system_design/pastebin/README" target="_blank" rel="noopener">Design Pastebin.com (or Bit.ly)</a>.</p>

    <h3>Step 1 · Use cases and constraints</h3>
    <p>Always start by asking questions. Agree what's in scope:</p>
    <ul>
      <li>A user submits a long URL and gets a short one, like <code>sho.rt/3xK9a</code>.</li>
      <li>Visiting the short URL redirects to the original.</li>
      <li>Optional: custom aliases, expiry times, click analytics.</li>
      <li>Out of scope for now: user accounts, editing links.</li>
    </ul>
    <p>Then put numbers on it (back-of-the-envelope):</p>
    <table>
      <tr><th>Assumption</th><th>Result</th></tr>
      <tr><td>10 million new links per month</td><td>≈ <b>4 writes/s</b> on average (10M ÷ 2.6M seconds)</td></tr>
      <tr><td>100 reads for every write</td><td>≈ <b>400 redirects/s</b>, maybe 10× that at peak</td></tr>
      <tr><td>~500 bytes per link</td><td>≈ 5 GB/month, about <b>180 GB over 3 years</b></td></tr>
      <tr><td>360 million links in 3 years</td><td>needs codes that can address billions → 7 base62 characters (3.5 trillion)</td></tr>
    </table>
    <div class="callout"><b>Read-heavy:</b> redirects outnumber writes 100 to 1. That one fact drives the design: optimise the read path, and cache it.</div>

    <h3>Step 2 · High-level design</h3>
    <svg viewBox="0 0 560 170" role="img" aria-label="Client to load balancer to stateless web servers, which use a cache and a database">
      <defs><marker id="us-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10z" fill="currentColor"/></marker></defs>
      <g fill="none" stroke="currentColor" stroke-width="1.4">
        <rect x="10" y="65" width="70" height="36" rx="6"/>
        <rect x="110" y="65" width="90" height="36" rx="6"/>
        <rect x="230" y="25" width="100" height="32" rx="6"/><rect x="230" y="67" width="100" height="32" rx="6"/><rect x="230" y="109" width="100" height="32" rx="6"/>
        <rect x="370" y="30" width="80" height="36" rx="6" stroke="var(--accent)"/>
        <rect x="370" y="104" width="80" height="36" rx="6"/>
        <rect x="475" y="104" width="75" height="36" rx="6" stroke-dasharray="4 3"/>
        <path d="M80 83 H106" marker-end="url(#us-arrow)"/>
        <path d="M200 83 L226 41 M200 83 H226 M200 83 L226 125" marker-end="url(#us-arrow)"/>
        <path d="M330 70 L366 50" marker-end="url(#us-arrow)"/>
        <path d="M330 92 L366 118" marker-end="url(#us-arrow)"/>
        <path d="M410 66 V100" stroke-dasharray="3 3"/>
        <path d="M450 122 H471" marker-end="url(#us-arrow)" stroke-dasharray="3 3"/>
      </g>
      <g fill="currentColor" font-family="IBM Plex Sans, sans-serif" font-size="12" text-anchor="middle">
        <text x="45" y="87">Client</text><text x="155" y="87">Load bal.</text>
        <text x="280" y="45">Web server</text><text x="280" y="87">Web server</text><text x="280" y="129">Web server</text>
        <text x="410" y="52">Cache</text><text x="410" y="126">Database</text><text x="512" y="126">Analytics</text>
        <text x="410" y="160" font-size="11">on a miss, read the DB</text>
      </g>
    </svg>
    <p>Web servers are <b>stateless</b>: all state lives in the database and cache, so you can add servers behind the load balancer as traffic grows.</p>

    <h3>Step 3 · Core components</h3>
    <p><b>Generating short codes.</b> Two options:</p>
    <ul>
      <li><b>Hash the URL</b> (for example MD5) and take the first 7 characters. Simple, but two URLs can produce the same prefix (a <b>collision</b>), so every write needs a "does this exist?" check and a retry.</li>
      <li><b>Counter + base62</b>: take the next number from a counter (1, 2, 3…) and write it in base 62 (digits plus lower and upper case letters). Every number is different, so every code is unique <b>by construction</b>, with no collision check. This is what the repo's <code>url-shortener</code> does.</li>
    </ul>
    <div class="analogy">Base62 is like a car's odometer with 62 symbols per wheel instead of 10. Seven wheels can count to 62⁷ ≈ 3.5 trillion.</div>
    <p><b>Data model.</b> One table: <code>short_code (primary key) · original_url · created_at · expires_at</code>. It's a pure key-value lookup, so a key-value store or a single SQL table both work.</p>
    <p><b>Redirect.</b> Look up the code, then answer with an HTTP redirect:</p>
    <dl class="terms">
      <dt>301 Moved Permanently</dt><dd>Browsers cache it and go straight to the target next time. Less load, but you can't count repeat clicks or change the target.</dd>
      <dt>302 Found (temporary)</dt><dd>Every click comes back to you. More load, but you get analytics and control. This demo uses 302.</dd>
    </dl>

    <h3>Step 4 · Scale the design</h3>
    <ul>
      <li><b>Cache the read path.</b> Popular links get most clicks. Cache-aside with single-flight means a viral link causes one database read, not thousands (see the Caching lesson).</li>
      <li><b>Scale ID generation.</b> One shared counter becomes a bottleneck. Instead, each server claims a <b>block</b> of IDs (say 1,000,000–1,999,999) from a coordinator and hands them out locally. Blocks never overlap, so IDs stay unique with no per-request coordination.</li>
      <li><b>Analytics asynchronously.</b> Don't write a click record before redirecting. Publish a click event to a queue and let workers aggregate it later.</li>
      <li><b>Expire and clean up.</b> Check <code>expires_at</code> on read, and delete expired rows with a background job.</li>
      <li><b>Replicate</b> the database for reads, and shard by short code if it outgrows one machine.</li>
    </ul>
    <div class="pitfall">Sequential codes are guessable: anyone can walk <code>/1</code>, <code>/2</code>, <code>/3</code>… If links might be private, shuffle the ID with a reversible permutation before encoding, or use random IDs with a collision check.</div>`,

  labs: [
    {
      title: "A working URL shortener",
      intro: "This uses <code>UrlShortener</code> from <code>url-shortener/src</code>. Short links redirect for real at <code>/s/&lt;code&gt;</code> with HTTP 302.",
      goal: "Create one link with a <b>custom alias</b>, create one with an <b>expiry</b> (TTL), and <b>follow</b> a short link from the table.",
      mount(el, ctx) {
        el.innerHTML = `
          <div class="lab-us">
            <form>
              <label>Destination</label><input name="url" value="https://github.com/donnemartin/system-design-primer" required>
              <div class="row">
                <div><label>Custom alias (optional)</label><input name="alias" placeholder="my-link"></div>
                <div><label>Expires after (seconds, 0 = never)</label><input name="ttl" type="number" min="0" value="0"></div>
              </div>
              <div class="actions"><button class="btn" type="submit">Shorten</button><button class="btn ghost" type="button" data-act="reset">Reset store</button>
                <span class="checks"></span></div>
              <div class="err"></div>
            </form>
            <div class="stats us-stats"></div>
            <table style="margin-top:12px"><thead><tr><th>Short link</th><th>Destination</th><th>Expires</th></tr></thead><tbody class="links"></tbody></table>
          </div>`;
        const form = $("form", el);
        const goals = { alias: false, ttl: false, followed: false };
        const renderChecks = () => {
          $(".checks", el).innerHTML = chip(`${goals.alias ? "✓" : "○"} alias`, goals.alias ? "ok" : "")
            + chip(`${goals.ttl ? "✓" : "○"} expiry`, goals.ttl ? "ok" : "")
            + chip(`${goals.followed ? "✓" : "○"} followed`, goals.followed ? "ok" : "");
          if (goals.alias && goals.ttl && goals.followed) ctx.done();
        };
        function render({ links, databaseReads }) {
          const now = Date.now();
          $(".links", el).innerHTML = links.length ? links.map((l) => `<tr>
              <td><a class="mono" href="/s/${encodeURIComponent(l.shortCode)}" target="_blank" rel="noopener" data-follow>/s/${esc(l.shortCode)}</a></td>
              <td>${esc(l.originalUrl)}</td>
              <td>${l.expiresAt ? (l.expiresAt < now ? chip("expired", "bad") : new Date(l.expiresAt).toLocaleTimeString()) : chip("never")}</td></tr>`).join("")
            : `<tr><td colspan="3" class="empty">No links yet.</td></tr>`;
          $(".us-stats", el).innerHTML = stat(links.length, "links stored") + stat(databaseReads ?? 0, "database reads so far")
            + stat(links.filter((l) => l.expiresAt && l.expiresAt < now).length, "expired");
        }
        const load = () => ctx.api("/api/links").then(render).catch(() => {});

        form.addEventListener("submit", (e) => {
          e.preventDefault(); $(".err", el).textContent = "";
          busy(e.submitter, async () => {
            try {
              const alias = form.alias.value.trim(), ttl = +form.ttl.value;
              await ctx.api("/api/shorten", { url: form.url.value, alias, ttlSeconds: ttl });
              if (alias) goals.alias = true;
              if (ttl > 0) goals.ttl = true;
              form.alias.value = "";
              renderChecks();
              await load();
            } catch (x) { $(".err", el).textContent = x.message; }
          });
        });
        form.addEventListener("click", (e) => {
          if (e.target.dataset?.act === "reset") ctx.api("/api/links/reset", {}).then(render);
        });
        el.addEventListener("click", (e) => {
          if (e.target.closest("[data-follow]")) { goals.followed = true; renderChecks(); setTimeout(load, 500); }
        });
        // Refresh so expiry shows up without clicking.
        const timer = setInterval(() => { if (el.isConnected) load(); }, 3000);
        renderChecks();
        load();
        return () => clearInterval(timer);
      },
    },
    {
      title: "Base62 encoder",
      intro: "Type the counter value a new link would get and see its short code. Codes stay short for a very long time: each extra character multiplies the address space by 62.",
      goal: "Encode a number of at least 62⁶ (56,800,235,584) so the code needs <b>7 characters</b>.",
      mount(el, ctx) {
        const p6 = 62n ** 6n, p7 = 62n ** 7n, p8 = 62n ** 8n;
        el.innerHTML = `
          <div class="lab-b62">
            <div class="row">
              <div><label>Counter value</label><input name="num" class="mono" value="125"></div>
              <div><label>…or decode a code</label><input name="code" class="mono" placeholder="3xK9a"></div>
            </div>
            <div class="actions">
              <button class="btn ghost small" data-n="1">1</button><button class="btn ghost small" data-n="61">61</button>
              <button class="btn ghost small" data-n="62">62</button><button class="btn ghost small" data-n="1000000">1 million</button>
              <button class="btn ghost small" data-n="${p6}">62⁶</button><button class="btn ghost small" data-n="${p7 - 1n}">62⁷ − 1</button>
            </div>
            <div class="err"></div>
            <div class="stats b62-out"></div>
            <table style="margin-top:14px"><thead><tr><th>Code length</th><th>Distinct codes</th><th>At 4 new links/s, lasts</th></tr></thead><tbody>
              ${[[6n, p6], [7n, p7], [8n, p8]].map(([len, n]) => `<tr><td class="mono">${len} chars</td><td class="mono">${big(n)}</td><td>${fmt(Number(n) / 4 / 31_536_000)} years</td></tr>`).join("")}
            </tbody></table>
          </div>`;
        const num = $("[name=num]", el), code = $("[name=code]", el), out = $(".b62-out", el), err = $(".err", el);
        function show(n) {
          const c = encode(n);
          out.innerHTML = stat(c, "short code") + stat(`${c.length} chars`, "length") + stat(big(decode(c)), "decoded back");
          if (c.length >= 7) ctx.done();
        }
        function fromNum() {
          err.textContent = "";
          const raw = num.value.replace(/[,_\s]/g, "");
          if (!/^\d+$/.test(raw)) { err.textContent = "Enter a whole number (0 or more)."; return; }
          const n = BigInt(raw);
          code.value = encode(n);
          show(n);
        }
        num.addEventListener("input", fromNum);
        code.addEventListener("input", () => {
          err.textContent = "";
          const c = code.value.trim();
          if (!c) return;
          try { const n = decode(c); num.value = n.toString(); show(n); } catch (x) { err.textContent = x.message; }
        });
        el.addEventListener("click", (e) => {
          const n = e.target.dataset?.n;
          if (n !== undefined) { num.value = n; fromNum(); }
        });
        fromNum();
      },
    },
  ],

  quiz: [
    {
      q: "Redirects outnumber new links 100 to 1. What does that tell you to optimise first?",
      options: ["The write path", "The read path, with caching", "The analytics pipeline", "The ID generator"],
      answer: 1,
      why: "The workload is read-heavy, so cache-aside on the redirect path removes most database load.",
    },
    {
      q: "Why does counter + base62 need no collision check?",
      options: ["Base62 is a cryptographic hash", "Each counter value is different, so each encoded code is different", "The database rejects duplicates", "Collisions are too rare to matter"],
      answer: 1,
      why: "Encoding is a one-to-one mapping. Distinct numbers always give distinct codes, so uniqueness is guaranteed by construction.",
    },
    {
      q: "Roughly how many codes do 7 base62 characters give?",
      options: ["About 62 thousand", "About 3.5 billion", "About 3.5 trillion", "About 10 million"],
      answer: 2,
      why: "62⁷ = 3,521,614,606,208, about 3.5 trillion: enough for centuries at millions of links per day.",
    },
    {
      q: "You need click analytics for every visit. Which redirect status should you use?",
      options: ["301 Moved Permanently", "302 Found", "200 OK", "404 Not Found"],
      answer: 1,
      why: "Browsers cache 301s and skip your server on later clicks. A 302 brings every click back to you.",
    },
    {
      q: "One global counter is becoming a bottleneck across 50 servers. What's a good fix?",
      options: ["Switch to MD5 and ignore collisions", "Each server claims a block of IDs and allocates from it locally", "Use the current timestamp as the ID", "Lock the counter for longer"],
      answer: 1,
      why: "Range allocation needs one coordination call per block, not per link, and IDs stay unique because blocks never overlap.",
    },
    {
      q: "Where should click analytics be recorded?",
      options: ["Synchronously in the database before redirecting", "As an event on a queue, aggregated by background workers", "In the user's browser only", "Nowhere; it's impossible"],
      answer: 1,
      why: "Keep the redirect fast. Publish the click and let workers handle aggregation asynchronously.",
    },
    {
      q: "What's a risk of short codes made from a plain incrementing counter?",
      options: ["They are too long", "They are guessable, so private links can be enumerated", "They can collide", "They can't be decoded"],
      answer: 1,
      why: "Sequential codes let anyone walk through every link. Permute the ID first or use random IDs if links may be private.",
    },
  ],
};
