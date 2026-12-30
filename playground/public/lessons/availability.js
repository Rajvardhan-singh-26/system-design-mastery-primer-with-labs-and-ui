import { $, esc, stat, fmt, sleep } from "../lib.js";

const YEAR_S = 365.25 * 24 * 3600;
function dur(seconds) {
  if (seconds >= 86400) return `${fmt(seconds / 86400, 1)} days`;
  if (seconds >= 3600) return `${fmt(seconds / 3600, 1)} h`;
  if (seconds >= 60) return `${fmt(seconds / 60, 1)} min`;
  return `${fmt(seconds, 1)} s`;
}
const pctStr = (a) => `${(a * 100).toFixed(a >= 0.9999 ? 4 : a >= 0.999 ? 3 : 2)}%`;

const nines = [0.99, 0.999, 0.9995, 0.9999, 0.99999];
const table = `<table><thead><tr><th>Availability</th><th>Downtime / year</th><th>/ month</th><th>/ day</th></tr></thead><tbody>
${nines.map((a) => `<tr><td><b>${pctStr(a)}</b></td><td>${dur((1 - a) * YEAR_S)}</td><td>${dur(((1 - a) * YEAR_S) / 12)}</td><td>${dur((1 - a) * 86400)}</td></tr>`).join("")}
</tbody></table>`;

const read = `
<h3>Availability is a percentage of time</h3>
<p><b>Availability</b> is the fraction of time a system is up and answering correctly. It's usually quoted in "nines".
Each extra nine cuts allowed downtime by 10×, and usually makes the system far more expensive to run.</p>
${table}
<div class="callout">"Three nines" (99.9%) sounds great until you realise it allows <b>almost 9 hours</b> of downtime a year. "Five nines" allows about 5 minutes.</div>

<h3>Components in series multiply</h3>
<p>If a request must pass through a load balancer <i>and</i> an app server <i>and</i> a database, all three must be up. Multiply their availabilities:</p>
<p><code>Total = A<sub>1</sub> × A<sub>2</sub> × A<sub>3</sub></code>. Three 99.9% parts in series give 99.7%, which is <b>worse</b> than any single part.</p>

<h3>Replicas in parallel add nines</h3>
<p>If you run two copies and either one can serve, the system fails only when <i>both</i> are down at once:</p>
<p><code>Total = 1 − (1 − A)<sup>n</sup></code>. Two 99.9% replicas in parallel give 1 − 0.001² = <b>99.9999%</b>.</p>
<svg viewBox="0 0 520 170" role="img" aria-label="Series: three boxes in a chain. Parallel: two boxes side by side between the same two points.">
  <g font-size="12" fill="currentColor" text-anchor="middle">
    <text x="130" y="18" font-weight="600">In series: all must be up</text>
    <rect x="10" y="40" width="70" height="36" rx="6" fill="none" stroke="currentColor"/><text x="45" y="63">LB</text>
    <rect x="95" y="40" width="70" height="36" rx="6" fill="none" stroke="currentColor"/><text x="130" y="63">App</text>
    <rect x="180" y="40" width="70" height="36" rx="6" fill="none" stroke="currentColor"/><text x="215" y="63">DB</text>
    <path d="M80 58h15M165 58h15" stroke="currentColor"/>
    <text x="130" y="105" fill="var(--bad)">99.9% × 99.9% × 99.9% = 99.7%</text>

    <text x="400" y="18" font-weight="600">In parallel: one is enough</text>
    <rect x="360" y="32" width="80" height="30" rx="6" fill="none" stroke="currentColor"/><text x="400" y="52">App #1</text>
    <rect x="360" y="76" width="80" height="30" rx="6" fill="none" stroke="currentColor"/><text x="400" y="96">App #2</text>
    <path d="M320 69h20v-22h20M340 69v22h20M440 47h20v22h20M460 69v22h-20" stroke="currentColor" fill="none"/>
    <text x="400" y="135" fill="var(--ok)">1 − (0.001 × 0.001) = 99.9999%</text>
  </g>
</svg>
<div class="analogy">Christmas lights. On an old string wired in series, one dead bulb kills the whole string. Wire them in parallel and the others stay lit.</div>
<div class="pitfall">The parallel formula assumes failures are <b>independent</b>. Two replicas in the same rack, on the same bad deploy, or behind the same expired certificate fail together. Real redundancy means different racks, zones and release waves.</div>

<h3>Availability vs consistency</h3>
<p>Adding replicas raises availability, but now there are several copies of the data. Keeping every copy identical at every moment means sometimes refusing requests (less available).
Answering from whichever copy is reachable means sometimes returning stale data (less consistent). The next lesson, CAP, is about this trade-off.</p>
`;

const LEVELS = [0.99, 0.995, 0.999, 0.9995, 0.9999];
const PRESETS = [
  ["Load balancer", 0.9995], ["App server", 0.995], ["Database", 0.999], ["Cache", 0.999], ["Payment API", 0.999], ["DNS", 0.9999],
];

// Shared architecture between the builder and the chaos lab on this page.
let tiers = [];
function resetTiers() {
  tiers = [
    { name: "Load balancer", a: 0.9995, n: 1 },
    { name: "App server", a: 0.995, n: 1 },
    { name: "Database", a: 0.999, n: 1 },
  ];
}
resetTiers();
const tierAvail = (t) => 1 - (1 - t.a) ** t.n;
const totalAvail = () => tiers.reduce((p, t) => p * tierAvail(t), 1);
const listeners = new Set();
const changed = () => listeners.forEach((fn) => fn());

function mountBuilder(el, ctx) {
  el.innerHTML = `
  <style>
    .lab-av .tiers { display:flex; gap:10px; overflow-x:auto; padding:12px; align-items:stretch; }
    .lab-av .tier { min-width:150px; border:1px solid var(--line); border-radius:8px; background:var(--panel); padding:10px; display:flex; flex-direction:column; gap:6px; }
    .lab-av .tier .reps { display:flex; flex-direction:column; gap:4px; }
    .lab-av .tier .rep { border:2px solid var(--accent); border-radius:6px; padding:3px 6px; font:500 12px var(--mono); text-align:center; background:var(--accent-soft); }
    .lab-av .arrow { align-self:center; color:var(--muted); font-size:18px; }
    .lab-av .tier select { padding:4px; font-size:12px; }
    .lab-av .tier .ta { font:500 12px var(--mono); color:var(--muted); }
  </style>
  <div class="lab-av">
    <div class="stage" style="min-height:0"><div class="tiers" data-tiers></div></div>
    <div class="actions">
      <select data-add style="max-width:220px"><option value="">+ Add a tier in series…</option>${PRESETS.map(([n]) => `<option>${n}</option>`).join("")}</select>
      <button class="btn ghost small" data-reset>Reset</button>
    </div>
    <div class="stats" data-stats></div>
    <p class="hint" style="margin-top:10px" data-explain></p>
  </div>`;

  function render() {
    $("[data-tiers]", el).innerHTML = tiers.map((t, i) => `
      ${i ? '<span class="arrow">→</span>' : ""}
      <div class="tier">
        <b style="font-size:13px">${esc(t.name)}</b>
        <select data-i="${i}" data-field="a" aria-label="${esc(t.name)} availability per replica">${LEVELS.map((l) => `<option value="${l}" ${l === t.a ? "selected" : ""}>${pctStr(l)} each</option>`).join("")}</select>
        <div class="reps">${Array.from({ length: t.n }, (_, k) => `<div class="rep">#${k + 1}</div>`).join("")}</div>
        <div class="actions" style="margin-top:2px;gap:4px">
          <button class="btn ghost small" data-i="${i}" data-op="minus" ${t.n <= 1 ? "disabled" : ""} aria-label="remove replica">−</button>
          <button class="btn ghost small" data-i="${i}" data-op="plus" ${t.n >= 4 ? "disabled" : ""} aria-label="add replica">+ replica</button>
          <button class="btn ghost small" data-i="${i}" data-op="del" ${tiers.length <= 1 ? "disabled" : ""} aria-label="remove tier">✕</button>
        </div>
        <span class="ta">tier: ${pctStr(tierAvail(t))}</span>
      </div>`).join("");
    const total = totalAvail();
    const good = total >= 0.9999;
    $("[data-stats]", el).innerHTML = stat(pctStr(total), "total availability")
      + stat(dur((1 - total) * YEAR_S), "downtime / year")
      + stat(dur((1 - total) * 86400 * 30), "downtime / month")
      + stat(good ? "✓ yes" : "not yet", "four nines?");
    const weakest = tiers.reduce((w, t) => (tierAvail(t) < tierAvail(w) ? t : w), tiers[0]);
    $("[data-explain]", el).innerHTML = `Total = ${tiers.map((t) => pctStr(tierAvail(t))).join(" × ")}.
      The weakest link is <b>${esc(weakest.name)}</b> at ${pctStr(tierAvail(weakest))}. ${good ? "" : "Add a replica there."}`;
    if (good && tiers.length >= 3) ctx.done();
  }
  listeners.add(render);
  render();

  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.reset !== undefined) { resetTiers(); return changed(); }
    const t = tiers[+b.dataset.i];
    if (!t) return;
    if (b.dataset.op === "plus") t.n = Math.min(4, t.n + 1);
    if (b.dataset.op === "minus") t.n = Math.max(1, t.n - 1);
    if (b.dataset.op === "del") tiers.splice(+b.dataset.i, 1);
    changed();
  });
  el.addEventListener("change", (e) => {
    const s = e.target;
    if (s.dataset.add !== undefined) {
      const preset = PRESETS.find(([n]) => n === s.value);
      if (preset) tiers.push({ name: preset[0], a: preset[1], n: 1 });
      s.value = "";
      return changed();
    }
    if (s.dataset.field === "a") { tiers[+s.dataset.i].a = +s.value; changed(); }
  });
  return () => listeners.delete(render);
}

function mountChaos(el, ctx) {
  el.innerHTML = `
  <style>
    .lab-chaos .year { display:grid; grid-template-columns:repeat(53, 1fr); gap:2px; margin-top:12px; }
    .lab-chaos .day { aspect-ratio:1; border-radius:2px; background:var(--ok-soft); }
    .lab-chaos .day.d1 { background:var(--warn); } .lab-chaos .day.d2 { background:var(--bad); }
  </style>
  <div class="lab-chaos">
    <p class="hint" style="margin:0">Uses the architecture you built above. Every simulated hour, each replica is independently down with probability (1 − its availability). The system is down for that hour if any tier has no replica up.</p>
    <div class="actions"><button class="btn" data-run>Simulate one year</button><span class="hint" data-arch style="margin:0"></span></div>
    <div class="year" data-year aria-label="One square per day; red means downtime that day"></div>
    <div class="stats" data-stats></div>
  </div>`;
  const arch = () => { $("[data-arch]", el).textContent = tiers.map((t) => `${t.name}×${t.n}`).join(" → "); };
  arch();
  listeners.add(arch);

  let running = false;
  $("[data-run]", el).addEventListener("click", async (e) => {
    if (running) return;
    running = true; e.target.disabled = true;
    const year = $("[data-year]", el);
    year.innerHTML = Array.from({ length: 365 }, () => '<i class="day"></i>').join("");
    const cells = [...year.children];
    let downHours = 0, outages = 0, prevDown = false;
    for (let d = 0; d < 365; d++) {
      let dayDown = 0;
      for (let h = 0; h < 24; h++) {
        const down = tiers.some((t) => {
          for (let k = 0; k < t.n; k++) if (Math.random() >= t.a) continue; else return false;
          return true; // every replica in this tier failed this hour
        });
        if (down) { dayDown++; downHours++; if (!prevDown) outages++; }
        prevDown = down;
      }
      if (dayDown) cells[d].classList.add(dayDown > 2 ? "d2" : "d1");
      if (d % 15 === 0) await sleep(16);
    }
    const measured = 1 - downHours / (365 * 24);
    $("[data-stats]", el).innerHTML = stat(pctStr(measured), "measured uptime") + stat(pctStr(totalAvail()), "formula predicts")
      + stat(`${downHours} h`, "hours down") + stat(outages, "separate outages");
    ctx.done();
    running = false; e.target.disabled = false;
  });
  return () => listeners.delete(arch);
}

export default {
  id: "availability",
  section: "Foundations",
  title: "Availability in nines",
  emoji: "🛟",
  minutes: 10,
  summary: "What 99.9% really allows, why chains get weaker and replicas get stronger, and the hidden catch of correlated failures.",
  primer: "availability-in-numbers",
  read,
  labs: [
    {
      title: "Architecture builder",
      intro: "Each column is a tier that requests pass through in series. Add replicas to a tier to put copies in parallel.",
      goal: "Reach at least <b>99.99%</b> total availability with three or more tiers.",
      mount: mountBuilder,
    },
    {
      title: "Chaos year",
      intro: "Let random failures loose on your architecture for a simulated year and compare the result with the formula.",
      goal: "Run one simulated year.",
      mount: mountChaos,
    },
  ],
  quiz: [
    {
      q: "Roughly how much downtime per year does 99.9% availability allow?",
      options: ["About 5 minutes", "About 53 minutes", "About 8.8 hours", "About 3.7 days"],
      answer: 2,
      why: "0.1% of 8,766 hours ≈ 8.8 hours. 99.99% is about 53 minutes; 99.999% about 5 minutes.",
    },
    {
      q: "A request passes through three components in series, each 99.9% available. What is the total?",
      options: ["99.9%", "About 99.7%", "About 99.9999%", "100%"],
      answer: 1,
      why: "Series multiplies: 0.999³ ≈ 0.997. A chain is weaker than its weakest link.",
    },
    {
      q: "Two independent replicas, each 99% available, either of which can serve. Total availability?",
      options: ["98%", "99%", "99.5%", "99.99%"],
      answer: 3,
      why: "Parallel: 1 − (0.01 × 0.01) = 0.9999.",
    },
    {
      q: "Your two database replicas sit in the same rack on the same power supply. What's wrong with the 'parallel' maths?",
      options: ["Nothing, the formula still holds", "Their failures are correlated, so the real availability is much lower than the formula says", "Parallel only applies to app servers", "Racks are always 100% available"],
      answer: 1,
      why: "The formula assumes independent failures. Shared racks, power, deploys or configs make replicas fail together.",
    },
    {
      q: "Your system is 99% available and you want 99.99%. Where should you add replicas first?",
      options: ["The tier with the highest availability", "The weakest tier", "Every tier equally", "The DNS"],
      answer: 1,
      why: "In series, the weakest tier dominates the product. Fix it first.",
    },
    {
      q: "Adding replicas raises availability. What new problem does it create?",
      options: ["Higher latency for every request", "Several copies of data that can disagree (consistency)", "Lower throughput", "Nothing, replicas are free"],
      answer: 1,
      why: "Replicas must be kept in sync, which leads straight to the consistency vs availability trade-off in CAP.",
    },
  ],
};
