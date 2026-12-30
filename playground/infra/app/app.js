// One app server behind the load balancer. Three copies run (app1..app3); each reports its own
// name so you can see which one answered. It talks to real Redis and real Postgres, and exposes
// small endpoints that the live labs drive (CPU load, CDN origin, queue workers, rate limiting…).
import http from "node:http";
import dns from "node:dns/promises";
import fs from "node:fs";
import pg from "pg";
import { createClient } from "redis";

const NAME = process.env.NAME ?? "app";
const APPS = ["app1", "app2", "app3"];
// Connection settings come from PGHOST/PGUSER/PGPASSWORD/PGDATABASE (set from infra/.env by Compose).
const pool = new pg.Pool({ max: 20 });
const redis = createClient({ url: "redis://redis:6379" });
redis.on("error", () => {}); // reconnects on its own; callers fall back or report errors
redis.connect().catch(() => {});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clampNum = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const encode62 = (n) => { let x = BigInt(n), s = ""; if (x === 0n) return "0"; while (x > 0n) { s = ALPHABET[Number(x % 62n)] + s; x /= 62n; } return s; };

// ── State ─────────────────────────────────────────
let delayMs = 0;      // chaos: extra latency on every request
let failMode = false; // chaos: every request returns 500
let inflight = 0, served = 0, dbReads = 0;
const loading = new Map(); // per-process single-flight
const localWindows = new Map(); // in-process (per-container) rate-limit windows
let schemaReady = false;

// ── Schema (created once, guarded by an advisory lock so 3 containers don't race) ─────────
async function ensureSchema() {
  const c = await pool.connect();
  try {
    await c.query("SELECT pg_advisory_lock(4242)");
    await c.query(`CREATE TABLE IF NOT EXISTS products (id int PRIMARY KEY, name text NOT NULL, price numeric(10,2) NOT NULL)`);
    if ((await c.query("SELECT count(*)::int AS n FROM products")).rows[0].n === 0) {
      await c.query(`INSERT INTO products SELECT g, 'Product #' || g, round((random() * 500 + 5)::numeric, 2) FROM generate_series(1, 1000) g`);
    }
    await c.query(`CREATE TABLE IF NOT EXISTS users_noidx (id int, email text, city text)`);
    await c.query(`CREATE TABLE IF NOT EXISTS users_idx (id int, email text, city text)`);
    if ((await c.query("SELECT count(*)::int AS n FROM users_noidx")).rows[0].n === 0) {
      await c.query(`INSERT INTO users_noidx SELECT g, 'user' || g || '@example.com',
        (ARRAY['Pune','Delhi','Mumbai','Bengaluru','Chennai'])[1 + g % 5] FROM generate_series(1, 200000) g`);
      await c.query(`INSERT INTO users_idx SELECT * FROM users_noidx`);
      await c.query(`CREATE INDEX IF NOT EXISTS users_idx_email ON users_idx (email)`);
      await c.query(`ANALYZE users_noidx; ANALYZE users_idx`);
    }
    await c.query(`CREATE TABLE IF NOT EXISTS counters (id int PRIMARY KEY, value bigint NOT NULL)`);
    await c.query(`INSERT INTO counters VALUES (1, 0) ON CONFLICT DO NOTHING`);
    await c.query(`CREATE TABLE IF NOT EXISTS urls (id bigserial PRIMARY KEY, code text UNIQUE, url text NOT NULL, created_at timestamptz DEFAULT now())`);
    schemaReady = true;
  } finally {
    await c.query("SELECT pg_advisory_unlock(4242)").catch(() => {});
    c.release();
  }
}
(async function boot() { for (;;) { try { await ensureSchema(); return; } catch { await sleep(1500); } } })();

// ── Cache-aside products ─────────────────────────────────────────
async function loadProduct(id) {
  dbReads++;
  const { rows } = await pool.query("SELECT id, name, price, pg_sleep(0.08)::text AS _ FROM products WHERE id = $1", [id]);
  const row = rows[0];
  return row ? { id: row.id, name: row.name, price: Number(row.price) } : null;
}
async function getProduct(id, { useCache, ttl, singleFlight }) {
  const key = `product:${id}`;
  if (useCache && redis.isReady) {
    const hit = await redis.get(key);
    if (hit) return { source: "cache", product: JSON.parse(hit) };
  }
  let promise = singleFlight ? loading.get(key) : undefined;
  if (!promise) {
    promise = loadProduct(id).finally(() => loading.delete(key));
    if (singleFlight) loading.set(key, promise);
  }
  const product = await promise;
  if (product && useCache && redis.isReady) await redis.set(key, JSON.stringify(product), { EX: ttl });
  return { source: "db", product };
}

// ── Queue workers (Redis list "jobs") ─────────────────────────────────────────
let workerTarget = 1, workerGen = 0, busyWorkers = 0, idempotent = true, defaultJobMs = 200;
const queueLocal = { processed: 0, duplicates: 0, sideEffects: 0 };
function setWorkers(n) {
  workerGen++;
  workerTarget = n;
  for (let i = 0; i < n; i++) runWorker(workerGen);
}
async function runWorker(gen) {
  const conn = redis.duplicate();
  conn.on("error", () => {});
  try { await conn.connect(); } catch { await sleep(2000); if (gen === workerGen) runWorker(gen); return; }
  while (gen === workerGen) {
    try {
      const r = await conn.brPop("jobs", 1);
      if (!r) continue;
      const job = JSON.parse(r.element);
      busyWorkers++;
      try {
        await sleep(job.ms ?? defaultJobMs);
        const first = await redis.set(`done:${job.id}`, NAME, { NX: true, EX: 3600 });
        if (first) { queueLocal.processed++; await redis.incr("jobs:processed"); }
        else { queueLocal.duplicates++; await redis.incr("jobs:duplicates"); }
        // The side effect (e.g. charging a card) runs unless idempotency protects it.
        if (first || !idempotent) { queueLocal.sideEffects++; await redis.incr("jobs:sideEffects"); }
      } finally { busyWorkers--; }
    } catch { await sleep(500); }
  }
  conn.quit().catch(() => {});
}
setTimeout(() => setWorkers(workerTarget), 1500);

// ── Bulkhead semaphores ─────────────────────────────────────────
class Semaphore {
  constructor(n) { this.n = n; this.active = 0; this.q = []; }
  async run(fn) {
    if (this.active >= this.n) await new Promise((r) => this.q.push(r));
    this.active++;
    try { return await fn(); } finally { this.active--; this.q.shift()?.(); }
  }
}
let bulkhead = { mode: "shared", pool: 4 };
let sems = makeSems();
function makeSems() {
  if (bulkhead.mode === "shared") { const s = new Semaphore(bulkhead.pool); return { exp: s, login: s }; }
  return { exp: new Semaphore(Math.max(1, Math.ceil(bulkhead.pool / 2))), login: new Semaphore(Math.max(1, Math.floor(bulkhead.pool / 2))) };
}

// ── Helpers ─────────────────────────────────────────
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", "x-server": NAME, ...headers });
  res.end(JSON.stringify({ server: NAME, ...body }));
};
const avgUs = async (n, fn) => { const t = performance.now(); for (let i = 0; i < n; i++) await fn(i); return ((performance.now() - t) * 1000) / n; };

async function bench() {
  const out = {};
  const map = new Map(Array.from({ length: 1000 }, (_, i) => [i, i]));
  let t = performance.now(); let s = 0; for (let i = 0; i < 1e6; i++) s += map.get(i % 1000); out.memoryLookupNs = ((performance.now() - t) * 1e6) / 1e6; void s;
  const obj = { id: 1, name: "Product", price: 9.99, tags: ["a", "b"] };
  t = performance.now(); for (let i = 0; i < 1e5; i++) JSON.parse(JSON.stringify(obj)); out.jsonRoundTripUs = ((performance.now() - t) * 1000) / 1e5;
  if (redis.isReady) { out.redisPingUs = await avgUs(50, () => redis.ping()); out.redisGetUs = await avgUs(50, () => redis.get("product:1")); }
  out.postgresSelect1Us = await avgUs(20, () => pool.query("SELECT 1"));
  out.postgresIndexedRowUs = await avgUs(20, (i) => pool.query("SELECT * FROM users_idx WHERE email = $1", [`user${i + 1}@example.com`]));
  const peer = APPS.find((a) => a !== NAME) ?? "app1";
  out.httpToPeerUs = await avgUs(20, () => fetch(`http://${peer}:8080/health`).then((r) => r.text()));
  const buf = Buffer.alloc(4096, 1);
  out.diskWriteFsyncUs = await avgUs(20, (i) => { const fd = fs.openSync(`/tmp/bench-${i}`, "w"); fs.writeSync(fd, buf); fs.fsyncSync(fd); fs.closeSync(fd); });
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Math.round(v * 100) / 100]));
}

// ── HTTP ─────────────────────────────────────────
http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const q = url.searchParams;
  const path = url.pathname;
  inflight++;
  const t0 = performance.now();
  try {
    if (path === "/") {
      served++;
      const color = { app1: "#1d4ed8", app2: "#a16207", app3: "#15803d" }[NAME] ?? "#c2410c";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-server": NAME });
      return res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Answered by ${NAME}</title>
<body style="font:16px/1.6 system-ui,sans-serif;max-width:560px;margin:60px auto;padding:0 16px;color:#1c1b19;background:#f4f2ee">
<p style="margin:0;color:#6b675f">This request went through the Nginx load balancer and was answered by</p>
<h1 style="font-size:56px;margin:4px 0 8px;color:${color}">${NAME}</h1>
<p>This server has answered <b>${served}</b> requests since it started. <b>Refresh</b> (F5) and watch the name change: that's load balancing.</p>
<p style="color:#6b675f">This is the raw load balancer. The learning app is at <a href="http://localhost:3000">localhost:3000</a>.
API routes: <code>/hello</code>, <code>/product/42</code>, <code>/stats</code>, <code>/health</code>.</p>
</body>`);
    }

    // Admin routes: never affected by chaos.
    if (path === "/health") return json(res, 200, { ok: true, schemaReady });
    if (path === "/stats") return json(res, 200, {
      served, inflight: inflight - 1, dbReads, delayMs, failMode, redis: redis.isReady, schemaReady,
      queue: { workers: workerTarget, busy: busyWorkers, idempotent, ...queueLocal }, bulkhead,
    });
    if (path === "/chaos" && req.method === "POST") {
      if (q.has("delay")) delayMs = clampNum(q.get("delay"), 0, 5000, 0);
      if (q.has("fail")) failMode = q.get("fail") === "1";
      return json(res, 200, { delayMs, failMode });
    }
    if (path === "/queue/config" && req.method === "POST") {
      if (q.has("idempotent")) idempotent = q.get("idempotent") !== "0";
      if (q.has("jobMs")) defaultJobMs = clampNum(q.get("jobMs"), 0, 5000, 200);
      if (q.has("workers")) setWorkers(clampNum(q.get("workers"), 0, 20, 1));
      return json(res, 200, { workers: workerTarget, idempotent, jobMs: defaultJobMs });
    }
    if (path === "/bulkhead" && req.method === "POST") {
      bulkhead = { mode: q.get("mode") === "isolated" ? "isolated" : "shared", pool: clampNum(q.get("pool"), 2, 20, 4) };
      sems = makeSems();
      return json(res, 200, { bulkhead });
    }

    if (delayMs) await sleep(delayMs);
    if (failMode) return json(res, 500, { error: "chaos: fail mode is on" });

    if (path === "/hello") {
      const work = clampNum(q.get("work"), 0, 2000, 0);
      if (work) await sleep(work);
      served++;
      return json(res, 200, { served, inflight, ms: Math.round(performance.now() - t0) });
    }

    // CPU-bound work: Node runs JS on one thread, so concurrent requests queue behind each other.
    if (path === "/cpu") {
      const ms = clampNum(q.get("ms"), 1, 500, 20);
      const end = performance.now() + ms;
      while (performance.now() < end) { /* busy */ }
      served++;
      return json(res, 200, { ms: Math.round(performance.now() - t0) });
    }

    let m = path.match(/^\/product\/(\d+)$/);
    if (m) {
      served++;
      const r = await getProduct(Number(m[1]), {
        useCache: q.get("cache") !== "0",
        ttl: clampNum(q.get("ttl"), 1, 3600, 30),
        singleFlight: q.get("sf") !== "0",
      });
      if (!r.product) return json(res, 404, { error: "no such product" });
      return json(res, 200, { ...r, ms: Math.round(performance.now() - t0) });
    }

    // CDN origin: a slow "far away" server that says how long its response may be cached.
    m = path.match(/^\/asset\/([\w.-]+)$/);
    if (m) {
      await sleep(250);
      served++;
      const ttl = clampNum(q.get("ttl"), 0, 3600, 30);
      return json(res, 200, { asset: m[1], version: q.get("v") ?? "1", generatedAt: Date.now() },
        { "cache-control": ttl > 0 ? `public, max-age=${ttl}` : "no-store" });
    }

    if (path === "/bench") return json(res, 200, { results: await bench() });

    if (path === "/dns") {
      const resolv = fs.readFileSync("/etc/resolv.conf", "utf8").split("\n").find((l) => l.startsWith("nameserver")) ?? "";
      const names = [...APPS, "lb", "redis", "redis-replica", "db", "edge", "does-not-exist"];
      const lookups = await Promise.all(names.map(async (n) => {
        const t = performance.now();
        try { const r = await dns.lookup(n, { all: true }); return { name: n, ips: r.map((x) => x.address), ms: +(performance.now() - t).toFixed(2) }; }
        catch (e) { return { name: n, error: e.code, ms: +(performance.now() - t).toFixed(2) }; }
      }));
      return json(res, 200, { resolver: resolv.replace("nameserver", "").trim(), lookups });
    }

    if (path === "/db/explain") {
      const table = q.get("table") === "idx" ? "users_idx" : "users_noidx";
      const email = q.get("email") || "user123456@example.com";
      const { rows } = await pool.query(`EXPLAIN (ANALYZE, FORMAT JSON) SELECT * FROM ${table} WHERE email = $1`, [email]);
      const plan = rows[0]["QUERY PLAN"][0];
      return json(res, 200, { table, email, node: plan.Plan["Node Type"], rowsFound: plan.Plan["Actual Rows"], executionMs: plan["Execution Time"], planningMs: plan["Planning Time"] });
    }
    if (path === "/db/counter") return json(res, 200, { value: Number((await pool.query("SELECT value FROM counters WHERE id = 1")).rows[0].value) });
    if (path === "/db/counter/reset" && req.method === "POST") { await pool.query("UPDATE counters SET value = 0 WHERE id = 1"); return json(res, 200, { value: 0 }); }
    if (path === "/db/counter/inc" && req.method === "POST") {
      const mode = q.get("mode") ?? "unsafe";
      if (mode === "atomic") {
        await pool.query("UPDATE counters SET value = value + 1 WHERE id = 1");
      } else if (mode === "locked") {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          const v = Number((await c.query("SELECT value FROM counters WHERE id = 1 FOR UPDATE")).rows[0].value);
          await sleep(10);
          await c.query("UPDATE counters SET value = $1 WHERE id = 1", [v + 1]);
          await c.query("COMMIT");
        } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
      } else {
        // Read-modify-write with no protection: concurrent requests overwrite each other.
        const v = Number((await pool.query("SELECT value FROM counters WHERE id = 1")).rows[0].value);
        await sleep(10);
        await pool.query("UPDATE counters SET value = $1 WHERE id = 1", [v + 1]);
      }
      return json(res, 200, { mode });
    }

    if (path === "/queue/produce" && req.method === "POST") {
      if (!redis.isReady) return json(res, 503, { error: "redis not ready" });
      const n = clampNum(q.get("n"), 1, 5000, 50), dup = clampNum(q.get("dup"), 0, 1, 0), max = clampNum(q.get("max"), 0, 100000, 0);
      const ms = clampNum(q.get("ms"), 0, 5000, defaultJobMs);
      let room = max > 0 ? Math.max(0, max - (await redis.lLen("jobs"))) : n;
      const jobs = []; let last = null, dups = 0;
      for (let i = 0; i < n && jobs.length < room; i++) {
        const isDup = last && Math.random() < dup;
        const id = isDup ? last : `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        if (isDup) dups++;
        jobs.push(JSON.stringify({ id, ms }));
        last = id;
      }
      if (jobs.length) await redis.lPush("jobs", jobs);
      return json(res, 200, { pushed: jobs.length, duplicatesSent: dups, rejected: n - jobs.length, depth: await redis.lLen("jobs") });
    }
    if (path === "/queue/stats") {
      if (!redis.isReady) return json(res, 503, { error: "redis not ready" });
      const [depth, p, d, s] = await Promise.all([redis.lLen("jobs"), redis.get("jobs:processed"), redis.get("jobs:duplicates"), redis.get("jobs:sideEffects")]);
      return json(res, 200, { depth, processed: Number(p ?? 0), duplicates: Number(d ?? 0), sideEffects: Number(s ?? 0) });
    }
    if (path === "/queue/reset" && req.method === "POST") {
      const keys = await redis.keys("done:*");
      await redis.del(["jobs", "jobs:processed", "jobs:duplicates", "jobs:sideEffects", ...keys]);
      return json(res, 200, { reset: true });
    }

    // Rate limiting: "redis" shares one counter across all containers; "local" counts per container.
    if (path === "/limited") {
      const client = (q.get("client") ?? "anon").slice(0, 40), limit = clampNum(q.get("limit"), 1, 1000, 10), windowS = clampNum(q.get("window"), 1, 60, 5);
      const windowStart = Math.floor(Date.now() / 1000 / windowS);
      let count;
      if (q.get("mode") === "local") {
        const key = `${client}:${windowS}:${windowStart}`;
        count = (localWindows.get(key) ?? 0) + 1;
        localWindows.set(key, count);
        if (localWindows.size > 5000) localWindows.clear();
      } else {
        const key = `rl:${client}:${windowS}:${windowStart}`;
        count = await redis.incr(key);
        if (count === 1) await redis.expire(key, windowS + 1);
      }
      served++;
      return json(res, count <= limit ? 200 : 429, { allowed: count <= limit, count, limit });
    }

    if (path === "/flaky") {
      const p = clampNum(q.get("p"), 0, 1, 0.3);
      served++;
      return Math.random() < p ? json(res, 500, { error: "random failure" }) : json(res, 200, { ok: true });
    }

    // Chatty vs BFF: really call the other containers over the Docker network.
    if (path === "/page") {
      const calls = clampNum(q.get("calls"), 1, 30, 6), ms = clampNum(q.get("ms"), 0, 500, 50), bff = q.get("mode") === "bff";
      const call = async (i) => { const t = performance.now(); await fetch(`http://${APPS[i % 3]}:8080/hello?work=${ms}`).then((r) => r.text()); return { to: APPS[i % 3], ms: Math.round(performance.now() - t) }; };
      const results = [];
      if (bff) results.push(...(await Promise.all(Array.from({ length: calls }, (_, i) => call(i)))));
      else for (let i = 0; i < calls; i++) results.push(await call(i));
      return json(res, 200, { mode: bff ? "bff" : "chatty", calls: results, totalMs: Math.round(performance.now() - t0) });
    }

    if (path === "/export") { const t = performance.now(); await sems.exp.run(() => sleep(1500)); return json(res, 200, { ms: Math.round(performance.now() - t) }); }
    if (path === "/login") { const t = performance.now(); await sems.login.run(() => sleep(20)); return json(res, 200, { ms: Math.round(performance.now() - t) }); }

    // URL shortener: Postgres sequence for IDs (unique across all containers), Redis for reads.
    if (path === "/urls" && req.method === "POST") {
      const target = q.get("url") ?? "";
      if (!/^https?:\/\/\S+$/.test(target)) return json(res, 400, { error: "url must start with http:// or https://" });
      const { rows } = await pool.query("INSERT INTO urls (url) VALUES ($1) RETURNING id", [target]);
      const id = rows[0].id, code = encode62(id);
      await pool.query("UPDATE urls SET code = $1 WHERE id = $2", [code, id]);
      return json(res, 200, { id: Number(id), code, url: target });
    }
    if (path === "/urls/recent") {
      const { rows } = await pool.query("SELECT id, code, url, created_at FROM urls ORDER BY id DESC LIMIT 20");
      const clicks = rows.length && redis.isReady ? await redis.mGet(rows.map((r) => `clicks:${r.code}`)) : [];
      return json(res, 200, { urls: rows.map((r, i) => ({ id: Number(r.id), code: r.code, url: r.url, clicks: Number(clicks[i] ?? 0) })) });
    }
    m = path.match(/^\/s\/([0-9a-zA-Z]+)$/);
    if (m) {
      const code = m[1];
      let target = redis.isReady ? await redis.get(`url:${code}`) : null;
      const source = target ? "cache" : "db";
      if (!target) {
        dbReads++;
        target = (await pool.query("SELECT url FROM urls WHERE code = $1", [code])).rows[0]?.url ?? null;
        if (target && redis.isReady) await redis.set(`url:${code}`, target, { EX: 300 });
      }
      if (!target) return json(res, 404, { error: "unknown short code" });
      if (redis.isReady) await redis.incr(`clicks:${code}`);
      served++;
      res.writeHead(302, { location: target, "x-server": NAME, "x-source": source });
      return res.end();
    }

    json(res, 404, { error: "not found" });
  } catch (err) {
    json(res, 500, { error: err.message });
  } finally {
    inflight--;
  }
}).listen(8080, () => console.log(`${NAME} listening on :8080`));
