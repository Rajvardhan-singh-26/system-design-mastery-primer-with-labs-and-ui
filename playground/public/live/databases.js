import { $, esc, busy, stat, chip, slider, wireSliders, fmt } from "../lib.js";
import { LIVE, liveGuard } from "./common.js";

const NEEDED = ["lb", "app1", "app2", "app3", "db"];
const CREDS = `Want to poke at it yourself? The Postgres credentials are in <code>playground/infra/.env</code>
  (defaults: user <code>lab</code>, password <code>lab_password</code>, database <code>lab</code>, port <code>5432</code>).
  Connect with <code>psql -h localhost -U lab -d lab</code> or DBeaver/pgAdmin.`;

export default [
  {
    title: LIVE + "Index vs full scan (real Postgres, 200k rows)",
    intro: "Two copies of the same 200,000-row <code>users</code> table: one with an index on <code>email</code>, one without. Postgres runs <code>EXPLAIN ANALYZE</code> and reports the plan it chose and how long it really took.",
    goal: "Run the same lookup on both tables and see the <b>Index Scan</b> win by at least 10×.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, NEEDED))) return;
      const last = {};
      const ui = document.createElement("div");
      ui.innerHTML = `
        <label for="lx-email">Email to find</label>
        <input id="lx-email" class="mono" value="user199999@example.com">
        <p class="hint" style="margin-top:4px">Emails go from <code>user1@example.com</code> to <code>user200000@example.com</code>. Try one that doesn't exist too.</p>
        <div class="actions"><button class="btn" data-run>Run on both tables</button><span data-goal></span></div>
        <div class="err" data-err></div>
        <div data-out></div>
        <p class="hint" style="margin-top:10px">${CREDS} Then try <code>EXPLAIN ANALYZE SELECT * FROM users_noidx WHERE email = 'user5@example.com';</code></p>`;
      el.append(ui);
      const err = (m) => ($("[data-err]", ui).textContent = m);
      const goal = (done) => {
        $("[data-goal]", ui).innerHTML = chip(`index ≥10× faster ${done ? "✓" : ""}`, done ? "ok" : "");
        if (done) ctx.done();
      };
      goal(false);
      $("[data-run]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        const email = encodeURIComponent($("#lx-email", ui).value.trim() || "user1@example.com");
        try {
          const [a, b] = await Promise.all(["noidx", "idx"].map((t) => ctx.api("/api/live/call", { path: `/db/explain?table=${t}&email=${email}` })));
          for (const r of [a, b]) if (r.status !== 200) throw new Error(r.body?.error ?? `HTTP ${r.status}`);
          last.noidx = a.body; last.idx = b.body;
          const ratio = b.body.executionMs > 0 ? a.body.executionMs / b.body.executionMs : 0;
          const card = (r, label) => `<div class="card" style="margin:0">
            <h3>${label} <span class="mono hint">${esc(r.table)}</span></h3>
            <div class="stats">${stat(r.node, "plan Postgres chose")}${stat(fmt(r.executionMs, 3) + " ms", "execution time")}${stat(r.rowsFound, "rows found")}</div></div>`;
          $("[data-out]", ui).innerHTML = `<div class="grid2" style="margin-top:12px">${card(a.body, "Without index")}${card(b.body, "With index")}</div>
            <p style="margin-top:12px">The index lookup was <b>${fmt(ratio, 0)}×</b> faster. A <b>Seq Scan</b> reads every one of the 200,000 rows; an <b>Index Scan</b> walks a B-tree straight to the match (about 18 steps for 200k keys).
            ${a.body.rowsFound === 0 ? "Even when nothing matches, the scan still had to read every row to be sure." : ""}</p>`;
          goal(a.body.node === "Seq Scan" && b.body.node.includes("Index") && ratio >= 10);
        } catch (x) { err(x.message); }
      }));
    },
  },

  {
    title: LIVE + "Lost updates vs transactions",
    intro: "Many requests add 1 to the same counter at once, spread across all 3 app containers. <b>unsafe</b> reads the value, waits 10 ms, then writes value+1, so concurrent requests overwrite each other. <b>atomic</b> lets Postgres do <code>value = value + 1</code>. <b>locked</b> uses a transaction with <code>SELECT … FOR UPDATE</code>.",
    goal: "See lost updates with <b>unsafe</b>, then get exactly N with <b>atomic</b> or <b>locked</b>.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, NEEDED))) return;
      const seen = { lost: false, exact: false };
      const runs = [];
      const ui = document.createElement("div");
      ui.innerHTML = `
        <div class="row">
          <div><label for="lu-mode">Mode</label><select id="lu-mode"><option value="unsafe">unsafe: read, then write</option><option value="atomic">atomic: UPDATE … value + 1</option><option value="locked">locked: transaction + FOR UPDATE</option></select></div>
          <div>${slider("lu-n", "Increments (N)", { min: 10, max: 300, step: 10, value: 100 })}</div>
          <div>${slider("lu-c", "At the same time", { min: 1, max: 50, value: 20 })}</div>
        </div>
        <div class="actions"><button class="btn" data-run>Reset counter and run</button><span data-goal></span></div>
        <div class="err" data-err></div>
        <table style="margin-top:10px"><thead><tr><th>Mode</th><th>Increments sent</th><th>Final counter</th><th>Lost updates</th><th>Time</th></tr></thead><tbody data-rows></tbody></table>
        <p class="hint" style="margin-top:8px">${CREDS} The counter lives in the <code>counters</code> table.</p>`;
      el.append(ui);
      wireSliders(ui);
      const err = (m) => ($("[data-err]", ui).textContent = m);
      const goal = () => {
        $("[data-goal]", ui).innerHTML = chip(`lost updates seen ${seen.lost ? "✓" : ""}`, seen.lost ? "ok" : "") + chip(`exactly N with protection ${seen.exact ? "✓" : ""}`, seen.exact ? "ok" : "");
        if (seen.lost && seen.exact) ctx.done();
      };
      const render = () => {
        $("[data-rows]", ui).innerHTML = runs.length ? runs.map((r) => `<tr><td class="mono"><b>${esc(r.mode)}</b></td><td>${r.n}</td><td class="mono">${r.value}</td>
          <td>${r.n - r.value > 0 ? chip(`${r.n - r.value} lost`, "bad") : chip("none", "ok")}</td><td class="mono">${fmt(r.ms)} ms</td></tr>`).join("")
          : `<tr><td colspan="5" class="empty">No runs yet.</td></tr>`;
      };
      render();
      goal();
      $("[data-run]", ui).addEventListener("click", (e) => busy(e.target, async () => {
        err("");
        const mode = $("#lu-mode", ui).value, n = +$("#lu-n", ui).value, concurrency = +$("#lu-c", ui).value;
        try {
          await ctx.api("/api/live/call", { method: "POST", path: "/db/counter/reset" });
          const f = await ctx.api("/api/live/fanout", { method: "POST", path: `/db/counter/inc?mode=${mode}`, n, concurrency, timeoutMs: 20000 });
          const c = await ctx.api("/api/live/call", { path: "/db/counter" });
          if (c.status !== 200) throw new Error(c.body?.error ?? `HTTP ${c.status}`);
          const value = c.body.value;
          runs.unshift({ mode, n, value, ms: f.totalMs, errors: f.errors });
          render();
          if (f.errors) err(`${f.errors} requests failed: ${esc(String(f.samples.find((s) => s.s >= 500 || s.s === 0)?.body?.error ?? ""))}`);
          if (mode === "unsafe" && value < n) seen.lost = true;
          if (mode !== "unsafe" && value === n && !f.errors) seen.exact = true;
          goal();
        } catch (x) { err(x.message); }
      }));
    },
  },
];
