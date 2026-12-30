// Shared helpers for live (Docker-backed) labs. See ./README.md for the endpoints.
import { $, esc, chip } from "../lib.js";

export const APPS = ["app1", "app2", "app3"];
export const APP_COLORS = { app1: "var(--info)", app2: "var(--warn)", app3: "var(--ok)", error: "var(--bad)" };

let cached = null, cachedAt = 0;
// Cached for 2 s so several labs on one page don't all hit Docker at once.
export async function liveStatus(ctx, { fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cachedAt < 2000) return cached;
  cached = await ctx.api("/api/live/status");
  cachedAt = Date.now();
  return cached;
}

// Renders a banner into `slot` until Docker and the `needed` services are running.
// Resolves true once ready (immediately if already ready). The banner offers a Start button.
export async function liveGuard(slot, ctx, needed = ["lb", "app1", "app2", "app3", "redis", "db"]) {
  const check = async (fresh) => {
    const s = await liveStatus(ctx, { fresh });
    const missing = s.docker ? s.containers.filter((c) => needed.includes(c.service) && c.state !== "running").map((c) => c.service) : needed;
    return { s, missing };
  };
  try {
    let { s, missing } = await check(false);
    if (s.docker && !missing.length) { slot.innerHTML = ""; return true; }
    return await new Promise((resolve) => {
      const render = () => {
        slot.innerHTML = `<div class="pitfall" style="margin:0 0 12px">${!s.docker
          ? `Docker isn't reachable. Open <b>Docker Desktop</b>, wait for "Engine running", then press Retry.`
          : `This live lab needs these containers running: ${missing.map((m) => chip(m, "bad")).join(" ")}`}
          <div class="actions" style="margin-top:8px">${s.docker ? `<button class="btn small" data-live-up>Start the Docker stack</button>` : ""}
          <button class="btn ghost small" data-live-retry>Retry</button><span class="hint" data-live-msg style="margin:0"></span></div></div>`;
      };
      render();
      let timer = null;
      const done = () => { clearInterval(timer); slot.innerHTML = ""; resolve(true); };
      const poll = async () => {
        ({ s, missing } = await check(true));
        if (s.docker && !missing.length) return done();
        render();
        const msg = $("[data-live-msg]", slot);
        if (msg && s.job?.running) msg.textContent = "Starting… the first start downloads images and can take a few minutes.";
      };
      slot.addEventListener("click", async (e) => {
        if (e.target.closest("[data-live-up]")) {
          try { await ctx.api("/api/live/up", {}); } catch (err) { /* already running is fine */ }
          clearInterval(timer);
          timer = setInterval(poll, 2500);
          ctx.onCleanup(() => clearInterval(timer));
          poll();
        }
        if (e.target.closest("[data-live-retry]")) poll();
      });
    });
  } catch (err) {
    slot.innerHTML = `<div class="err">Couldn't reach the playground server: ${esc(err.message)}</div>`;
    return false;
  }
}

// One coloured square per response, in order (who answered / cache hit…).
export const squares = (items, colorOf, titleOf = (x) => x) =>
  `<div style="display:flex;flex-wrap:wrap;gap:3px">${items.map((x) => `<i title="${esc(titleOf(x))}" style="width:12px;height:12px;border-radius:2px;background:${colorOf(x)}"></i>`).join("")}</div>`;

export const fmtUs = (us) => (us >= 1000 ? `${(us / 1000).toFixed(us >= 10000 ? 0 : 1)} ms` : us >= 1 ? `${us.toFixed(us >= 100 ? 0 : 1)} µs` : `${(us * 1000).toFixed(0)} ns`);

// The "🐳 Live" marker labs put in front of their title.
export const LIVE = "🐳 Live: ";
