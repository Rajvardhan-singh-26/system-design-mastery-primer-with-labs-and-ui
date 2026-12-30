import { $, esc, busy, stat, chip, fmt } from "../lib.js";
import { LIVE, liveGuard, fmtUs } from "./common.js";

// Measured key → label and the textbook figure (µs) it's usually quoted as.
const ROWS = [
  { key: "memoryLookupNs", label: "Hash-map lookup in memory", ns: true, book: 0.1, bookText: "~100 ns (main memory reference)" },
  { key: "jsonRoundTripUs", label: "JSON encode + decode (small object)", book: 1, bookText: "~1 µs (pure CPU work)" },
  { key: "redisPingUs", label: "Redis PING (container → container)", book: 500, bookText: "~0.5 ms (same-datacenter round trip)" },
  { key: "redisGetUs", label: "Redis GET", book: 500, bookText: "~0.5 ms (network round trip + tiny lookup)" },
  { key: "postgresSelect1Us", label: "Postgres SELECT 1", book: 1000, bookText: "~1 ms (round trip + query overhead)" },
  { key: "postgresIndexedRowUs", label: "Postgres indexed row lookup (200k rows)", book: 1000, bookText: "~1 ms (index hit, data in RAM)" },
  { key: "httpToPeerUs", label: "HTTP request to another container", book: 1000, bookText: "~1 ms (HTTP + network)" },
  { key: "diskWriteFsyncUs", label: "Write 4 KB + fsync to disk", book: 5000, bookText: "~1–10 ms (SSD flush)" },
];
// Log scale from 10 ns to 100 ms.
const logPct = (us) => Math.max(1, Math.min(100, ((Math.log10(us) + 2) / 7) * 100));

async function runBench(ctx, target) {
  const r = await ctx.api("/api/live/call", { target, path: "/bench", timeoutMs: 30000 });
  if (r.status !== 200 || !r.body.results) throw new Error(r.body?.error ?? `bench failed (${r.status})`);
  const res = r.body.results;
  return Object.fromEntries(ROWS.map((row) => [row.key, row.ns ? res[row.key] / 1000 : res[row.key]]).filter(([, v]) => v !== undefined));
}

export default [
  {
    title: `${LIVE}measure real latency numbers`,
    intro: "Run a benchmark inside a real app container: memory, CPU, Redis, Postgres, the Docker network and the disk. Compare your machine with the textbook numbers.",
    goal: "Run the benchmark and read off how many sequential Redis GETs one connection can do per second.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["lb", "app1", "app2", "redis", "db"]))) return;
      const body = document.createElement("div");
      el.append(body);
      body.innerHTML = `
        <div class="actions" style="margin-top:0">
          <select data-target style="max-width:220px"><option value="app1">Run inside app1</option><option value="app2">Run inside app2</option><option value="app3">Run inside app3</option></select>
          <button class="btn" data-run>Run benchmark</button><span class="hint" data-msg style="margin:0"></span>
        </div>
        <div class="err" data-err></div>
        <div data-out></div>`;
      const err = (m) => ($("[data-err]", body).textContent = m);
      $("[data-run]", body).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        $("[data-msg]", body).textContent = "Measuring… (a few seconds)";
        try {
          const target = $("[data-target]", body).value;
          const m = await runBench(ctx, target);
          const getsPerSec = m.redisGetUs ? Math.round(1e6 / m.redisGetUs) : null;
          $("[data-out]", body).innerHTML = `
            <table style="margin-top:12px"><thead><tr><th>Operation</th><th>Measured in ${esc(target)}</th><th style="min-width:180px">Log scale (10 ns → 100 ms)</th><th>Textbook</th><th>vs textbook</th></tr></thead><tbody>
            ${ROWS.filter((row) => m[row.key] !== undefined).map((row) => {
              const us = m[row.key], ratio = us / row.book;
              return `<tr><td>${esc(row.label)}</td><td class="mono"><b>${fmtUs(us)}</b></td>
                <td><div class="bartrack"><div class="bar ${us < 10 ? "ok" : us < 2000 ? "info" : "warn"}" style="width:${logPct(us)}%"></div></div></td>
                <td class="hint" style="margin:0">${esc(row.bookText)}</td>
                <td class="mono">${ratio >= 1 ? `${fmt(ratio, 1)}× slower` : `${fmt(1 / ratio, 1)}× faster`}</td></tr>`;
            }).join("")}</tbody></table>
            ${getsPerSec ? `<div class="stats">${stat(fmtUs(m.redisGetUs), "one Redis GET")}${stat(fmt(getsPerSec), "sequential GETs / s per connection")}
              ${stat(fmt(Math.round(m.diskWriteFsyncUs ? 1e6 / m.diskWriteFsyncUs : 0)), "fsync'd writes / s (one at a time)")}${stat(fmt(Math.round(m.redisGetUs / (m.memoryLookupNs || 0.1))) + "×", "Redis GET vs memory lookup")}</div>
            <p class="hint" style="margin-top:10px">One connection doing GETs one after another is limited by the round trip: 1 s ÷ ${fmtUs(m.redisGetUs)} ≈ <b>${fmt(getsPerSec)} GETs/s</b>.
            Redis itself can do far more. To go faster you pipeline commands or use many connections in parallel, which is why "how many round trips?" is the first question in any latency estimate.
            Everything here runs on one PC, so "network" means Docker's virtual network; between real machines in a datacenter, add roughly 0.1–0.5 ms per hop.</p>` : ""}`;
          $("[data-msg]", body).textContent = "";
          if (getsPerSec) ctx.done();
        } catch (x) { err(x.message); $("[data-msg]", body).textContent = ""; }
      }));
    },
  },
  {
    title: `${LIVE}estimate, then measure`,
    intro: "Make a back-of-the-envelope guess first, then check it against a real measurement from your containers.",
    goal: "Guess how long <b>1,000 sequential Redis GETs</b> take from one app container, and land within 2× of the measured time.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["lb", "app1", "redis"]))) return;
      const body = document.createElement("div");
      el.append(body);
      body.innerHTML = `
        <p class="hint">Hint: think "one network round trip per GET". Roughly how long is one round trip between two containers on the same machine?</p>
        <div class="row"><div><label for="le-guess">Your guess (milliseconds for 1,000 GETs)</label><input id="le-guess" type="number" min="0.01" step="any" placeholder="e.g. 50"></div></div>
        <div class="actions"><button class="btn" data-check>Measure and compare</button></div>
        <div class="err" data-err></div>
        <div data-out></div>`;
      const err = (m) => ($("[data-err]", body).textContent = m);
      $("[data-check]", body).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        const guess = Number($("#le-guess", body).value);
        if (!(guess > 0)) return err("Enter a guess in milliseconds first.");
        try {
          const m = await runBench(ctx, "app1");
          const actual = (m.redisGetUs * 1000) / 1000; // µs per GET × 1000 GETs → ms
          const ratio = guess / actual;
          const close = ratio >= 0.5 && ratio <= 2;
          $("[data-out]", body).innerHTML = `
            <div class="stats">${stat(`${fmt(guess, 2)} ms`, "your guess")}${stat(`${fmt(actual, 1)} ms`, "measured (1,000 × one GET)")}${stat(`${fmt(ratio >= 1 ? ratio : 1 / ratio, 1)}×`, ratio >= 1 ? "too high" : "too low")}</div>
            <p style="margin-top:10px">${close ? chip("Within 2×: a good estimate", "ok") : chip("Not within 2×: try again", "warn")}
            One GET measured <b>${fmtUs(m.redisGetUs)}</b>, so 1,000 of them one after another take about ${fmt(actual, 1)} ms. Estimates within 2× are good enough to make design decisions.</p>`;
          if (close) ctx.done();
        } catch (x) { err(x.message); }
      }));
    },
  },
];
