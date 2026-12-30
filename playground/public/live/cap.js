import { $, esc, busy, chip } from "../lib.js";
import { LIVE, liveGuard } from "./common.js";

export default [
  {
    title: `${LIVE}partition a real Redis replica`,
    intro: "A real Redis primary replicates to a real replica. <b>Partition</b> disconnects the replica's container from the Docker network: a genuine network split. Then choose what the primary does about it.",
    goal: "During a partition, see ① a <b>stale read</b> from the replica in AP mode and ② a <b>rejected write</b> (NOREPLICAS) in CP mode, then ③ <b>heal</b> and watch the replica catch up.",
    async mount(el, ctx) {
      const slot = document.createElement("div");
      el.append(slot);
      if (!(await liveGuard(slot, ctx, ["redis", "redis-replica"]))) return;
      const seen = { stale: false, rejected: false, converged: false };
      let state = null, lastWrite = null, wasStale = false;
      const body = document.createElement("div");
      el.append(body);
      body.innerHTML = `
        <div class="grid2" data-nodes></div>
        <div class="actions">
          <span class="hint" style="margin:0">Mode:</span>
          <button class="btn ghost small" data-mode="ap">AP: always accept writes</button>
          <button class="btn ghost small" data-mode="cp">CP: refuse writes without a replica</button>
        </div>
        <div class="actions">
          <button class="btn ghost" data-part="on">✂ Partition the replica</button>
          <button class="btn ghost" data-part="off">🔗 Heal</button>
          <button class="btn ghost small" data-reset>Reset (heal + AP)</button>
        </div>
        <div class="row" style="margin-top:6px">
          <div><label for="lc-key">Key</label><input id="lc-key" class="mono" value="balance"></div>
          <div><label for="lc-val">Value</label><input id="lc-val" class="mono" value="100"></div>
        </div>
        <div class="actions">
          <button class="btn" data-write>Write to primary</button>
          <button class="btn ghost" data-read="primary">Read primary</button>
          <button class="btn ghost" data-read="replica">Read replica</button>
          <button class="btn ghost" data-read="both">Read both</button>
        </div>
        <div class="actions"><span data-goals></span></div>
        <div class="err" data-err></div>
        <div class="log" data-log style="margin-top:8px"><div class="empty">Results appear here.</div></div>
        <p class="hint" style="margin-top:10px">In CP mode the primary refuses writes once the replica has been silent for more than <b>3 seconds</b>, so wait a few seconds after partitioning.
        The replica keeps answering reads during the split, but with old data.</p>`;
      const err = (m) => ($("[data-err]", body).textContent = m);
      const logLine = (html) => {
        const log = $("[data-log]", body);
        if (log.querySelector(".empty")) log.innerHTML = "";
        log.insertAdjacentHTML("afterbegin", `<div>${new Date().toLocaleTimeString()} · ${html}</div>`);
      };
      const goals = () => {
        $("[data-goals]", body).innerHTML = chip(`① stale read (AP) ${seen.stale ? "✓" : ""}`, seen.stale ? "ok" : "") +
          chip(`② rejected write (CP) ${seen.rejected ? "✓" : ""}`, seen.rejected ? "ok" : "") + chip(`③ converged after heal ${seen.converged ? "✓" : ""}`, seen.converged ? "ok" : "");
        if (seen.stale && seen.rejected && seen.converged) ctx.done();
      };
      const renderState = () => {
        if (!state) return;
        const p = state.primary, r = state.replica;
        $("[data-nodes]", body).innerHTML = `
          <div class="node ok" style="text-align:left"><b>Primary</b> <span class="mono hint">redis</span><br>
            role ${esc(p.role ?? "?")} · replicas connected: <b>${p.connectedReplicas}</b><br><span class="mono hint">offset ${p.offset}</span></div>
          <div class="node ${state.partitioned ? "down" : "ok"}" style="text-align:left"><b>Replica</b> <span class="mono hint">redis-replica</span>
            ${state.partitioned ? chip("partitioned", "bad") : chip("connected", "ok")}<br>
            link: <b>${esc(r.linkStatus ?? "?")}</b> · last heard ${esc(r.lastIoSecondsAgo ?? "?")} s ago<br><span class="mono hint">offset ${r.offset}</span></div>`;
        body.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("ghost", b.dataset.mode !== state.mode));
      };
      const refresh = async () => {
        try { state = await ctx.api("/api/live/cap/state"); renderState(); } catch (x) { err(x.message); }
      };
      const poll = setInterval(refresh, 2000);
      ctx.onCleanup(() => clearInterval(poll));
      await refresh();
      goals();

      const read = async (node) => {
        const r = await ctx.api("/api/live/cap/read", { node, key: $("#lc-key", body).value });
        return r.value;
      };
      const judgeReads = (pv, rv) => {
        const stale = pv !== null && rv !== pv;
        if (stale && state?.partitioned && state?.mode === "ap") { seen.stale = true; wasStale = true; }
        if (stale) wasStale = true;
        if (!stale && wasStale && !state?.partitioned && lastWrite !== null && rv === lastWrite) seen.converged = true;
        goals();
      };

      body.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        busy(b, async () => {
          err("");
          try {
            if (b.dataset.mode) {
              state = await ctx.api("/api/live/cap/mode", { mode: b.dataset.mode });
              logLine(`mode → <b>${b.dataset.mode.toUpperCase()}</b>`);
            } else if (b.dataset.part) {
              state = await ctx.api("/api/live/cap/partition", { on: b.dataset.part === "on" });
              logLine(b.dataset.part === "on" ? "✂ replica disconnected from the network" : "🔗 replica reconnected: it will resync from the primary");
            } else if (b.dataset.reset !== undefined) {
              await ctx.api("/api/live/cap/partition", { on: false });
              state = await ctx.api("/api/live/cap/mode", { mode: "ap" });
              logLine("reset: healed, AP mode");
            } else if (b.dataset.write !== undefined) {
              const value = $("#lc-val", body).value;
              const r = await ctx.api("/api/live/cap/write", { key: $("#lc-key", body).value, value });
              if (r.ok) { lastWrite = value; logLine(`write <b>${esc(value)}</b> → ${chip("OK", "ok")} <span class="hint">${r.ms} ms</span>`); }
              else {
                logLine(`write <b>${esc(value)}</b> → ${chip("rejected", "bad")} <span class="mono">${esc(r.reply)}</span>`);
                if (/NOREPLICAS/.test(r.reply) && state?.mode === "cp") { seen.rejected = true; goals(); }
              }
            } else if (b.dataset.read) {
              const which = b.dataset.read;
              const pv = which !== "replica" ? await read("primary") : null;
              const rv = which !== "primary" ? await read("replica") : null;
              if (which === "both") {
                const same = pv === rv;
                logLine(`read primary = <b class="mono">${esc(pv ?? "null")}</b>, replica = <b class="mono">${esc(rv ?? "null")}</b> ${same ? chip("consistent", "ok") : chip("stale replica", "warn")}`);
                judgeReads(pv, rv);
              } else if (which === "primary") logLine(`read primary = <b class="mono">${esc(pv ?? "null")}</b>`);
              else {
                logLine(`read replica = <b class="mono">${esc(rv ?? "null")}</b>${lastWrite !== null && rv !== lastWrite ? ` ${chip(`stale: last write was ${lastWrite}`, "warn")}` : ""}`);
                if (lastWrite !== null) judgeReads(lastWrite, rv);
              }
            }
            renderState();
          } catch (x) { err(x.message); }
        });
      });
    },
  },
];
