import { $, esc, stat, chip, slider, wireSliders, fmt } from "../lib.js";

// FNV-1a → [0, 1)
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0) / 4294967296;
}
const COLORS = ["#c2410c", "#15803d", "#1d4ed8", "#a16207", "#9333ea", "#0e7490", "#be185d", "#4d7c0f"];

// ── Lab 1: consistent hashing ring ─────────────────────────────────────────
function mountRing(el, ctx) {
  const KEY_COUNT = 300;
  const keys = Array.from({ length: KEY_COUNT }, (_, i) => ({ id: `user:${i}`, pos: hash(`user:${i}`), h: Math.floor(hash(`k${i}`) * 1e9) }));
  let nodes = ["N1", "N2", "N3"];
  let nextId = 4;
  let prev = null;     // { ring: owners[], mod: owners[] } before the last change
  let moved = null;    // Set of key indexes moved by the ring after the last change
  let lastChange = null;

  el.innerHTML = `
    <style>
      .lab-ring .wrap { display: grid; grid-template-columns: minmax(240px, 340px) 1fr; gap: 16px; align-items: start; }
      .lab-ring svg { width: 100%; height: auto; }
      .lab-ring .legend span { display: inline-flex; align-items: center; gap: 4px; margin: 2px 8px 2px 0; font-size: 13px; }
      .lab-ring .legend i { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
      @media (max-width: 640px) { .lab-ring .wrap { grid-template-columns: 1fr; } }
    </style>
    <div class="lab-ring">
      <div class="wrap">
        <div class="stage" style="padding:8px"><svg viewBox="0 0 320 320" id="ring-svg" role="img" aria-label="Hash ring with nodes and keys"></svg></div>
        <div>
          ${slider("ring-v", "Virtual nodes per server", { min: 1, max: 50, value: 1 })}
          <div class="actions">
            <button class="btn" id="ring-add">+ Add server</button>
            <button class="btn ghost" id="ring-remove">− Remove last server</button>
          </div>
          <div class="legend" id="ring-legend" style="margin-top:10px"></div>
          <div class="stats" id="ring-stats"></div>
          <p class="hint" id="ring-verdict" style="margin-top:10px"></p>
        </div>
      </div>
    </div>`;
  wireSliders(el);

  const vnodes = () => Number($("#ring-v", el).value);
  function ringPoints() {
    const pts = [];
    nodes.forEach((n) => { for (let v = 0; v < vnodes(); v++) pts.push({ node: n, pos: hash(`${n}#${v}`) }); });
    return pts.sort((a, b) => a.pos - b.pos);
  }
  function ownersRing(pts) {
    return keys.map((k) => (pts.find((p) => p.pos >= k.pos) ?? pts[0]).node);
  }
  const ownersMod = () => keys.map((k) => nodes[k.h % nodes.length]);

  function change(fn, label) {
    const before = { ring: ownersRing(ringPoints()), mod: ownersMod() };
    fn();
    const after = { ring: ownersRing(ringPoints()), mod: ownersMod() };
    moved = new Set(keys.map((_, i) => i).filter((i) => before.ring[i] !== after.ring[i]));
    const modMoved = keys.filter((_, i) => before.mod[i] !== after.mod[i]).length;
    lastChange = { label, ring: moved.size / KEY_COUNT, mod: modMoved / KEY_COUNT, n: nodes.length };
    prev = before;
    render();
  }

  function render() {
    const pts = ringPoints();
    const owners = ownersRing(pts);
    const color = (n) => COLORS[(Number(n.slice(1)) - 1) % COLORS.length];
    const cx = 160, cy = 160, R = 125;
    const at = (pos, r) => [cx + r * Math.sin(pos * 2 * Math.PI), cy - r * Math.cos(pos * 2 * Math.PI)];
    $("#ring-svg", el).innerHTML = `
      <circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="var(--line)" stroke-width="10"/>
      ${keys.map((k, i) => { const [x, y] = at(k.pos, R); const m = moved?.has(i);
        return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${m ? 4 : 2.6}" fill="${color(owners[i])}" ${m ? 'stroke="var(--ink)" stroke-width="1.2"' : ""}/>`; }).join("")}
      ${pts.map((p) => { const [x, y] = at(p.pos, R + 16); const [x2, y2] = at(p.pos, R - 8);
        return `<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color(p.node)}" stroke-width="${vnodes() > 10 ? 1.5 : 3}"/>
          ${vnodes() <= 3 ? `<text x="${at(p.pos, R + 26)[0].toFixed(1)}" y="${(at(p.pos, R + 26)[1] + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-family="var(--mono)" fill="${color(p.node)}">${p.node}</text>` : ""}`; }).join("")}
      <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="12" fill="var(--muted)" font-family="var(--sans)">${KEY_COUNT} keys</text>
      <text x="${cx}" y="${cy + 12}" text-anchor="middle" font-size="12" fill="var(--muted)" font-family="var(--sans)">${nodes.length} servers × ${vnodes()} vnodes</text>`;

    const counts = Object.fromEntries(nodes.map((n) => [n, 0]));
    owners.forEach((o) => counts[o]++);
    $("#ring-legend", el).innerHTML = nodes.map((n) => `<span><i style="background:${color(n)}"></i>${n}: ${counts[n]} keys</span>`).join("");
    const vals = Object.values(counts), ideal = KEY_COUNT / nodes.length;
    const spread = Math.max(...vals) / ideal;
    $("#ring-stats", el).innerHTML =
      (lastChange ? stat(`${fmt(lastChange.ring * 100)}%`, "keys moved · consistent hashing") + stat(`${fmt(lastChange.mod * 100)}%`, "keys moved · hash % N") : "")
      + stat(`${fmt(spread, 2)}×`, "busiest server vs fair share");
    const v = $("#ring-verdict", el);
    if (!lastChange) v.innerHTML = "Add a server and compare how many keys have to move under each scheme. Moved keys get a dark outline.";
    else {
      const ideal = lastChange.label === "add" ? 1 / lastChange.n : null;
      v.innerHTML = `${lastChange.label === "add" ? "Added" : "Removed"} a server: consistent hashing moved ${fmt(lastChange.ring * 100)}% of keys${ideal ? ` (ideal ≈ 1/${lastChange.n} = ${fmt(ideal * 100)}%)` : ""};
        <code>hash % N</code> moved ${fmt(lastChange.mod * 100)}%. ${spread > 1.5 ? "The load is lopsided: raise the virtual nodes to even it out." : ""}`;
      if (lastChange.label === "add" && lastChange.ring < lastChange.mod && lastChange.mod > 0.5) ctx.done();
    }
  }

  $("#ring-add", el).addEventListener("click", () => {
    if (nodes.length >= 8) return;
    change(() => nodes.push(`N${nextId++}`), "add");
  });
  $("#ring-remove", el).addEventListener("click", () => {
    if (nodes.length <= 1) return;
    change(() => { nodes.pop(); nextId--; }, "remove");
  });
  $("#ring-v", el).addEventListener("input", () => { moved = null; lastChange = null; render(); });
  render();
}

// ── Lab 2: replication lag ─────────────────────────────────────────
function mountReplication(el, ctx) {
  let primary = { value: "Ada", version: 1 };
  let replica = { value: "Ada", version: 1 };
  let pending = 0;
  let lastWriteAt = -Infinity;
  let sawStale = false;
  const timers = new Set();

  el.innerHTML = `
    <style>
      .lab-repl .dbs { display: grid; grid-template-columns: 1fr 60px 1fr; gap: 8px; align-items: center; margin: 12px 0; }
      .lab-repl .node b { display: block; font: 600 18px var(--mono); margin-top: 4px; }
      .lab-repl .arrow { text-align: center; font-size: 12px; color: var(--muted); }
      .lab-repl .toggles label { display: inline-flex; gap: 6px; align-items: center; text-transform: none; letter-spacing: 0; font-size: 14px; color: var(--ink); }
    </style>
    <div class="lab-repl">
      <div class="dbs">
        <div class="node ok" id="rp-primary"></div>
        <div class="arrow" id="rp-arrow">→</div>
        <div class="node" id="rp-replica"></div>
      </div>
      <div class="row">
        <div><label for="rp-name">New display name</label><input id="rp-name" value="Grace" class="mono"></div>
        <div>${slider("rp-lag", "Replication lag", { min: 0, max: 5000, step: 250, value: 2000, unit: " ms" })}</div>
      </div>
      <div class="toggles" style="margin-top:8px"><label><input type="checkbox" id="rp-ryw"> Read-your-writes: read from the <b>primary</b> for 10 s after this user writes</label></div>
      <div class="actions">
        <button class="btn" id="rp-write">Save name (write → primary)</button>
        <button class="btn ghost" id="rp-read">Reload profile (read)</button>
        <button class="btn ghost" id="rp-both">Save, then reload immediately</button>
      </div>
      <div class="log" id="rp-log" style="margin-top:12px"><div class="empty">Reads and writes will appear here.</div></div>
      <p class="hint" id="rp-verdict" style="margin-top:10px"></p>
    </div>`;
  wireSliders(el);

  const log = (msg) => {
    const box = $("#rp-log", el);
    if (box.querySelector(".empty")) box.innerHTML = "";
    box.insertAdjacentHTML("afterbegin", `<div>${new Date().toLocaleTimeString()} · ${msg}</div>`);
  };

  function render() {
    $("#rp-primary", el).innerHTML = `Primary (writes)<b>${esc(primary.value)}</b><span class="mono" style="font-size:12px">v${primary.version}</span>`;
    const behind = primary.version - replica.version;
    $("#rp-replica", el).innerHTML = `Replica (reads)<b>${esc(replica.value)}</b><span class="mono" style="font-size:12px">v${replica.version}</span> ${behind ? chip(`${behind} behind`, "warn") : chip("in sync", "ok")}`;
    $("#rp-replica", el).className = `node ${behind ? "hot" : "ok"}`;
    $("#rp-arrow", el).textContent = pending ? `→ ${pending} in flight` : "→";
    const ryw = $("#rp-ryw", el).checked;
    $("#rp-verdict", el).innerHTML = !sawStale
      ? "Save a new name and reload straight away, before the replica catches up."
      : ryw ? "Now save and reload again with read-your-writes on." : `${chip("stale read seen", "warn")} The user saved a name and then saw the old one. Turn on read-your-writes and try again.`;
  }

  function write() {
    const value = $("#rp-name", el).value.trim() || "Anon";
    primary = { value, version: primary.version + 1 };
    lastWriteAt = Date.now();
    const snapshot = { ...primary };
    pending++;
    log(`write "${esc(value)}" → primary (v${snapshot.version}), replicating in ${$("#rp-lag", el).value} ms`);
    const t = setTimeout(() => {
      timers.delete(t);
      pending--;
      if (snapshot.version > replica.version) replica = snapshot;
      log(`replica applied v${snapshot.version}`);
      render();
    }, Number($("#rp-lag", el).value));
    timers.add(t);
    render();
  }

  function read() {
    const ryw = $("#rp-ryw", el).checked && Date.now() - lastWriteAt < 10_000;
    const src = ryw ? primary : replica;
    const stale = src.version < primary.version;
    if (stale) sawStale = true;
    log(`read from ${ryw ? "<b>primary</b>" : "replica"} → "${esc(src.value)}" ${stale ? chip("STALE", "bad") : chip("fresh", "ok")}`);
    // Done: a stale read was observed earlier, and now a read right after a write is fresh even though the replica lags.
    if (sawStale && ryw && !stale && replica.version < primary.version) ctx.done();
    render();
  }

  $("#rp-write", el).addEventListener("click", write);
  $("#rp-read", el).addEventListener("click", read);
  $("#rp-both", el).addEventListener("click", () => { write(); read(); });
  $("#rp-ryw", el).addEventListener("change", render);
  render();
  return () => timers.forEach(clearTimeout);
}

export default {
  id: "databases",
  section: "Building blocks",
  title: "Databases & scaling data",
  emoji: "🗄️",
  minutes: 18,
  summary: "ACID, replication, sharding and consistent hashing, NoSQL families, and how to choose between SQL and NoSQL.",
  primer: "database",
  read: `
    <h3>Relational databases and ACID</h3>
    <p>A relational database (PostgreSQL, MySQL) stores data in tables of rows and lets you join them with SQL. Its superpower is <b>transactions</b> with ACID guarantees:</p>
    <dl class="terms">
      <dt>Atomicity</dt><dd>All of a transaction happens, or none of it. No half-transferred money.</dd>
      <dt>Consistency</dt><dd>A transaction moves the database from one valid state to another (constraints hold).</dd>
      <dt>Isolation</dt><dd>Concurrent transactions behave as if they ran one after another.</dd>
      <dt>Durability</dt><dd>Once committed, it survives a crash.</dd>
    </dl>
    <p>One database server eventually runs out of CPU, memory, disk or connections. These are the ways to scale past that, in roughly the order you'd reach for them.</p>

    <h3>1. Replication: copies for reads and safety</h3>
    <svg viewBox="0 0 560 130" role="img" aria-label="Primary replicating to two replicas">
      <g font-family="var(--sans)" font-size="12" fill="currentColor">
        <rect x="20" y="45" width="120" height="40" rx="8" fill="none" stroke="var(--accent)" stroke-width="2"/><text x="80" y="70" text-anchor="middle">Primary (writes)</text>
        <rect x="380" y="10" width="140" height="36" rx="8" fill="none" stroke="var(--ok)" stroke-width="2"/><text x="450" y="33" text-anchor="middle">Replica 1 (reads)</text>
        <rect x="380" y="84" width="140" height="36" rx="8" fill="none" stroke="var(--ok)" stroke-width="2"/><text x="450" y="107" text-anchor="middle">Replica 2 (reads)</text>
        <path d="M140 60 L378 28 M140 70 L378 102" stroke="currentColor" stroke-width="1.5" stroke-dasharray="5 4"/>
        <text x="255" y="68" text-anchor="middle" fill="var(--muted)">async copy · lag</text>
      </g>
    </svg>
    <p><b>Primary–replica</b> (master–slave): all writes go to the primary, which streams changes to read-only replicas. Most apps read far more than they write, so adding replicas multiplies read capacity. If the primary dies, a replica can be promoted.</p>
    <p><b>Primary–primary</b> (master–master): two nodes both accept writes. That gives more write availability, but two writes to the same row can conflict and someone has to resolve that.</p>
    <div class="pitfall"><b>Replication lag.</b> Replication is usually asynchronous, so a replica can be a fraction of a second (or minutes, under load) behind. A user saves their profile, the next page reads a replica, and they see the old value. Fix it with <b>read-your-writes</b>: route that user's reads to the primary for a short time after they write. Lab 2 shows this.</div>

    <h3>2. Federation: split by function</h3>
    <p>Put users, products and orders in separate databases. Each is smaller and gets its own traffic. The cost: you can't join across them in one query.</p>

    <h3>3. Sharding: split by key</h3>
    <p>When one table is too big or busy for one machine, spread its rows across <b>shards</b>, for example by <code>user_id</code>. Each shard holds a slice and handles a slice of the traffic.</p>
    <p>The naive router is <code>shard = hash(key) % N</code>. It works until you change N: going from 3 to 4 shards changes the answer for about <b>75%</b> of keys, so nearly all the data has to move at once.</p>
    <p><b>Consistent hashing</b> places both servers and keys on a ring; each key belongs to the next server clockwise. Adding a server only takes over the keys in its arc, about <b>1/N</b> of them. Giving each server many <b>virtual nodes</b> (points on the ring) evens out the arcs. Lab 1 lets you measure both.</p>
    <div class="analogy">Sharding by <code>% N</code> is like assigning school lockers by "student number mod number of corridors". Build one more corridor and nearly every student has to move. Consistent hashing is like each new corridor taking over a stretch of lockers from just one neighbour.</div>
    <p>Sharding's costs: cross-shard joins and transactions get hard, a celebrity user can make one shard hot, and rebalancing takes careful engineering.</p>

    <h3>4. Denormalisation and tuning</h3>
    <p><b>Denormalise</b> by storing redundant copies (a post row that includes the author's name) so hot reads avoid expensive joins, at the cost of updating several places on write.
    Before any of this, <b>tune</b>: add indexes for your query patterns, avoid <code>SELECT *</code>, use the right column types, and look at the slow-query log.</p>

    <h3>NoSQL families</h3>
    <dl class="terms">
      <dt>Key-value</dt><dd>Redis, DynamoDB. A giant hash map: O(1) reads and writes by key. Sessions, caches, counters.</dd>
      <dt>Document</dt><dd>MongoDB. JSON-like documents queried by fields. Flexible schemas, nested data.</dd>
      <dt>Wide column</dt><dd>Cassandra, Bigtable. Rows with huge numbers of columns; built for massive write volume across many machines (time series, events).</dd>
      <dt>Graph</dt><dd>Neo4j. Nodes and edges; fast "friends of friends" queries.</dd>
    </dl>
    <p>Many NoSQL stores trade ACID for <b>BASE</b>: <b>B</b>asically <b>A</b>vailable, <b>S</b>oft state, <b>E</b>ventually consistent. They stay up and scale out, and replicas converge over time.</p>
    <div class="callout"><b>SQL or NoSQL?</b> Default to SQL when data is relational, you need transactions and joins, and the schema is clear, which covers most products. Reach for NoSQL when you need huge write throughput, a flexible or semi-structured schema, simple key-based access at very large scale, or very low latency on a known access pattern. Many systems use both.</div>`,
  labs: [
    {
      title: "Consistent hashing vs hash % N",
      intro: "300 keys sit on a hash ring, each coloured by the server that owns it (the next server clockwise). Add or remove servers and see how many keys must move.",
      goal: "Add a server and observe that consistent hashing moves far fewer keys than <code>hash % N</code> (which moves more than half). Then raise the virtual nodes and watch the load even out.",
      mount: mountRing,
    },
    {
      title: "Replication lag and read-your-writes",
      intro: "Writes go to the primary; reads go to a replica that applies changes after a delay.",
      goal: "Trigger a <b>stale read</b> (save then reload before the replica catches up), then fix it with read-your-writes so a reload right after saving is fresh while the replica still lags.",
      mount: mountReplication,
    },
  ],
  quiz: [
    {
      q: "Your app does 50 reads for every write and the database CPU is maxed by reads. What's the simplest first step?",
      options: ["Shard the database", "Add read replicas and send reads to them", "Switch to a graph database", "Use primary–primary replication"],
      answer: 1,
      why: "Replicas multiply read capacity with almost no application changes. Sharding is far more complex and is needed mostly when writes or data size outgrow one machine.",
    },
    {
      q: "A user updates their bio, the page reloads, and the old bio appears. What's the likely cause?",
      options: ["The write failed", "The read went to a replica that hadn't caught up (replication lag)", "The index is missing", "ACID was violated on the primary"],
      answer: 1,
      why: "Asynchronous replication means replicas trail the primary. Read-your-writes (route that user to the primary briefly) fixes the experience.",
    },
    {
      q: "You shard with <code>hash(key) % N</code> and grow from 4 to 5 shards. Roughly how much data must move?",
      options: ["About 20%", "About 50%", "About 80%", "None"],
      answer: 2,
      why: "A key stays put only if hash % 4 equals hash % 5, which is true for roughly 1 in 5 keys. So about 80% move. Consistent hashing would move about 1/5.",
    },
    {
      q: "Why do consistent hashing rings use many <b>virtual nodes</b> per server?",
      options: ["To encrypt keys", "To spread each server's share evenly around the ring", "To allow cross-shard joins", "To reduce replication lag"],
      answer: 1,
      why: "With one point per server, arcs (and so loads) can be very uneven. Many points per server average out the arc sizes.",
    },
    {
      q: "Which is the best fit for a NoSQL <b>wide-column</b> store like Cassandra?",
      options: ["Bank ledger with multi-row transactions", "Billions of IoT sensor readings written per day", "A social graph's friends-of-friends query", "A small admin dashboard"],
      answer: 1,
      why: "Wide-column stores are built for massive, write-heavy, time-series style workloads spread across many nodes.",
    },
    {
      q: "What does the <b>A</b> in ACID guarantee?",
      options: ["The database is always available", "A transaction is all-or-nothing", "Reads are always fast", "Data is replicated"],
      answer: 1,
      why: "Atomicity: if any part of the transaction fails, none of it is applied. Availability is a CAP/BASE idea, not ACID.",
    },
    {
      q: "What's the main cost of <b>federation</b> (separate databases for users, products and orders)?",
      options: ["Writes become slower", "You can't join across those databases in a single query", "It needs consistent hashing", "It removes durability"],
      answer: 1,
      why: "Each functional database is independent. Combining data across them has to happen in application code or through a separate reporting store.",
    },
  ],
};
