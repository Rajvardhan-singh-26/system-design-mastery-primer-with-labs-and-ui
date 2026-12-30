// Shared helpers for the app shell and every lesson/lab. No dependencies.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const rand = (lo, hi) => lo + Math.random() * (hi - lo);
export const randInt = (lo, hi) => Math.floor(rand(lo, hi + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const fmt = (n, digits = 0) => Number(n).toLocaleString(undefined, { maximumFractionDigits: digits });

// Calls the playground server. GET when body is undefined, POST JSON otherwise.
export async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// Disables a button while an async action runs.
export async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } finally { if (btn) btn.disabled = false; }
}

// Builds an element from an HTML string (first element child).
export function html(str) {
  const t = document.createElement("template");
  t.innerHTML = str.trim();
  return t.content.firstElementChild;
}

// Small markup snippets that use the shared CSS classes.
export const stat = (value, label) => `<div class="stat"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
export const chip = (text, kind = "") => `<span class="chip ${kind}">${esc(text)}</span>`;
export const bar = (label, value, max, { unit = "", kind = "" } = {}) =>
  `<div class="barrow"><span>${esc(label)}</span><div class="bartrack"><div class="bar ${kind}" style="width:${max ? clamp((value / max) * 100, 0, 100) : 0}%"></div></div><span class="mono">${esc(fmt(value, 1))}${esc(unit)}</span></div>`;

// A labelled range slider. Returns markup; read the value with Number(input.value).
export const slider = (id, label, { min, max, step = 1, value, unit = "" }) =>
  `<div class="slider"><label for="${id}">${esc(label)} <output id="${id}-out">${esc(value)}${esc(unit)}</output></label>
   <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}" data-unit="${esc(unit)}"></div>`;

// Keeps every slider's <output> in sync inside `root`. Call once after mounting.
export function wireSliders(root) {
  root.addEventListener("input", (e) => {
    const t = e.target;
    if (t.type === "range") {
      const out = root.querySelector(`#${CSS.escape(t.id)}-out`);
      if (out) out.textContent = t.value + (t.dataset.unit || "");
    }
  });
}

// requestAnimationFrame loop with delta time (seconds). Returns stop().
export function ticker(fn) {
  let last = performance.now(), id = 0, running = true;
  const loop = (now) => {
    if (!running) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    fn(dt, now);
    id = requestAnimationFrame(loop);
  };
  id = requestAnimationFrame(loop);
  return () => { running = false; cancelAnimationFrame(id); };
}

// Per-browser storage that never throws (private windows, blocked storage).
export const store = {
  get(key, dflt) { try { const v = localStorage.getItem(key); return v === null ? dflt : JSON.parse(v); } catch { return dflt; } },
  set(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} },
};
