// Playground server: a thin HTTP layer over the four example modules.
// Every behaviour shown in the browser comes from the original source in the sibling folders —
// this file only wires state, parses JSON, and reports what happened.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";

import { UrlShortener } from "../url-shortener/src/shortener.js";
import { InMemoryUrlStore, type UrlRecord } from "../url-shortener/src/store.js";
import { CounterIdGenerator } from "../url-shortener/src/id-generator.js";
import { encode } from "../url-shortener/src/base62.js";

import { Router } from "../notification-system/src/router.js";
import { ChannelWorker, type ChannelProvider } from "../notification-system/src/channel-worker.js";
import { CircuitBreaker } from "../notification-system/src/circuit-breaker.js";
import { RateLimiter } from "../notification-system/src/rate-limiter.js";
import type { UserPreferences } from "../notification-system/src/preferences.js";
import type { Channel, Category } from "../notification-system/src/types.js";

import { chattySequentialLatency, bffParallelLatency, type Downstream } from "../patterns/src/chatty-vs-bff.js";
import { Bulkhead } from "../patterns/src/bulkhead.js";

import { liveRoutes, LiveError } from "./live.js";
import { IdempotentProcessor } from "../consistency/src/idempotency.js";
import { QuorumStore } from "../consistency/src/quorum.js";

const PORT = Number(process.env.PORT ?? 3000);
const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "public");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const clamp = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
};

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// ───────────────────────────── URL shortener ─────────────────────────────
let shortener = new UrlShortener(new InMemoryUrlStore(), new CounterIdGenerator());
let links: UrlRecord[] = [];

function resetShortener() {
  shortener = new UrlShortener(new InMemoryUrlStore(), new CounterIdGenerator());
  links = [];
}

function shorten(body: any) {
  const url = String(body.url ?? "").trim();
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error();
  } catch {
    throw new HttpError(400, "enter a valid http(s) URL");
  }
  const alias = String(body.alias ?? "").trim() || undefined;
  if (alias && !/^[0-9a-zA-Z_-]{1,32}$/.test(alias)) {
    throw new HttpError(400, "alias may only use letters, digits, - and _ (max 32)");
  }
  const ttlSeconds = Number(body.ttlSeconds) || 0;
  try {
    const rec = shortener.shorten(url, { customAlias: alias, ttlMs: ttlSeconds > 0 ? ttlSeconds * 1000 : undefined });
    links.unshift(rec);
    return rec;
  } catch (err) {
    throw new HttpError(409, (err as Error).message);
  }
}

async function stampede(body: any) {
  const n = clamp(body.n, 1, 10_000, 1000);
  let code = String(body.code ?? "");
  // A "cold" stampede needs a key that has never been cached, so mint a fresh link first.
  if (body.fresh || !code) code = shorten({ url: body.url || "https://example.com/viral" }).shortCode;
  const before = shortener.databaseReads;
  const t0 = performance.now();
  const results = await Promise.all(Array.from({ length: n }, () => shortener.resolve(code)));
  return {
    code,
    requests: n,
    resolved: results.filter((r) => r !== null).length,
    dbReads: shortener.databaseReads - before,
    totalDbReads: shortener.databaseReads,
    ms: +(performance.now() - t0).toFixed(2),
  };
}

// ─────────────────────────── Notification system ───────────────────────────
const CHANNELS: Channel[] = ["push", "email", "sms", "in-app"];
const MAX_ATTEMPTS: Record<Channel, number> = { push: 2, email: 4, sms: 3, "in-app": 1 };

interface NotifyState {
  preferences: Map<string, UserPreferences>;
  router: Router;
  failing: Record<Channel, boolean>;
  breakers: Record<Channel, CircuitBreaker>;
  workers: Record<Channel, ChannelWorker>;
  log: unknown[];
  rateLimit: number;
}

function makeNotifyState(rateLimit = 3): NotifyState {
  const preferences = new Map<string, UserPreferences>([
    ["alice", { channels: {}, categories: {} }],
    ["bob", { channels: { sms: true }, categories: { marketing: false } }],
    ["carol", { channels: { push: false }, categories: {} }],
  ]);
  const failing = { push: false, email: false, sms: false, "in-app": false } as Record<Channel, boolean>;
  const breakers = {} as Record<Channel, CircuitBreaker>;
  const workers = {} as Record<Channel, ChannelWorker>;
  for (const ch of CHANNELS) {
    breakers[ch] = new CircuitBreaker(3, 5000);
    const provider: ChannelProvider = {
      async send() {
        await sleep(5);
        if (failing[ch]) throw new Error(`${ch} provider returned 503`);
      },
    };
    workers[ch] = new ChannelWorker(provider, { maxAttempts: MAX_ATTEMPTS[ch], baseDelayMs: 20 }, { breaker: breakers[ch] });
  }
  const router = new Router({
    preferences,
    candidateChannels: (c: Category) => (c === "security" ? ["push", "email", "sms"] : ["push", "email", "in-app", "sms"]),
    perUserLimiter: new RateLimiter(rateLimit, 60_000),
  });
  return { preferences, router, failing, breakers, workers, log: [], rateLimit };
}
let notify = makeNotifyState();

function notifySnapshot() {
  return {
    users: Object.fromEntries(notify.preferences),
    failing: notify.failing,
    rateLimit: notify.rateLimit,
    channels: Object.fromEntries(
      CHANNELS.map((ch) => [
        ch,
        {
          breaker: notify.breakers[ch].current,
          delivered: notify.workers[ch].delivered.length,
          deadLetters: notify.workers[ch].deadLetters.length,
          maxAttempts: MAX_ATTEMPTS[ch],
        },
      ]),
    ),
    log: notify.log.slice(0, 50),
  };
}

async function sendEvent(body: any) {
  const userId = String(body.userId ?? "alice");
  const category = String(body.category ?? "marketing") as Category;
  if (!["marketing", "order-updates", "security"].includes(category)) throw new HttpError(400, "unknown category");
  const id = String(body.id ?? "").trim() || `evt-${Date.now().toString(36)}`;
  const { jobs, suppressed } = notify.router.route({ id, userId, category, payload: {} });

  const outcomes: { channel: Channel; result: string; detail?: string }[] = [];
  await Promise.all(
    jobs.map(async (job) => {
      const w = notify.workers[job.channel];
      const [d0, x0] = [w.delivered.length, w.deadLetters.length];
      await w.process(job);
      if (w.delivered.length > d0) outcomes.push({ channel: job.channel, result: "delivered" });
      else if (w.deadLetters.length > x0)
        outcomes.push({ channel: job.channel, result: "dead-lettered", detail: w.deadLetters.at(-1)!.error });
      else outcomes.push({ channel: job.channel, result: "job deduped" });
    }),
  );
  const entry = { at: Date.now(), id, userId, category, suppressed, outcomes };
  notify.log.unshift(entry);
  return { entry, state: notifySnapshot() };
}

// ──────────────────────────────── Patterns ────────────────────────────────
async function latency(body: any) {
  const raw: unknown[] = Array.isArray(body.services) ? body.services : [];
  const services: Downstream[] = raw.slice(0, 30).map((ms, i) => ({ name: `svc-${i + 1}`, latencyMs: clamp(ms, 0, 1000, 50) }));
  if (services.length === 0) throw new HttpError(400, "add at least one service");
  const predictedChatty = chattySequentialLatency(services);
  const predictedBff = bffParallelLatency(services);
  if (predictedChatty > 8000) throw new HttpError(400, "keep the total under 8000 ms so the demo stays snappy");

  // Actually perform the calls with real timers, so the formula is checked against the clock.
  const call = (s: Downstream) => sleep(s.latencyMs);
  let t0 = performance.now();
  for (const s of services) await call(s);
  const measuredChatty = performance.now() - t0;
  t0 = performance.now();
  await Promise.all(services.map(call));
  const measuredBff = performance.now() - t0;
  return {
    services,
    chatty: { predicted: predictedChatty, measured: Math.round(measuredChatty) },
    bff: { predicted: predictedBff, measured: Math.round(measuredBff) },
  };
}

async function bulkheadSim(body: any) {
  const pool = clamp(body.poolSize, 1, 20, 4);
  const exportsN = clamp(body.exportRequests, 0, 50, 8);
  const exportMs = clamp(body.exportMs, 50, 3000, 1500);
  const loginN = clamp(body.loginRequests, 1, 20, 3);
  const loginMs = clamp(body.loginMs, 1, 500, 20);

  async function scenario(isolated: boolean) {
    // Shared: one pool of `pool` slots for everything. Isolated: the same total, split in two.
    const shared = new Bulkhead(pool);
    const exportPool = isolated ? new Bulkhead(Math.max(1, Math.ceil(pool / 2))) : shared;
    const loginPool = isolated ? new Bulkhead(Math.max(1, Math.floor(pool / 2))) : shared;
    const exportJobs = Array.from({ length: exportsN }, () => exportPool.run(() => sleep(exportMs)));
    await sleep(10); // the export flood arrives first
    const logins = await Promise.all(
      Array.from({ length: loginN }, async () => {
        const t = performance.now();
        await loginPool.run(() => sleep(loginMs));
        return Math.round(performance.now() - t);
      }),
    );
    await Promise.all(exportJobs);
    return { logins, worstLoginMs: Math.max(...logins) };
  }
  const [shared, isolated] = await Promise.all([scenario(false), scenario(true)]);
  return {
    config: { pool, exportsN, exportMs, loginN, loginMs, isolatedSplit: [Math.max(1, Math.ceil(pool / 2)), Math.max(1, Math.floor(pool / 2))] },
    shared,
    isolated,
  };
}

// ─────────────────────────────── Consistency ───────────────────────────────
let processor = new IdempotentProcessor<string>();
let ledger: { key: string; amount: number; receipt: string }[] = [];

async function pay(body: any) {
  const key = String(body.key ?? "").trim();
  if (!key) throw new HttpError(400, "idempotency key is required");
  const amount = clamp(body.amount, 1, 1_000_000, 100);
  const deliveries = clamp(body.deliveries, 1, 20, 1);
  const results: string[] = [];
  // Deliveries arrive one after another, like client retries after a lost response.
  for (let i = 0; i < deliveries; i++) {
    results.push(
      await processor.process(key, async () => {
        await sleep(5);
        const receipt = `rcpt-${encode(BigInt(Date.now()) * 100n + BigInt(ledger.length))}`;
        ledger.push({ key, amount, receipt });
        return receipt;
      }),
    );
  }
  return { results, executions: processor.executions, ledger };
}

let quorum: { store: QuorumStore | null; n: number; w: number; r: number; version: number; error: string | null } = {
  store: new QuorumStore(3, 2, 2),
  n: 3,
  w: 2,
  r: 2,
  version: 0,
  error: null,
};

function quorumSnapshot() {
  const s = quorum.store;
  // `replicas` is private in QuorumStore; bracket access reads it for display only.
  const replicas = s
    ? s["replicas"].map((m) => Object.fromEntries([...m].map(([k, v]) => [k, v])))
    : [];
  return { n: quorum.n, w: quorum.w, r: quorum.r, error: quorum.error, replicas };
}

function parseDown(v: unknown): number[] {
  return Array.isArray(v) ? v.map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x < quorum.n) : [];
}

function quorumConfig(body: any) {
  const n = clamp(body.n, 1, 9, 3);
  const w = clamp(body.w, 1, n, 2);
  const r = clamp(body.r, 1, n, 2);
  quorum = { store: null, n, w, r, version: 0, error: null };
  try {
    quorum.store = new QuorumStore(n, w, r);
  } catch (err) {
    quorum.error = (err as Error).message;
  }
  return quorumSnapshot();
}

function quorumOp(body: any, op: "write" | "read") {
  if (!quorum.store) throw new HttpError(400, quorum.error ?? "configure the store first");
  const key = String(body.key ?? "balance").trim() || "balance";
  const down = parseDown(body.down);
  if (op === "write") {
    const version = ++quorum.version;
    try {
      quorum.store.write(key, String(body.value ?? ""), version, down);
      return { ok: true, op, key, version, ...quorumSnapshot() };
    } catch (err) {
      // QuorumStore doesn't roll back: replicas it reached before failing keep this version.
      // So the version number is never reused.
      return { ...quorumSnapshot(), ok: false, op, key, failure: (err as Error).message };
    }
  }
  // Mirror QuorumStore.read's walk so the UI can highlight the replicas it consulted.
  const consulted: number[] = [];
  let found = 0;
  const replicas = quorum.store["replicas"];
  for (let i = quorum.n - 1; i >= 0 && found < quorum.r; i--) {
    if (down.includes(i)) continue;
    consulted.push(i);
    if (replicas[i]!.has(key)) found++;
  }
  const value = quorum.store.read(key, down);
  return { ok: true, op, key, value, consulted, ...quorumSnapshot() };
}

// ──────────────────────────────── HTTP ────────────────────────────────
type Handler = (body: any) => unknown;
const routes: Record<string, Handler> = {
  "GET /api/links": () => ({ links, databaseReads: shortener.databaseReads }),
  "POST /api/shorten": shorten,
  "POST /api/stampede": stampede,
  "POST /api/links/reset": () => (resetShortener(), { links }),

  "GET /api/notify": () => notifySnapshot(),
  "POST /api/notify/send": sendEvent,
  "POST /api/notify/failing": (b) => {
    const ch = b.channel as Channel;
    if (!CHANNELS.includes(ch)) throw new HttpError(400, "unknown channel");
    notify.failing[ch] = Boolean(b.failing);
    return notifySnapshot();
  },
  "POST /api/notify/prefs": (b) => {
    const userId = String(b.userId ?? "").trim();
    if (!userId) throw new HttpError(400, "userId required");
    notify.preferences.set(userId, { channels: b.channels ?? {}, categories: b.categories ?? {} });
    return notifySnapshot();
  },
  "POST /api/notify/reset": (b) => ((notify = makeNotifyState(clamp(b.rateLimit, 1, 100, 3))), notifySnapshot()),

  "POST /api/patterns/latency": latency,
  "POST /api/patterns/bulkhead": bulkheadSim,

  "POST /api/consistency/pay": pay,
  "POST /api/consistency/pay/reset": () => ((processor = new IdempotentProcessor<string>()), (ledger = []), { ledger }),
  "GET /api/consistency/quorum": () => quorumSnapshot(),
  "POST /api/consistency/quorum/config": quorumConfig,
  "POST /api/consistency/quorum/write": (b) => quorumOp(b, "write"),
  "POST /api/consistency/quorum/read": (b) => quorumOp(b, "read"),

  ...liveRoutes,
};

function readJson(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 1e6) reject(new HttpError(413, "body too large"));
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new HttpError(400, "invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const HERE = dirname(fileURLToPath(import.meta.url));
// The primer is a git submodule (playground/primer); its docsify page lives in primer-shell/ so the
// submodule stays an untouched copy of upstream.
const PRIMER_DIR = resolve(HERE, "primer");
const PRIMER_SHELL = resolve(HERE, "primer-shell");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".md": "text/markdown; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".ico": "image/x-icon",
};

// Serves a file under `root`; returns false when it doesn't exist (or escapes root).
async function serveStatic(root: string, pathname: string, res: ServerResponse): Promise<boolean> {
  let file = normalize(join(root, decodeURIComponent(pathname)));
  if (file !== root && !file.startsWith(root + sep)) return false;
  try {
    if ((await stat(file)).isDirectory()) file = join(file, "index.html");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-cache" });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    // The real redirect path — this is what a short link does at the edge.
    const m = url.pathname.match(/^\/s\/([^/]+)$/);
    if (m && req.method === "GET") {
      const target = await shortener.resolve(decodeURIComponent(m[1]!));
      if (!target) {
        res.writeHead(404, { "content-type": "text/plain" });
        return res.end("Short link not found or expired.");
      }
      res.writeHead(302, { location: target });
      return res.end();
    }

    const handler = routes[`${req.method} ${url.pathname}`];
    if (handler) {
      const body = req.method === "POST" ? await readJson(req) : {};
      return send(res, 200, await handler(body));
    }

    if (req.method === "GET") {
      // /primer/* → the system-design-primer submodule, rendered by the docsify page in primer-shell/.
      if (url.pathname === "/primer") {
        res.writeHead(302, { location: "/primer/" });
        return res.end();
      }
      if (url.pathname === "/primer/" || url.pathname === "/primer/index.html") {
        if (!(await stat(join(PRIMER_DIR, "README.md")).catch(() => null))) {
          res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
          return res.end("The primer submodule isn't checked out. Run:\n\n  git submodule update --init\n\nthen reload.");
        }
        if (await serveStatic(PRIMER_SHELL, "/index.html", res)) return;
      }
      const served = url.pathname.startsWith("/primer/")
        ? await serveStatic(PRIMER_DIR, url.pathname.slice("/primer".length), res)
        : await serveStatic(PUBLIC_DIR, url.pathname, res);
      if (served) return;
    }
    send(res, 404, { error: "not found" });
  } catch (err) {
    const status = err instanceof HttpError || err instanceof LiveError ? err.status : 500;
    if (status === 500) console.error(err);
    send(res, status, { error: (err as Error).message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`System Design Mastery playground → http://localhost:${PORT}`);
});
