import { $, esc, sleep } from "../lib.js";

const read = `
<h3>The CAP theorem</h3>
<p>A distributed data store can guarantee only two of these three at once:</p>
<dl class="terms">
  <dt>Consistency</dt><dd>Every read sees the most recent write (or gets an error).</dd>
  <dt>Availability</dt><dd>Every request gets a non-error response, though it might not contain the latest data.</dd>
  <dt>Partition tolerance</dt><dd>The system keeps working even when the network drops messages between nodes.</dd>
</dl>
<div class="callout">Networks <b>do</b> fail, so partition tolerance isn't optional. The real question is what your system does <b>during a partition</b>: refuse some requests to stay correct (<b>CP</b>), or keep answering and risk stale data (<b>AP</b>).</div>
<svg viewBox="0 0 520 170" role="img" aria-label="Two groups of nodes separated by a broken link. Left side has 2 nodes, right side has 1 node.">
  <g font-size="12" fill="currentColor" text-anchor="middle">
    <circle cx="80" cy="70" r="26" fill="none" stroke="currentColor"/><text x="80" y="74">A</text>
    <circle cx="170" cy="70" r="26" fill="none" stroke="currentColor"/><text x="170" y="74">B</text>
    <circle cx="380" cy="70" r="26" fill="none" stroke="currentColor"/><text x="380" y="74">C</text>
    <path d="M106 70h38" stroke="currentColor"/>
    <path d="M196 70h60M300 70h54" stroke="currentColor" stroke-dasharray="5 4"/>
    <path d="M268 50l20 40M288 50l-20 40" stroke="var(--bad)" stroke-width="3"/>
    <text x="125" y="125">majority side (2 of 3)</text>
    <text x="380" y="125">minority side (1 of 3)</text>
    <text x="278" y="30" fill="var(--bad)">partition</text>
    <text x="125" y="150" fill="var(--ok)">CP: keeps serving · AP: keeps serving</text>
    <text x="380" y="150" fill="var(--warn)">CP: rejects · AP: serves stale</text>
  </g>
</svg>
<ul>
  <li><b>CP (consistency + partition tolerance):</b> a node that can't confirm it has the latest data returns an error or times out. Good for bank balances, inventory counts and locks.</li>
  <li><b>AP (availability + partition tolerance):</b> every node keeps answering with what it has, and the copies converge after the network heals. Good for social feeds, view counters and shopping carts.</li>
</ul>
<div class="analogy">Two bank branches lose their phone line. A CP bank tells customers "come back later". An AP bank lets both branches keep taking withdrawals and reconciles tomorrow, accepting it might pay out the same money twice.</div>

<h3>Consistency patterns</h3>
<ul>
  <li><b>Weak:</b> after a write, reads may or may not see it. Best effort, as in live video or game state, where an old value is simply skipped.</li>
  <li><b>Eventual:</b> reads will see the write <i>eventually</i>, typically within milliseconds, because data replicates asynchronously. Used by DNS and email.</li>
  <li><b>Strong:</b> after a write, every read sees it. Data replicates synchronously. Used by RDBMS transactions and file systems.</li>
</ul>

<h3>Availability patterns</h3>
<ul>
  <li><b>Fail-over, active-passive:</b> a standby takes over when it stops receiving the active node's heartbeat. Downtime is roughly the detection time.</li>
  <li><b>Fail-over, active-active:</b> both nodes serve traffic and share the load. If one dies, the other carries it all.</li>
  <li><b>Replication:</b> several copies of the data (covered in the Databases lesson).</li>
</ul>
<p>A tunable middle ground is <b>quorum</b>: with N replicas, write to W and read from R. If <code>W + R &gt; N</code>, every read set overlaps every write set, so reads see the latest write. The second lab runs this from the repo's <code>consistency/</code> module.</p>
<div class="pitfall">Fail-over can lose data. If the active node dies before replicating its last writes to the passive node, those writes are gone.</div>
`;

// ── Lab 1: partition simulator (client-side) ─────────────────────────
function mountPartition(el, ctx) {
  el.innerHTML = `
  <style>
    .lab-cap .cluster { display:grid; grid-template-columns:1fr 1fr 40px 1fr; gap:10px; align-items:center; padding:14px; }
    .lab-cap .wall { height:100%; min-height:90px; display:grid; place-items:center; border-left:3px dashed transparent; transition:border-color .2s; }
    .lab-cap .wall.on { border-color:var(--bad); }
    .lab-cap .wall span { font-size:20px; }
    .lab-cap .node b { display:block; font:500 18px var(--mono); }
    .lab-cap .node small { color:var(--muted); font:11px var(--mono); }
    .lab-cap .clients { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:12px; }
    .lab-cap .seg { display:inline-flex; border:1px solid var(--line); border-radius:6px; overflow:hidden; }
    .lab-cap .seg button { border:0; background:transparent; color:var(--ink); padding:6px 12px; font:500 13px var(--sans); cursor:pointer; }
    .lab-cap .seg button.on { background:var(--accent); color:#fff; }
    .lab-cap .flags { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
  </style>
  <div class="lab-cap">
    <div class="actions" style="margin-top:0">
      <span class="seg" data-mode><button data-m="CP" class="on">CP mode</button><button data-m="AP">AP mode</button></span>
      <button class="btn" data-part>✂ Cut network</button>
      <button class="btn ghost small" data-reset>Reset</button>
    </div>
    <div class="stage" style="margin-top:12px;min-height:0">
      <div class="cluster">
        <div class="node" data-n="0"></div><div class="node" data-n="1"></div>
        <div class="wall" data-wall><span></span></div>
        <div class="node" data-n="2"></div>
      </div>
    </div>
    <div class="clients">
      <div class="card" style="padding:12px"><b>Client Left</b> <span class="hint">talks to node A</span>
        <div class="row" style="margin-top:6px"><input data-val="0" value="100" aria-label="value to write from left" class="mono"></div>
        <div class="actions" style="margin-top:8px"><button class="btn small" data-w="0">Write</button><button class="btn ghost small" data-r="0">Read</button></div></div>
      <div class="card" style="padding:12px;margin-top:0"><b>Client Right</b> <span class="hint">talks to node C</span>
        <div class="row" style="margin-top:6px"><input data-val="2" value="250" aria-label="value to write from right" class="mono"></div>
        <div class="actions" style="margin-top:8px"><button class="btn small" data-w="2">Write</button><button class="btn ghost small" data-r="2">Read</button></div></div>
    </div>
    <div class="flags" data-flags></div>
    <div class="log" style="margin-top:10px" data-log></div>
  </div>`;

  const names = ["A", "B", "C"];
  let mode = "CP", partitioned = false, clock = 0, nodes, latest, seen;
  const reset = () => {
    nodes = names.map(() => ({ value: "0", ts: 0 }));
    latest = { value: "0", ts: 0 };
    seen = { stale: false, rejected: false };
    $("[data-log]", el).innerHTML = "";
  };
  // Side of each node: A and B are the majority; C is alone when partitioned.
  const side = (i) => (partitioned ? (i === 2 ? "minority" : "majority") : "all");
  const reachable = (i) => names.map((_, j) => j).filter((j) => side(j) === side(i));

  function log(msg, kind = "") {
    const line = document.createElement("div");
    line.innerHTML = `<span class="chip ${kind}">${esc(mode)}</span> ${msg}`;
    $("[data-log]", el).prepend(line);
  }
  function render(hl = []) {
    nodes.forEach((n, i) => {
      const box = $(`[data-n="${i}"]`, el);
      box.className = `node ${hl.includes(i) ? "hot" : ""} ${n.ts === latest.ts ? "ok" : ""}`;
      box.innerHTML = `<small>node ${names[i]}</small><b>${esc(n.value)}</b><small>${n.ts === latest.ts ? "latest" : "stale"}</small>`;
    });
    $("[data-wall]", el).classList.toggle("on", partitioned);
    $("[data-wall] span", el).textContent = partitioned ? "✂" : "";
    $("[data-part]", el).textContent = partitioned ? "🔗 Heal network" : "✂ Cut network";
    $$("[data-m]").forEach((b) => b.classList.toggle("on", b.dataset.m === mode));
    $("[data-flags]", el).innerHTML =
      `<span class="chip ${seen.stale ? "ok" : ""}">${seen.stale ? "✓" : "○"} stale read seen (AP)</span>`
      + `<span class="chip ${seen.rejected ? "ok" : ""}">${seen.rejected ? "✓" : "○"} rejected write seen (CP)</span>`;
    if (seen.stale && seen.rejected) ctx.done();
  }
  const $$ = (s) => [...el.querySelectorAll(s)];

  function write(i) {
    const value = $(`[data-val="${i}"]`, el).value.trim() || "?";
    const group = reachable(i);
    if (mode === "CP" && group.length < 2) {
      seen.rejected = true;
      log(`Write <b>${esc(value)}</b> via ${names[i]} <b>rejected</b>: only ${group.length}/3 nodes reachable, no majority. Correctness kept, availability lost.`, "bad");
      return render([i]);
    }
    const ts = ++clock;
    group.forEach((j) => (nodes[j] = { value, ts }));
    if (ts > latest.ts) latest = { value, ts };
    log(`Write <b>${esc(value)}</b> via ${names[i]} accepted on ${group.map((j) => names[j]).join(", ")}${partitioned ? " (the other side can't hear it)" : ""}.`, "ok");
    render(group);
  }
  function readAt(i) {
    const group = reachable(i);
    if (mode === "CP" && group.length < 2) {
      log(`Read via ${names[i]} <b>rejected</b>: it can't confirm it has the latest value.`, "bad");
      return render([i]);
    }
    // CP reads from the majority (newest it can see); AP answers from the local node.
    const src = mode === "CP" ? group.reduce((b, j) => (nodes[j].ts > nodes[b].ts ? j : b), group[0]) : i;
    const n = nodes[src];
    const stale = n.ts < latest.ts;
    if (stale && mode === "AP") seen.stale = true;
    log(`Read via ${names[i]} → <b>${esc(n.value)}</b> ${stale ? `<span class="chip warn">stale: latest is ${esc(latest.value)}</span>` : '<span class="chip ok">latest</span>'}`, stale ? "warn" : "ok");
    render([src]);
  }
  async function heal() {
    partitioned = false;
    render();
    log("Network healed. Replicas exchange versions and the newest timestamp wins (last-write-wins)…", "info");
    await sleep(700);
    const newest = nodes.reduce((b, n) => (n.ts > b.ts ? n : b), nodes[0]);
    const conflict = new Set(nodes.map((n) => n.value)).size > 1;
    nodes = nodes.map(() => ({ ...newest }));
    log(`Converged on <b>${esc(newest.value)}</b>.${conflict && mode === "AP" ? " Writes on the other side were overwritten. That's the cost of AP." : ""}`, "ok");
    render([0, 1, 2]);
  }

  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.m) { mode = b.dataset.m; log(`Switched to ${mode}.`, "info"); return render(); }
    if (b.dataset.part !== undefined) {
      if (partitioned) return heal();
      partitioned = true; log("Network cut: {A, B} can't talk to {C}.", "bad"); return render();
    }
    if (b.dataset.reset !== undefined) { partitioned = false; mode = "CP"; reset(); return render(); }
    if (b.dataset.w !== undefined) return write(+b.dataset.w);
    if (b.dataset.r !== undefined) return readAt(+b.dataset.r);
  });
  reset();
  render();
  log("Try: cut the network, write from Left, read from Right. Then switch modes and repeat.", "info");
}

// ── Lab 2: quorum store backed by consistency/src/quorum.ts ───────────
function mountQuorum(el, ctx) {
  el.innerHTML = `
  <style>
    .lab-qr .replicas { display:flex; gap:10px; flex-wrap:wrap; margin-top:12px; }
    .lab-qr .replica { flex:1; min-width:96px; text-align:left; }
    .lab-qr .replica .name { font:500 12px var(--mono); color:var(--muted); display:flex; justify-content:space-between; align-items:center; }
    .lab-qr .replica .val { font:500 13px var(--mono); margin-top:6px; min-height:2.6em; }
    .lab-qr .replica label { margin:0; text-transform:none; display:flex; gap:4px; align-items:center; }
  </style>
  <div class="lab-qr">
    <div class="row">
      <div><label for="qr-n">N (replicas)</label><input id="qr-n" type="number" value="3" min="1" max="9"></div>
      <div><label for="qr-w">W (write acks)</label><input id="qr-w" type="number" value="2" min="1" max="9"></div>
      <div><label for="qr-r">R (read from)</label><input id="qr-r" type="number" value="2" min="1" max="9"></div>
    </div>
    <div class="actions"><button class="btn ghost" data-apply>Apply N / W / R</button><span class="hint" style="margin:0">Writes go to the <b>first</b> W live replicas; reads come from the <b>last</b> R.</span></div>
    <div class="err" data-err></div>
    <div class="replicas" data-replicas></div>
    <div class="row" style="margin-top:6px">
      <div><label for="qr-key">Key</label><input id="qr-key" value="balance" class="mono"></div>
      <div><label for="qr-val">Value</label><input id="qr-val" value="100" class="mono"></div>
    </div>
    <div class="actions"><button class="btn" data-write>Write</button><button class="btn" data-read>Read</button></div>
    <div style="margin-top:10px" data-out></div>
    <div class="actions" data-flags></div>
  </div>`;
  let down = new Set();
  const flags = { latestWithDown: false, rejectedConfig: false };
  let lastWritten = null;

  function renderFlags() {
    $("[data-flags]", el).innerHTML =
      `<span class="chip ${flags.latestWithDown ? "ok" : ""}">${flags.latestWithDown ? "✓" : "○"} read the latest value with a node down</span>`
      + `<span class="chip ${flags.rejectedConfig ? "ok" : ""}">${flags.rejectedConfig ? "✓" : "○"} saw W + R ≤ N rejected</span>`;
    if (flags.latestWithDown && flags.rejectedConfig) ctx.done();
  }
  function render(s, hl = {}) {
    $("#qr-n", el).value = s.n; $("#qr-w", el).value = s.w; $("#qr-r", el).value = s.r;
    $("[data-err]", el).textContent = s.error || "";
    const key = $("#qr-key", el).value;
    $("[data-replicas]", el).innerHTML = s.error ? "" : s.replicas.map((m, i) => {
      const v = m[key];
      const cls = ["node", "replica", down.has(i) && "down", hl.consulted?.includes(i) && "hot", hl.wrote?.includes(i) && "ok"].filter(Boolean).join(" ");
      return `<div class="${cls}"><div class="name">node ${i}<label>down <input type="checkbox" data-down="${i}" ${down.has(i) ? "checked" : ""}></label></div>
        <div class="val">${v ? `${esc(v.value)}<br><span style="color:var(--muted);font-size:11px">v${v.version}</span>` : '<span style="color:var(--muted)">-</span>'}</div></div>`;
    }).join("");
    renderFlags();
  }
  const out = (h) => ($("[data-out]", el).innerHTML = h);
  const refresh = () => ctx.api("/api/consistency/quorum").then((s) => render(s));

  el.addEventListener("change", async (e) => {
    const i = e.target.dataset.down;
    if (i === undefined) return;
    e.target.checked ? down.add(+i) : down.delete(+i);
    refresh();
  });
  $("#qr-key", el).addEventListener("input", refresh);
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    try {
      if (b.dataset.apply !== undefined) {
        down = new Set(); out("");
        const s = await ctx.api("/api/consistency/quorum/config", { n: +$("#qr-n", el).value, w: +$("#qr-w", el).value, r: +$("#qr-r", el).value });
        if (s.error) { flags.rejectedConfig = true; out(`<span class="chip bad">rejected</span> W + R must be greater than N, or a read could miss the latest write entirely.`); }
        render(s);
      }
      if (b.dataset.write !== undefined) {
        const r = await ctx.api("/api/consistency/quorum/write", { key: $("#qr-key", el).value, value: $("#qr-val", el).value, down: [...down] });
        const wrote = r.ok ? r.replicas.map((m, i) => (m[r.key]?.version === r.version ? i : -1)).filter((i) => i >= 0) : [];
        if (r.ok) lastWritten = { key: r.key, value: $("#qr-val", el).value };
        out(r.ok ? `<span class="chip ok">write v${r.version} acknowledged by ${wrote.length}/${r.w}</span> on nodes ${wrote.join(", ")}`
          : `<span class="chip bad">${esc(r.failure)}</span> Too many nodes are down to collect W acknowledgements.`);
        render(r, { wrote });
      }
      if (b.dataset.read !== undefined) {
        const r = await ctx.api("/api/consistency/quorum/read", { key: $("#qr-key", el).value, down: [...down] });
        const isLatest = lastWritten && lastWritten.key === r.key && r.value === lastWritten.value;
        if (isLatest && down.size > 0) flags.latestWithDown = true;
        out(`Read <code>${esc(r.key)}</code> → <b class="mono">${r.value === null ? "null" : esc(r.value)}</b> from nodes ${r.consulted.join(", ") || "none"}
          ${isLatest ? '<span class="chip ok">latest write</span>' : ""}`);
        render(r, { consulted: r.consulted });
      }
    } catch (err) { out(`<span class="chip bad">${esc(err.message)}</span>`); }
  });
  refresh().catch((err) => out(`<span class="chip bad">server unavailable: ${esc(err.message)}</span>`));
}

export default {
  id: "cap",
  section: "Foundations",
  title: "CAP & consistency",
  emoji: "⚖️",
  minutes: 15,
  summary: "When the network splits, choose between correct answers and any answer. Then tune the middle ground with quorums.",
  primer: "cap-theorem",
  read,
  labs: [
    {
      title: "Partition simulator",
      intro: "Three replicas, two clients. Cut the network between {A, B} and {C}, then see how CP and AP systems behave on each side.",
      goal: "See a <b>stale read in AP</b> mode and a <b>rejected write in CP</b> mode.",
      mount: mountPartition,
    },
    {
      title: "Quorum store (real code)",
      intro: "Runs <code>QuorumStore</code> from <code>consistency/src/quorum.ts</code> on the server. Tick replicas to take them down.",
      goal: "Read back your latest write while a node is down, and try a config where W + R ≤ N.",
      mount: mountQuorum,
    },
  ],
  quiz: [
    {
      q: "Why is \"pick CA\" not a real option for a distributed system?",
      options: ["CA databases are too expensive", "Network partitions will happen, so you must tolerate them; the real choice is C or A during one", "C and A are the same thing", "CAP only applies to NoSQL"],
      answer: 1,
      why: "You can't opt out of network failures. When one happens, you either refuse requests (CP) or serve possibly stale data (AP).",
    },
    {
      q: "During a partition, a CP system's minority-side node receives a write. What does it do?",
      options: ["Accept it and sync later", "Reject it or time out", "Forward it to DNS", "Accept it and drop older writes"],
      answer: 1,
      why: "It can't reach a majority to guarantee consistency, so it gives up availability for that request.",
    },
    {
      q: "Which is the best fit for AP with eventual consistency?",
      options: ["Bank account balance", "Seat booking for a flight", "A post's like counter", "Distributed lock"],
      answer: 2,
      why: "A like count that's a few seconds stale harms no one. Money, seats and locks need correctness.",
    },
    {
      q: "With N = 5 replicas, which setting guarantees reads see the latest acknowledged write?",
      options: ["W = 2, R = 2", "W = 3, R = 2", "W = 3, R = 3", "W = 1, R = 4"],
      answer: 2,
      why: "You need W + R > N. 3 + 3 = 6 > 5. The others sum to 4 or 5, which isn't enough.",
    },
    {
      q: "DNS and email use which consistency pattern?",
      options: ["Strong", "Weak", "Eventual", "Linearizable"],
      answer: 2,
      why: "Updates propagate asynchronously and every copy catches up eventually. A DNS change can take a while to reach every resolver.",
    },
    {
      q: "What's a risk of active-passive fail-over?",
      options: ["Both nodes serve traffic at once", "Writes not yet replicated to the passive node can be lost when the active one dies", "It can't detect failures", "It needs W + R > N"],
      answer: 1,
      why: "If replication lags, the passive node takes over without the newest writes.",
    },
  ],
};
