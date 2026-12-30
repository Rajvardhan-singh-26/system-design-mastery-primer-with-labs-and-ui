// Live infrastructure lab: drives the Docker Compose stack in ./infra and sends real HTTP traffic
// through the real Nginx load balancer / edge cache. Only whitelisted services, actions and paths
// are allowed, and every port is bound to 127.0.0.1.
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const INFRA = join(dirname(fileURLToPath(import.meta.url)), "infra");
const NGINX_CONF = join(INFRA, "nginx", "default.conf");

// Ports come from infra/.env (same file Docker Compose reads), with the same defaults.
function envFile(): Record<string, string> {
  const file = existsSync(join(INFRA, ".env")) ? join(INFRA, ".env") : join(INFRA, ".env.example");
  try {
    return Object.fromEntries(readFileSync(file, "utf8").split(/\r?\n/)
      .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)).filter((m): m is RegExpMatchArray => !!m).map((m) => [m[1]!, m[2]!]));
  } catch { return {}; }
}
const ENVF = envFile();
const LB = `http://127.0.0.1:${ENVF.LB_PORT || "8080"}`;
const EDGE = `http://127.0.0.1:${ENVF.EDGE_PORT || "8081"}`;

const APPS = ["app1", "app2", "app3"] as const;
const SERVICES = ["lb", "edge", ...APPS, "redis", "redis-replica", "db"];
const ACTIONS = ["stop", "start", "pause", "unpause", "restart"];
const ALGORITHMS = ["round_robin", "least_conn", "ip_hash", "random"] as const;
type Algorithm = (typeof ALGORITHMS)[number];

// Docker Desktop's bin folder (it also holds the credential helper `docker pull` needs).
const DOCKER_BIN_DIR = join(process.env.LOCALAPPDATA ?? "", "Programs", "DockerDesktop", "resources", "bin");
const ENV = { ...process.env, PATH: `${DOCKER_BIN_DIR}${delimiter}${process.env.PATH ?? ""}` };
const DOCKER = existsSync(join(DOCKER_BIN_DIR, "docker.exe")) ? join(DOCKER_BIN_DIR, "docker.exe") : "docker";

class LiveError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function docker(args: string[], timeoutMs = 60_000, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(DOCKER, args, { cwd: INFRA, env: ENV, windowsHide: true, timeout: timeoutMs, maxBuffer: 16e6 }, (err, stdout, stderr) => {
      if (err) reject(new LiveError(502, (stderr || err.message).trim().split("\n").slice(-3).join(" ")));
      else resolve(stdout);
    });
    if (input !== undefined) { child.stdin?.write(input); child.stdin?.end(); }
  });
}
const compose = (args: string[], timeoutMs?: number, input?: string) => docker(["compose", ...args], timeoutMs, input);
const redisCli = (service: "redis" | "redis-replica", args: string[]) => compose(["exec", "-T", service, "redis-cli", ...args], 20_000).then((s) => s.trim());

// ── Stack lifecycle ─────────────────────────────────────────
let job: { action: string; running: boolean; log: string[]; exitCode: number | null } | null = null;

function startJob(action: "up" | "down") {
  if (job?.running) throw new LiveError(409, `already running: ${job.action}`);
  const args = action === "up" ? ["compose", "up", "-d", "--build"] : ["compose", "down"];
  const current = { action, running: true, log: [] as string[], exitCode: null as number | null };
  job = current;
  const child = spawn(DOCKER, args, { cwd: INFRA, env: ENV, windowsHide: true });
  const onData = (b: Buffer) => {
    for (const line of b.toString().split(/\r?\n/)) if (line.trim()) current.log.push(line.trim());
    if (current.log.length > 200) current.log.splice(0, current.log.length - 200);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("close", (code) => { current.running = false; current.exitCode = code; });
  child.on("error", (err) => { current.running = false; current.exitCode = -1; current.log.push(err.message); });
}

async function status() {
  let dockerOk = true, dockerError: string | null = null;
  try { await docker(["version", "--format", "{{.Server.Version}}"], 10_000); }
  catch (err) { dockerOk = false; dockerError = (err as Error).message; }

  let containers: { service: string; state: string; status: string }[] = [];
  if (dockerOk) {
    const out = await compose(["ps", "--all", "--format", "json"], 15_000).catch(() => "");
    const trimmed = out.trim();
    // Compose prints either one JSON object per line or a JSON array, depending on version.
    const rows: any[] = !trimmed ? [] : trimmed.startsWith("[") ? JSON.parse(trimmed) : trimmed.split("\n").filter(Boolean).map((l) => JSON.parse(l));
    containers = rows.map((r) => ({ service: r.Service, state: r.State, status: r.Status }));
  }
  const conf = await readFile(NGINX_CONF, "utf8").catch(() => "");
  return {
    docker: dockerOk,
    dockerError,
    ports: { lb: LB, edge: EDGE },
    containers: SERVICES.map((s) => containers.find((c) => c.service === s) ?? { service: s, state: "missing", status: "" }),
    algorithm: conf.match(/# algorithm: (\w+)/)?.[1] ?? "round_robin",
    weights: Object.fromEntries(APPS.map((a) => [a, Number(conf.match(new RegExp(`server ${a}:8080[^;]*weight=(\\d+)`))?.[1] ?? 1)])),
    job: job && { action: job.action, running: job.running, exitCode: job.exitCode, log: job.log.slice(-25) },
  };
}

// ── Load balancer config ─────────────────────────────────────────
function nginxConf(algorithm: Algorithm, weights: Record<string, number>) {
  const directive = { round_robin: "", least_conn: "  least_conn;\n", ip_hash: "  ip_hash;\n", random: "  random two least_conn;\n" }[algorithm];
  const servers = APPS.map((a) => {
    const w = Math.max(1, Math.min(10, Math.round(weights[a] ?? 1)));
    return `  server ${a}:8080 resolve${w > 1 && algorithm !== "ip_hash" ? ` weight=${w}` : ""} max_fails=1 fail_timeout=5s;`;
  }).join("\n");
  return `# Generated by the playground server (POST /api/live/lb). Edits here are overwritten.
# algorithm: ${algorithm}
resolver 127.0.0.11 valid=2s ipv6=off;

upstream apps {
  zone apps 64k;
${directive}${servers}
}

server {
  listen 80;

  location / {
    proxy_pass http://apps;
    proxy_next_upstream error timeout http_502 http_503;
    proxy_connect_timeout 1s;
    proxy_read_timeout 3s;
    add_header X-Upstream $upstream_addr always;
  }

  # Talk to one container directly, bypassing the balancer (used for chaos + stats).
  location ~ ^/direct/(app[1-3])/(.*)$ {
    proxy_pass http://$1:8080/$2$is_args$args;
    proxy_connect_timeout 1s;
    proxy_read_timeout 10s;
  }
}
`;
}

async function setLb(body: any) {
  const algorithm = body.algorithm as Algorithm;
  if (!ALGORITHMS.includes(algorithm)) throw new LiveError(400, "unknown algorithm");
  const previous = await readFile(NGINX_CONF, "utf8");
  await writeFile(NGINX_CONF, nginxConf(algorithm, body.weights ?? {}));
  try {
    await compose(["exec", "-T", "lb", "nginx", "-t"], 15_000);
    await compose(["exec", "-T", "lb", "nginx", "-s", "reload"], 15_000);
  } catch (err) {
    await writeFile(NGINX_CONF, previous); // keep the last good config
    throw err;
  }
  await new Promise((r) => setTimeout(r, 300)); // let workers pick up the new config
  return status();
}

// ── Traffic ─────────────────────────────────────────
// Paths a lab may call on the containers. Anything else is refused.
const PATH_OK = /^\/(hello|cpu|product\/\d+|asset\/[\w.-]+|bench|dns|db\/(explain|counter|counter\/reset|counter\/inc)|queue\/(produce|stats|reset|config)|limited|flaky|page|bulkhead|export|login|urls|urls\/recent|s\/[0-9a-zA-Z]+|stats|chaos|health)(\?[\w=&.%:/@+-]*)?$/;
type Target = "lb" | "edge" | (typeof APPS)[number];

function targetUrl(target: Target, path: string) {
  if (!PATH_OK.test(path)) throw new LiveError(400, `path not allowed: ${path}`);
  if (target === "lb") return LB + path;
  if (target === "edge") return EDGE + path;
  if (APPS.includes(target as any)) return `${LB}/direct/${target}${path}`;
  throw new LiveError(400, "unknown target");
}

async function call(target: Target, path: string, method = "GET", timeoutMs = 10_000) {
  const url = targetUrl(target, path);
  const t0 = performance.now();
  try {
    const res = await fetch(url, { method, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let body: any = {};
    try { body = text ? JSON.parse(text) : {}; } catch { body = { text: text.slice(0, 300) }; }
    const h = (k: string) => res.headers.get(k) ?? undefined;
    return {
      status: res.status, ms: Math.round((performance.now() - t0) * 10) / 10, body,
      server: body.server ?? h("x-server") ?? null,
      headers: { cache: h("x-cache-status"), location: h("location"), source: h("x-source"), cacheControl: h("cache-control"), upstream: h("x-upstream") },
    };
  } catch (err) {
    return { status: 0, ms: Math.round(performance.now() - t0), body: { error: (err as Error).message }, server: null, headers: {} };
  }
}

async function pool<T>(n: number, concurrency: number, fn: (i: number) => Promise<T>): Promise<T[]> {
  const out: T[] = new Array(n);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, n) }, async () => {
    while (next < n) { const i = next++; out[i] = await fn(i); }
  }));
  return out;
}

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! : 0);

function summarize(results: Awaited<ReturnType<typeof call>>[], totalMs: number) {
  const byServer: Record<string, number> = {}, byStatus: Record<string, number> = {}, byCache: Record<string, number> = {};
  for (const r of results) {
    const s = r.status === 0 ? "error" : r.server ?? "?";
    byServer[s] = (byServer[s] ?? 0) + 1;
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    if (r.headers.cache) byCache[r.headers.cache] = (byCache[r.headers.cache] ?? 0) + 1;
  }
  const ok = results.filter((r) => r.status > 0 && r.status < 500);
  const lat = ok.map((r) => r.ms).sort((a, b) => a - b);
  return {
    n: results.length, byServer, byStatus, byCache,
    errors: results.filter((r) => r.status === 0 || r.status >= 500).length,
    p50: Math.round(pct(lat, 50)), p90: Math.round(pct(lat, 90)), p99: Math.round(pct(lat, 99)),
    avg: Math.round(lat.reduce((s, v) => s + v, 0) / (lat.length || 1)),
    rps: Math.round((results.length / Math.max(1, totalMs)) * 1000),
    totalMs: Math.round(totalMs),
    samples: results.slice(0, 200).map((r) => ({ s: r.status, srv: r.server, ms: r.ms, cache: r.headers.cache, body: r.body })),
  };
}

async function burst(body: any) {
  const n = Math.max(1, Math.min(2000, Number(body.n) || 60));
  const concurrency = Math.max(1, Math.min(100, Number(body.concurrency) || 10));
  const work = Math.max(0, Math.min(1000, Number(body.work) || 0));
  const cpuMs = Math.max(1, Math.min(500, Number(body.cpuMs) || 20));
  const path = body.path === "cpu" ? `/cpu?ms=${cpuMs}` : `/hello?work=${work}`;
  const t0 = performance.now();
  const results = await pool(n, concurrency, () => call("lb", path, "GET", 5000));
  const s = summarize(results, performance.now() - t0);
  return {
    ...s, concurrency, work, cpuMs, path,
    errorSamples: [...new Set(results.filter((r) => r.status === 0 || r.status >= 500).map((r) => `${r.status} ${r.body?.error ?? ""}`.trim()))].slice(0, 3),
    slow: results.filter((r) => r.ms > 200).length,
    sequence: results.slice(0, 120).map((r) => (r.status === 200 ? r.server : "error")),
  };
}

async function chaos(body: any) {
  const service = String(body.service);
  if (!APPS.includes(service as any)) throw new LiveError(400, "unknown app");
  const params = new URLSearchParams();
  if (body.delayMs !== undefined) params.set("delay", String(Math.max(0, Math.min(5000, Number(body.delayMs) || 0))));
  if (body.fail !== undefined) params.set("fail", body.fail ? "1" : "0");
  const res = await fetch(`${LB}/direct/${service}/chaos?${params}`, { method: "POST", signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new LiveError(502, `${service} did not respond (is it running?)`);
  return appStats();
}

async function appStats() {
  const entries = await Promise.all(APPS.map(async (a) => {
    try {
      const res = await fetch(`${LB}/direct/${a}/stats`, { signal: AbortSignal.timeout(1500) });
      return [a, res.ok ? await res.json() : null];
    } catch { return [a, null]; }
  }));
  return Object.fromEntries(entries);
}

async function product(body: any) {
  const id = Math.max(1, Math.min(1000, Number(body.id) || 1));
  const n = Math.max(1, Math.min(500, Number(body.n) || 1));
  const qs = `cache=${body.cache === false ? 0 : 1}&ttl=${Math.max(1, Math.min(3600, Number(body.ttl) || 30))}&sf=${body.singleFlight === false ? 0 : 1}`;
  const before = await appStats();
  const results = await pool(n, Math.min(n, 100), () => call("lb", `/product/${id}?${qs}`));
  const after = await appStats();
  const dbReads = APPS.reduce((s, a) => s + Math.max(0, (after[a]?.dbReads ?? 0) - (before[a]?.dbReads ?? 0)), 0);
  const ok = results.filter((r) => r.status === 200);
  const lat = ok.map((r) => r.ms).sort((a, b) => a - b);
  return {
    id, n, dbReads,
    fromCache: ok.filter((r) => r.body.source === "cache").length,
    fromDb: ok.filter((r) => r.body.source === "db").length,
    errors: results.length - ok.length,
    p50: Math.round(pct(lat, 50)), p99: Math.round(pct(lat, 99)),
    product: ok[0]?.body.product ?? null,
    samples: results.slice(0, 12).map((r) => ({ server: r.server ?? "error", source: r.body.source ?? "error", ms: Math.round(r.ms) })),
  };
}

// ── Generic calls (used by most live labs) ─────────────────────────────────────────
async function callOne(body: any) {
  const method = body.method === "POST" ? "POST" : "GET";
  return call((body.target ?? "lb") as Target, String(body.path ?? ""), method, Math.max(500, Math.min(30_000, Number(body.timeoutMs) || 10_000)));
}

async function fanout(body: any) {
  const n = Math.max(1, Math.min(2000, Number(body.n) || 20));
  const concurrency = Math.max(1, Math.min(200, Number(body.concurrency) || 10));
  const method = body.method === "POST" ? "POST" : "GET";
  const target = (body.target ?? "lb") as Target;
  const path = String(body.path ?? "");
  targetUrl(target, path); // validate before sending anything
  const delayMs = Math.max(0, Math.min(1000, Number(body.spacingMs) || 0));
  const t0 = performance.now();
  const results = await pool(n, concurrency, async () => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    return call(target, path, method, Math.max(500, Math.min(30_000, Number(body.timeoutMs) || 10_000)));
  });
  return summarize(results, performance.now() - t0);
}

// ── Uptime probe (availability lab) ─────────────────────────────────────────
type Sample = { t: number; ok: boolean; status: number; server: string | null; ms: number };
let probe: { id: number; target: Target; running: boolean; startedAt: number; seconds: number; samples: Sample[] } | null = null;

function startProbe(body: any) {
  if (probe?.running) throw new LiveError(409, "a probe is already running");
  const seconds = Math.max(5, Math.min(120, Number(body.seconds) || 30));
  const intervalMs = Math.max(50, Math.min(2000, Number(body.intervalMs) || 200));
  const target = (["lb", ...APPS].includes(body.target) ? body.target : "lb") as Target;
  const current = { id: Date.now(), target, running: true, startedAt: Date.now(), seconds, samples: [] as Sample[] };
  probe = current;
  (async () => {
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end && probe === current && current.running) {
      const t = Date.now();
      const r = await call(target, "/hello", "GET", 2000);
      current.samples.push({ t: t - current.startedAt, ok: r.status === 200, status: r.status, server: r.server, ms: r.ms });
      const wait = intervalMs - (Date.now() - t);
      if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    }
    current.running = false;
  })();
  return probeState();
}
function probeState() {
  if (!probe) return { probe: null };
  const ok = probe.samples.filter((s) => s.ok).length;
  return { probe: { ...probe, total: probe.samples.length, ok, availability: probe.samples.length ? ok / probe.samples.length : null } };
}

// ── Redis replication / partitions (CAP lab) ─────────────────────────────────────────
function parseInfo(text: string) {
  return Object.fromEntries(text.split(/\r?\n/).filter((l) => l.includes(":") && !l.startsWith("#")).map((l) => { const i = l.indexOf(":"); return [l.slice(0, i), l.slice(i + 1)]; }));
}
async function capState() {
  const [p, r] = await Promise.all([
    redisCli("redis", ["INFO", "replication"]).catch((e) => `error:${e.message}`),
    redisCli("redis-replica", ["INFO", "replication"]).catch((e) => `error:${e.message}`),
  ]);
  const minReplicas = await redisCli("redis", ["CONFIG", "GET", "min-replicas-to-write"]).catch(() => "");
  const net = await docker(["network", "inspect", "sdlab_default", "--format", "{{range .Containers}}{{.Name}} {{end}}"], 10_000).catch(() => "");
  const pi = parseInfo(p), ri = parseInfo(r);
  return {
    primary: { role: pi.role, connectedReplicas: Number(pi.connected_slaves ?? 0), replicaLine: pi.slave0 ?? null, offset: Number(pi.master_repl_offset ?? 0) },
    replica: { role: ri.role, linkStatus: ri.master_link_status ?? null, lastIoSecondsAgo: ri.master_last_io_seconds_ago ?? null, offset: Number(ri.slave_repl_offset ?? 0) },
    mode: minReplicas.split(/\r?\n/)[1] === "1" ? "cp" : "ap",
    partitioned: !net.includes("redis-replica"),
  };
}
async function capPartition(body: any) {
  const container = "sdlab-redis-replica-1";
  if (body.on) await docker(["network", "disconnect", "sdlab_default", container], 20_000).catch((e) => { if (!/is not connected/.test(e.message)) throw e; });
  else await docker(["network", "connect", "--alias", "redis-replica", "sdlab_default", container], 20_000).catch((e) => { if (!/already exists|already attached/.test(e.message)) throw e; });
  await new Promise((r) => setTimeout(r, 500));
  return capState();
}
async function capMode(body: any) {
  const cp = body.mode === "cp";
  // CP: refuse writes unless at least one replica acknowledged within the last 3 s.
  await redisCli("redis", ["CONFIG", "SET", "min-replicas-to-write", cp ? "1" : "0"]);
  await redisCli("redis", ["CONFIG", "SET", "min-replicas-max-lag", "3"]);
  return capState();
}
const KEY_OK = /^[\w:.-]{1,64}$/;
async function capWrite(body: any) {
  const key = String(body.key ?? "balance"), value = String(body.value ?? "");
  if (!KEY_OK.test(key) || value.length > 200 || /[\r\n]/.test(value)) throw new LiveError(400, "bad key or value");
  const t0 = performance.now();
  const out = await redisCli("redis", ["SET", key, value]).catch((e) => `ERR ${e.message}`);
  return { ok: out === "OK", reply: out, ms: Math.round(performance.now() - t0) };
}
async function capRead(body: any) {
  const key = String(body.key ?? "balance");
  if (!KEY_OK.test(key)) throw new LiveError(400, "bad key");
  const node = body.node === "replica" ? "redis-replica" : "redis";
  const out = await redisCli(node, ["GET", key]).catch((e) => `ERR ${e.message}`);
  return { node, value: out === "" ? null : out };
}

// ── Redis memory pressure (caching lab) ─────────────────────────────────────────
const POLICIES = ["noeviction", "allkeys-lru", "allkeys-lfu", "allkeys-random", "volatile-lru"];
async function evictExperiment(body: any) {
  const policy = POLICIES.includes(body.policy) ? body.policy : "allkeys-lfu";
  const mb = Math.max(1, Math.min(64, Number(body.maxmemoryMb) || 2));
  const hot = Math.max(1, Math.min(500, Number(body.hotKeys) || 50));
  const cold = Math.max(10, Math.min(20000, Number(body.coldKeys) || 5000));
  const size = Math.max(16, Math.min(4096, Number(body.valueBytes) || 512));
  const value = "x".repeat(size);
  await redisCli("redis", ["FLUSHALL"]);
  await redisCli("redis", ["CONFIG", "RESETSTAT"]);
  // Redis's own overhead (replication backlog, client buffers…) counts toward maxmemory, so the
  // limit is "baseline + data budget": `mb` is the room left for keys.
  const baseline = Number(parseInfo(await redisCli("redis", ["INFO", "memory"])).used_memory ?? 0);
  await redisCli("redis", ["CONFIG", "SET", "maxmemory", String(baseline + mb * 1024 * 1024)]);
  await redisCli("redis", ["CONFIG", "SET", "maxmemory-policy", policy]);
  // One command per line through redis-cli's stdin, so eviction runs between every command.
  const lines: string[] = [];
  for (let i = 1; i <= hot; i++) lines.push(`SET hot:${i} ${value}`);
  for (let i = 1; i <= cold; i++) {
    lines.push(`SET cold:${i} ${value}`);
    if (i % 25 === 0) for (let h = 1; h <= hot; h++) lines.push(`GET hot:${h}`); // hot keys stay in use
  }
  const out = await compose(["exec", "-T", "redis", "redis-cli"], 120_000, lines.join("\n") + "\n");
  const oomErrors = (out.match(/OOM/g) ?? []).length;
  const hotAlive = Number(await redisCli("redis", ["EXISTS", ...Array.from({ length: hot }, (_, i) => `hot:${i + 1}`)]));
  const info = parseInfo(await redisCli("redis", ["INFO"]));
  const result = {
    policy, maxmemoryMb: mb, hotKeys: hot, coldKeys: cold, valueBytes: size,
    keysNow: Number((info.db0 ?? "keys=0").match(/keys=(\d+)/)?.[1] ?? 0),
    evicted: Number(info.evicted_keys ?? 0), oomErrors, hotAlive,
    usedMemory: info.used_memory_human, hits: Number(info.keyspace_hits ?? 0), misses: Number(info.keyspace_misses ?? 0),
  };
  // Put Redis back to normal for the other labs.
  await redisCli("redis", ["CONFIG", "SET", "maxmemory", "0"]);
  await redisCli("redis", ["CONFIG", "SET", "maxmemory-policy", "noeviction"]);
  await redisCli("redis", ["FLUSHALL"]);
  return result;
}

async function redisInfo(body: any) {
  const node = body.node === "replica" ? "redis-replica" : "redis";
  const info = parseInfo(await redisCli(node, ["INFO"]));
  const pick = ["role", "connected_clients", "used_memory_human", "maxmemory_human", "maxmemory_policy", "evicted_keys", "expired_keys",
    "keyspace_hits", "keyspace_misses", "total_commands_processed", "instantaneous_ops_per_sec", "connected_slaves", "master_link_status", "db0"];
  return Object.fromEntries(pick.filter((k) => k in info).map((k) => [k, info[k]]));
}

// ── Network / DNS ─────────────────────────────────────────
async function network() {
  const out = await docker(["network", "inspect", "sdlab_default", "--format", "{{json .Containers}}"], 10_000);
  const containers = Object.values(JSON.parse(out.trim() || "{}") as Record<string, any>)
    .map((c) => ({ name: String(c.Name).replace(/^sdlab-|-1$/g, ""), ip: String(c.IPv4Address).split("/")[0] }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { network: "sdlab_default", containers };
}

// ── Routes (merged into server.ts) ─────────────────────────────────────────
export const liveRoutes: Record<string, (body: any) => unknown> = {
  "GET /api/live/status": () => status(),
  "GET /api/live/stats": () => appStats(),
  "POST /api/live/up": () => (startJob("up"), status()),
  "POST /api/live/down": () => (startJob("down"), status()),
  "POST /api/live/container": async (b) => {
    const service = String(b.service), action = String(b.action);
    if (!SERVICES.includes(service) || !ACTIONS.includes(action)) throw new LiveError(400, "unknown service or action");
    await compose([action, service], 60_000);
    return status();
  },
  "POST /api/live/lb": setLb,
  "POST /api/live/chaos": chaos,
  "POST /api/live/burst": burst,
  "POST /api/live/product": product,
  "POST /api/live/cache/flush": async () => {
    await compose(["exec", "-T", "redis", "redis-cli", "FLUSHALL"], 15_000);
    return { flushed: true };
  },

  "POST /api/live/call": callOne,
  "POST /api/live/fanout": fanout,

  "POST /api/live/probe/start": startProbe,
  "POST /api/live/probe/stop": () => { if (probe) probe.running = false; return probeState(); },
  "GET /api/live/probe": () => probeState(),

  "GET /api/live/cap/state": () => capState(),
  "POST /api/live/cap/partition": capPartition,
  "POST /api/live/cap/mode": capMode,
  "POST /api/live/cap/write": capWrite,
  "POST /api/live/cap/read": capRead,

  "POST /api/live/redis/info": redisInfo,
  "POST /api/live/redis/evict": evictExperiment,
  "POST /api/live/edge/purge": async () => {
    await compose(["exec", "-T", "edge", "sh", "-c", "find /var/cache/nginx/edge -type f -delete"], 15_000);
    return { purged: true };
  },
  "GET /api/live/network": () => network(),
};

export { LiveError };
