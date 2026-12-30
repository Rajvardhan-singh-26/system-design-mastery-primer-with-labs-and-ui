import { $, esc, stat, fmt } from "../lib.js";

// Latency numbers (ns), from Jeff Dean / Peter Norvig, as listed in the primer.
const LATENCIES = [
  { name: "L1 cache reference", ns: 0.5 },
  { name: "Main memory (RAM) reference", ns: 100 },
  { name: "Read 4 KB randomly from SSD", ns: 150_000 },
  { name: "Read 1 MB sequentially from memory", ns: 250_000 },
  { name: "Round trip within the same datacenter", ns: 500_000 },
  { name: "Read 1 MB sequentially from SSD", ns: 1_000_000 },
  { name: "HDD disk seek", ns: 10_000_000 },
  { name: "Packet California → Netherlands → California", ns: 150_000_000 },
];
function nsStr(ns) {
  if (ns >= 1e6) return `${fmt(ns / 1e6)} ms`;
  if (ns >= 1e3) return `${fmt(ns / 1e3)} µs`;
  return `${ns} ns`;
}
// "If an L1 hit took one second…" (scale by 2×10⁹).
function human(ns) {
  const s = ns * 2;
  if (s < 60) return `${fmt(s)} seconds`;
  if (s < 3600) return `${fmt(s / 60, 1)} minutes`;
  if (s < 86400) return `${fmt(s / 3600, 1)} hours`;
  if (s < 86400 * 365) return `${fmt(s / 86400, 1)} days`;
  return `${fmt(s / (86400 * 365), 1)} years`;
}
function bytes(n) {
  const u = ["B", "KB", "MB", "GB", "TB", "PB", "EB"];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${fmt(n, n < 10 ? 1 : 0)} ${u[i]}`;
}

const read = `
<h3>Why estimate?</h3>
<p>Before drawing boxes, you need to know the size of the problem. 10 requests per second fits on a laptop, 100,000 needs a fleet, and 10 PB of data rules out a single database.
<b>Back-of-the-envelope</b> estimates are rough calculations, right to within a factor of about 10, that tell you which of those worlds you're in.</p>
<div class="callout">Round aggressively. There are 86,400 seconds in a day, so call it <b>~100,000 (10⁵)</b>. Then 1 million requests a day is about 10 per second.</div>

<h3>Powers of two</h3>
<table><thead><tr><th>Power</th><th>Exact value</th><th>Approx.</th><th>Bytes</th></tr></thead><tbody>
<tr><td>2¹⁰</td><td>1,024</td><td>1 thousand</td><td>1 KB</td></tr>
<tr><td>2²⁰</td><td>1,048,576</td><td>1 million</td><td>1 MB</td></tr>
<tr><td>2³⁰</td><td>1,073,741,824</td><td>1 billion</td><td>1 GB</td></tr>
<tr><td>2⁴⁰</td><td>1,099,511,627,776</td><td>1 trillion</td><td>1 TB</td></tr>
<tr><td>2⁵⁰</td><td></td><td>1 quadrillion</td><td>1 PB</td></tr>
</tbody></table>

<h3>Latency numbers every engineer should know</h3>
<p>Memory is fast, disks are slow, and the network across continents is slowest of all. Each step down is roughly 10–1000× slower:</p>
<table><thead><tr><th>Operation</th><th>Time</th></tr></thead><tbody>
${LATENCIES.map((l) => `<tr><td>${esc(l.name)}</td><td class="mono">${nsStr(l.ns)}</td></tr>`).join("")}
</tbody></table>
<ul>
  <li>Reading from memory is roughly <b>4× faster than SSD</b> and <b>80× faster than HDD</b> for sequential reads.</li>
  <li>A round trip inside a datacenter (~0.5 ms) is cheap. One across the world (~150 ms) is not, which is why CDNs and regional deployments exist.</li>
  <li>Avoid disk seeks. Sequential reads are far faster than random ones.</li>
</ul>
<div class="analogy">Stretch time so an L1 cache hit takes 1 second. Then RAM is about 3 minutes away, a datacenter round trip about 12 days, and a packet to Europe and back about <b>9.5 years</b>.</div>

<h3>The method</h3>
<ol>
  <li><b>Traffic:</b> daily active users × actions per user ÷ 10⁵ seconds = average QPS (queries per second). Multiply by 2–3 for peak.</li>
  <li><b>Read/write split:</b> most products read far more than they write, often 10:1 to 100:1.</li>
  <li><b>Storage:</b> writes per day × size per item × 365 × years of retention. Add room for replicas.</li>
  <li><b>Bandwidth:</b> QPS × payload size, separately for incoming (writes) and outgoing (reads).</li>
</ol>
<h3>Worked example: a Pastebin-like service</h3>
<p>10 M new pastes a month, 10 KB each, read 10× more than written.</p>
<ul>
  <li>Writes: 10 M ÷ (30 × 10⁵ s) ≈ <b>4 writes/s</b>. Reads: ≈ <b>40 reads/s</b>.</li>
  <li>Storage: 10 M × 10 KB = <b>100 GB/month</b>, or about 3.6 TB over 3 years.</li>
  <li>Bandwidth in: 4 × 10 KB ≈ <b>40 KB/s</b>. Out: ≈ <b>400 KB/s</b>.</li>
</ul>
<p>Conclusion: the traffic is small, so a single database with read replicas handles it. Storage growth is the thing to plan for.</p>
<div class="pitfall">Don't chase precision. "About 4 writes/s" is the right answer, and "3.86" wastes interview time. State your assumptions out loud instead.</div>
`;

// ── Lab 1: sort the latencies ───────────────────────────────────
function mountSort(el, ctx) {
  el.innerHTML = `
  <style>
    .lab-sort ol { list-style:none; padding:0; margin:0; display:grid; gap:6px; }
    .lab-sort li { display:flex; align-items:center; gap:8px; border:1px solid var(--line); border-radius:8px; padding:8px 10px; background:var(--panel); cursor:grab; transition:border-color .2s, background .2s; }
    .lab-sort li.right { border-color:var(--ok); background:var(--ok-soft); }
    .lab-sort li.wrong { border-color:var(--bad); background:var(--bad-soft); }
    .lab-sort li.dragging { opacity:.5; }
    .lab-sort li .rank { font:500 12px var(--mono); color:var(--muted); width:18px; }
    .lab-sort li .name { flex:1; font-size:14px; }
    .lab-sort li .t { font:500 12px var(--mono); color:var(--muted); }
    .lab-sort li button { padding:2px 8px; }
  </style>
  <div class="lab-sort">
    <p class="hint" style="margin-top:0">Fastest at the top, slowest at the bottom. Drag rows, or use ▲ ▼.</p>
    <ol data-list></ol>
    <div class="actions"><button class="btn" data-check>Check my order</button><button class="btn ghost small" data-shuffle>Shuffle</button><span data-result></span></div>
  </div>`;
  let order = [];
  let solved = false;
  const shuffle = () => {
    order = LATENCIES.map((_, i) => i);
    do { order.sort(() => Math.random() - 0.5); } while (order.every((v, i) => v === i));
    solved = false;
    $("[data-result]", el).innerHTML = "";
  };
  function render(marks) {
    $("[data-list]", el).innerHTML = order.map((li, pos) => {
      const l = LATENCIES[li];
      const cls = marks ? (li === pos ? "right" : "wrong") : "";
      return `<li draggable="true" data-pos="${pos}" class="${cls}"><span class="rank">${pos + 1}</span><span class="name">${esc(l.name)}</span>
        ${solved ? `<span class="t">${nsStr(l.ns)} · ${human(l.ns)}</span>` : ""}
        <button class="btn ghost small" data-up="${pos}" aria-label="move up" ${pos === 0 ? "disabled" : ""}>▲</button>
        <button class="btn ghost small" data-down="${pos}" aria-label="move down" ${pos === order.length - 1 ? "disabled" : ""}>▼</button></li>`;
    }).join("");
  }
  const move = (from, to) => { const [x] = order.splice(from, 1); order.splice(to, 0, x); render(); };

  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.up !== undefined) move(+b.dataset.up, +b.dataset.up - 1);
    if (b.dataset.down !== undefined) move(+b.dataset.down, +b.dataset.down + 1);
    if (b.dataset.shuffle !== undefined) { shuffle(); render(); }
    if (b.dataset.check !== undefined) {
      const right = order.filter((v, i) => v === i).length;
      solved = right === order.length;
      render(true);
      $("[data-result]", el).innerHTML = solved
        ? `<span class="chip ok">Perfect: ${right}/${order.length}</span> <span class="hint" style="margin:0">The second column shows each time if an L1 hit took 1 second.</span>`
        : `<span class="chip warn">${right}/${order.length} in the right place</span> Green rows are correct; keep moving the red ones.`;
      if (solved) ctx.done();
    }
  });
  let dragFrom = null;
  el.addEventListener("dragstart", (e) => {
    const li = e.target.closest("li");
    if (!li) return;
    dragFrom = +li.dataset.pos; li.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
  });
  el.addEventListener("dragover", (e) => { if (dragFrom !== null && e.target.closest("li")) e.preventDefault(); });
  el.addEventListener("drop", (e) => {
    const li = e.target.closest("li");
    if (!li || dragFrom === null) return;
    e.preventDefault();
    move(dragFrom, +li.dataset.pos);
    dragFrom = null;
  });
  el.addEventListener("dragend", () => { dragFrom = null; $$(".dragging").forEach((x) => x.classList.remove("dragging")); });
  const $$ = (s) => [...el.querySelectorAll(s)];
  shuffle();
  render();
}

// ── Lab 2: estimation calculator ───────────────────────────────
function mountCalc(el, ctx) {
  const fields = [
    ["dau", "Daily active users", 10_000_000],
    ["writes", "Writes per user per day", 2],
    ["ratio", "Reads per write", 100],
    ["size", "Size per write (KB)", 1],
    ["peak", "Peak ÷ average factor", 3],
    ["years", "Retention (years)", 5],
    ["copies", "Replicas of the data", 3],
  ];
  el.innerHTML = `
  <div class="lab-calc">
    <div class="actions" style="margin-top:0">
      <span class="hint" style="margin:0">Presets:</span>
      <button class="btn ghost small" data-preset="twitter">Twitter-like</button>
      <button class="btn ghost small" data-preset="paste">Pastebin-like</button>
      <button class="btn ghost small" data-preset="chat">Chat app</button>
    </div>
    <div class="row">${fields.map(([id, label, v]) => `<div><label for="es-${id}">${label}</label><input id="es-${id}" type="number" min="0" step="any" value="${v}"></div>`).join("")}</div>
    <div class="stats" data-stats></div>
    <div class="prose" style="margin-top:12px;padding:14px 18px;font-size:14px" data-work></div>
  </div>`;
  const PRESETS = {
    twitter: { dau: 300_000_000, writes: 0.5, ratio: 200, size: 1, peak: 3, years: 5, copies: 3 },
    paste: { dau: 1_000_000, writes: 0.33, ratio: 10, size: 10, peak: 2, years: 3, copies: 3 },
    chat: { dau: 50_000_000, writes: 40, ratio: 1, size: 0.2, peak: 3, years: 2, copies: 3 },
  };
  const v = (id) => Math.max(0, Number($(`#es-${id}`, el).value) || 0);
  let touched = false;
  function compute() {
    const writesDay = v("dau") * v("writes");
    const wqps = writesDay / 86400;
    const rqps = wqps * v("ratio");
    const peak = (wqps + rqps) * v("peak");
    const sizeB = v("size") * 1000;
    const storageYear = writesDay * sizeB * 365;
    const storage = storageYear * v("years") * v("copies");
    const inBw = wqps * sizeB, outBw = rqps * sizeB;
    $("[data-stats]", el).innerHTML =
      stat(fmt(wqps, wqps < 10 ? 1 : 0), "write QPS (avg)") + stat(fmt(rqps, rqps < 10 ? 1 : 0), "read QPS (avg)")
      + stat(fmt(peak), "peak QPS") + stat(bytes(storageYear), "new data / year")
      + stat(bytes(storage), `total storage (${v("years")}y × ${v("copies")} copies)`)
      + stat(`${bytes(inBw)}/s`, "bandwidth in") + stat(`${bytes(outBw)}/s`, "bandwidth out");
    const verdict = peak < 1_000 ? "A single well-tuned server and database can handle this traffic."
      : peak < 50_000 ? "You need a few app servers behind a load balancer, caching, and read replicas."
      : "This is large scale: sharded data, heavy caching, CDNs and many regions.";
    $("[data-work]", el).innerHTML = `
      <p style="margin-top:0"><b>Write QPS</b> = ${fmt(v("dau"))} users × ${v("writes")} writes ÷ 86,400 s = <b>${fmt(wqps, 1)}</b></p>
      <p><b>Read QPS</b> = write QPS × ${v("ratio")} = <b>${fmt(rqps, 1)}</b></p>
      <p><b>Peak QPS</b> = (reads + writes) × ${v("peak")} = <b>${fmt(peak)}</b></p>
      <p><b>Storage</b> = ${fmt(writesDay)} writes/day × ${v("size")} KB × 365 × ${v("years")} years × ${v("copies")} copies = <b>${bytes(storage)}</b></p>
      <p><b>Bandwidth</b> = QPS × payload → in ${bytes(inBw)}/s, out ${bytes(outBw)}/s</p>
      <div class="callout" style="margin-bottom:0">${verdict}</div>`;
    if (touched && peak > 0) ctx.done();
  }
  el.addEventListener("input", () => { touched = true; compute(); });
  el.addEventListener("click", (e) => {
    const p = PRESETS[e.target.dataset?.preset];
    if (!p) return;
    Object.entries(p).forEach(([k, val]) => ($(`#es-${k}`, el).value = val));
    touched = true;
    compute();
  });
  compute();
}

export default {
  id: "estimation",
  section: "Foundations",
  title: "Back-of-the-envelope",
  emoji: "🧮",
  minutes: 12,
  summary: "Powers of two, the latency numbers worth memorising, and how to size QPS, storage and bandwidth in a minute.",
  primer: "back-of-the-envelope-calculations",
  read,
  labs: [
    {
      title: "Order the latencies",
      intro: "How much slower is a disk seek than RAM? Sort these operations from fastest to slowest.",
      goal: "Get all eight in the right order.",
      mount: mountSort,
    },
    {
      title: "Estimation calculator",
      intro: "Plug in a product's numbers and see the arithmetic behind QPS, storage and bandwidth.",
      goal: "Change an input or pick a preset to compute a peak QPS.",
      mount: mountCalc,
    },
  ],
  quiz: [
    {
      q: "1 million requests per day is roughly how many per second?",
      options: ["~1", "~10", "~100", "~1,000"],
      answer: 1,
      why: "10⁶ ÷ ~10⁵ seconds per day ≈ 10 requests/second.",
    },
    {
      q: "Which is fastest?",
      options: ["Read 1 MB sequentially from SSD", "Round trip within a datacenter", "Main memory reference", "HDD disk seek"],
      answer: 2,
      why: "A RAM reference is ~100 ns, against ~0.5 ms for a datacenter round trip, ~1 ms for 1 MB from SSD and ~10 ms for a disk seek.",
    },
    {
      q: "A cross-continent round trip is about how long?",
      options: ["~150 µs", "~1.5 ms", "~150 ms", "~1.5 s"],
      answer: 2,
      why: "California → Netherlands → California takes about 150 ms, mostly limited by the speed of light in fibre.",
    },
    {
      q: "2³⁰ bytes is approximately…",
      options: ["1 MB", "1 GB", "1 TB", "1 PB"],
      answer: 1,
      why: "2¹⁰ ≈ thousand (KB), 2²⁰ ≈ million (MB), 2³⁰ ≈ billion (GB).",
    },
    {
      q: "100 M writes/day of 1 KB each, kept 5 years with 3 replicas. Storage is roughly…",
      options: ["~5 GB", "~500 GB", "~550 TB", "~50 PB"],
      answer: 2,
      why: "100 M × 1 KB = 100 GB/day → ×365 ≈ 36.5 TB/year → ×5 ≈ 183 TB → ×3 ≈ 550 TB.",
    },
    {
      q: "Why multiply average QPS by a peak factor?",
      options: ["To account for replicas", "Traffic isn't flat: evenings, launches and sales can be 2–10× the daily average", "To convert to bandwidth", "Because of disk seeks"],
      answer: 1,
      why: "You size for the peak, not the average, or the system falls over exactly when it matters.",
    },
  ],
};
