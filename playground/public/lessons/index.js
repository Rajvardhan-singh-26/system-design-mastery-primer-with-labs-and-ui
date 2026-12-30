// Course order. Each file default-exports one lesson object (see ./README.md for the contract).
export const SECTIONS = ["Foundations", "Building blocks", "Reliability & patterns", "Put it together", "Live infrastructure"];

const FILES = [
  "scalability", "availability", "cap", "estimation",          // Foundations
  "dns-cdn", "load-balancing", "caching", "databases",          // Building blocks
  "async", "reliability", "patterns",                           // Reliability & patterns
  "url-shortener",                                              // Put it together
  "live-infra",                                                 // Live infrastructure (Docker)
];

// Loads every lesson; a lesson that fails to import is reported instead of breaking the app.
export async function loadLessons() {
  const settled = await Promise.allSettled(FILES.map((f) => import(`./${f}.js`)));
  const lessons = [], errors = [];
  settled.forEach((r, i) => {
    if (r.status === "fulfilled" && r.value.default) lessons.push(r.value.default);
    else errors.push(`${FILES[i]}.js${r.status === "rejected" ? ` (${r.reason?.message ?? r.reason})` : ""}`);
  });
  return { lessons, errors };
}
