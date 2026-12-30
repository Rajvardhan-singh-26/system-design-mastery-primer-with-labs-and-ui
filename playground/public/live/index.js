// Live (Docker-backed) labs per lesson id. app.js appends these to each lesson's labs.
// Each file default-exports an array of lab objects (same contract as lessons/README.md).
const FILES = [
  "scalability", "availability", "cap", "estimation",
  "dns-cdn", "load-balancing", "caching", "databases",
  "async", "reliability", "patterns", "url-shortener",
];

export async function loadLiveLabs() {
  const settled = await Promise.allSettled(FILES.map((f) => import(`./${f}.js`)));
  const byLesson = {}, errors = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled" && Array.isArray(r.value.default)) byLesson[FILES[i]] = r.value.default;
    else errors.push(`live/${FILES[i]}.js${r.status === "rejected" ? ` (${r.reason?.message ?? r.reason})` : ""}`);
  });
  return { byLesson, errors };
}
