# Live (Docker) labs

`live/<lesson-id>.js` default-exports an **array of labs** (same lab contract as `lessons/README.md`).
`app.js` appends them after the lesson's own labs. Start every lab title with `LIVE` from `common.js`
("🐳 Live: …"), and begin `mount` with:

```js
const slot = document.createElement("div"); el.append(slot);
if (!(await liveGuard(slot, ctx, ["lb", "app1", "app2", "app3", "redis", "db"]))) return;
```

(`mount` may be async. Render the lab UI after the guard resolves.)

All endpoints are on the playground server (`ctx.api(path, body)`); they talk to real containers.

## Generic calls into the containers
- `POST /api/live/call {target, path, method?, timeoutMs?}` → `{status, ms, body, server, headers:{cache, location, source, cacheControl, upstream}}`
  - `target`: `"lb"` (Nginx, round-robin by default), `"edge"` (Nginx CDN cache in front of lb), or `"app1"|"app2"|"app3"` (one container directly).
  - Redirects are not followed (`/s/<code>` returns 302 + `headers.location`).
- `POST /api/live/fanout {target, path, method?, n, concurrency, spacingMs?, timeoutMs?}` → summary
  `{n, byServer, byStatus, byCache, errors, p50, p90, p99, avg, rps, totalMs, samples:[{s, srv, ms, cache, body}]}` (first 200 samples).

### Container paths (allow-listed)
| Path | What it does |
|---|---|
| `GET /hello?work=ms` | sleeps `work` ms (I/O-like work) |
| `GET /cpu?ms=n` | busy-loops n ms (CPU-bound; one JS thread per container, so requests queue) |
| `GET /product/:id?cache=0/1&ttl=&sf=0/1` | cache-aside: Redis then Postgres (~80 ms) |
| `GET /asset/:name?ttl=s&v=` | slow CDN origin (250 ms), sends `Cache-Control: max-age=ttl` |
| `GET /bench` | measured latencies (µs/ns): memoryLookupNs, jsonRoundTripUs, redisPingUs, redisGetUs, postgresSelect1Us, postgresIndexedRowUs, httpToPeerUs, diskWriteFsyncUs |
| `GET /dns` | container's resolver (127.0.0.11) and timed lookups of every service name (+ one that fails) |
| `GET /db/explain?table=idx\|noidx&email=` | EXPLAIN ANALYZE on 200k users, with/without index → `{node, executionMs, planningMs, rowsFound}` |
| `POST /db/counter/reset`, `POST /db/counter/inc?mode=unsafe\|atomic\|locked`, `GET /db/counter` | lost-update demo |
| `POST /queue/produce?n=&ms=&dup=0..1&max=` | push jobs to a Redis list (`max` = back-pressure cap; excess rejected) |
| `GET /queue/stats`, `POST /queue/reset` | `{depth, processed, duplicates, sideEffects}` (global) |
| `POST /queue/config?workers=&jobMs=&idempotent=0/1` | per container (use target app1..3); `GET /stats` → `queue:{workers, busy, idempotent, processed…}` |
| `GET /limited?client=&limit=&window=s&mode=redis\|local` | fixed-window rate limit; 429 when over. `redis` = shared, `local` = per container |
| `GET /flaky?p=0..1` | fails with 500 at probability p |
| `GET /page?mode=chatty\|bff&calls=&ms=` | container calls other containers sequentially vs in parallel → `{totalMs, calls:[{to, ms}]}` |
| `POST /bulkhead?mode=shared\|isolated&pool=`, `GET /export` (1.5 s), `GET /login` (20 ms) | per container |
| `POST /urls?url=`, `GET /urls/recent`, `GET /s/:code` | real shortener: Postgres id → base62, Redis cache, 302 |
| `GET /stats`, `POST /chaos?delay=ms&fail=0/1` | per container |

## Other live endpoints
- `GET /api/live/status` → `{docker, containers:[{service, state, status}], algorithm, weights, ports}`; services: lb, edge, app1-3, redis, redis-replica, db.
- `POST /api/live/container {service, action: stop|start|pause|unpause|restart}`
- `POST /api/live/chaos {service: app1..3, delayMs?, fail?}` → per-app stats
- `GET /api/live/stats` → per-app `/stats`
- `POST /api/live/lb {algorithm: round_robin|least_conn|ip_hash|random, weights?}`
- `POST /api/live/burst {n, concurrency, path: "hello"|"cpu", work?, cpuMs?}` → summary + `sequence` (servers in order)
- `POST /api/live/product {id, n, cache, ttl, singleFlight}`, `POST /api/live/cache/flush`
- Uptime probe: `POST /api/live/probe/start {seconds, intervalMs, target: lb|app1..3}`, `GET /api/live/probe` → `{probe:{running, samples:[{t, ok, status, server, ms}], total, ok, availability}}`, `POST /api/live/probe/stop`
- CAP (Redis primary `redis` + replica `redis-replica`): `GET /api/live/cap/state`, `POST /api/live/cap/mode {mode: ap|cp}`,
  `POST /api/live/cap/partition {on}`, `POST /api/live/cap/write {key, value}` → `{ok, reply}` (CP + partition → `NOREPLICAS`), `POST /api/live/cap/read {node: primary|replica, key}`.
  In CP mode a write is refused once the replica has been silent > 3 s.
- `POST /api/live/redis/evict {policy, maxmemoryMb, hotKeys, coldKeys, valueBytes}` → `{evicted, oomErrors, hotAlive, keysNow, hits, misses, usedMemory}` (takes ~10 s; resets Redis afterwards)
- `POST /api/live/redis/info {node: primary|replica}`
- `POST /api/live/edge/purge` (empty the edge cache), `GET /api/live/network` → container IPs on `sdlab_default`
