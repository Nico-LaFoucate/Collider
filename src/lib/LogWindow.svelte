<script>
  import { tr } from "$lib/i18n";
  // "Launch with log…" from an app's menu: launches the app with everything it and Wine print shown here while it
  // runs (`neutron launch --console`, `--debug <channels>` when given). The text stays in memory: nothing reaches the
  // disk unless the user picks Save log…. Hiding the window while the app runs keeps collecting; the card's menu
  // shows it again. Styles are ReportDialog's (rd-*), without the backdrop, so the rest of Collider stays usable.
  import { onDestroy, tick } from "svelte";
  import { save } from "@tauri-apps/plugin-dialog";
  import { homeDir, join } from "@tauri-apps/api/path";
  import { launchAppWithLog, saveTextFile } from "$lib/api.js";
  import { createLogBuffer, appendLines, tailText, fullText, logFileName } from "$lib/log-buffer.js";

  // app = {id, name}; hidden: the card hid the window (it keeps collecting); onlaunched(pid): the app started, so the
  // card supervises it; onstart(): Launch was clicked; onended(): the launch ended (the app closed, or it failed); onhide(): Hide while it runs; onclose(): Close after it ended.
  let { app, prefix, hidden = false, onstart = null, onlaunched = null, onended = null, onhide = null, onclose = null } = $props();

  let channels = $state("");
  let phase = $state("ready");       // ready | starting | running | ended | failed
  let error = $state(null);
  let exitCode = $state(null);
  let notes = $state([]);
  let shown = $state("");
  let count = $state(0);
  let dropped = $state(0);
  let copied = $state(false);
  let copyFailed = $state(false);
  let savedTo = $state(null);
  let area = $state();
  let follow = true;                 // keep the view at the end unless the user scrolled up

  const buf = createLogBuffer();
  let frame = null;

  // Lines arrive in batches many times a second: redraw at most once a frame.
  function redraw() {
    if (frame) return;
    frame = requestAnimationFrame(async () => {
      frame = null;
      shown = tailText(buf);
      count = buf.lines.length + buf.dropped;
      dropped = buf.dropped;
      if (follow && area) { await tick(); area.scrollTop = area.scrollHeight; }
    });
  }
  onDestroy(() => { if (frame) cancelAnimationFrame(frame); });

  function onscroll() {
    if (area) follow = area.scrollTop + area.clientHeight >= area.scrollHeight - 24;
  }

  async function start() {
    phase = "starting"; error = null;
    onstart?.();
    try {
      const result = await launchAppWithLog(app.id, prefix, channels.trim(), (ev) => {
        if (ev.event === "output") { appendLines(buf, ev.lines); redraw(); }
        else if (ev.event === "launched") { phase = "running"; onlaunched?.(ev.pid); }
        else if (ev.event === "note" && ev.msg) notes = [...notes, ev.msg];
      });
      exitCode = result?.exit_code ?? null;
      phase = "ended";
    } catch (e) {
      error = String(e);
      phase = "failed";
    } finally {
      redraw();
      onended?.();
    }
  }

  const droppedNote = $derived(dropped ? $tr("The first {n} lines were dropped to keep memory use down.", { n: dropped }) : null);
  const text = () => fullText(buf, droppedNote);

  async function copy() {
    copied = copyFailed = false;
    try {
      await navigator.clipboard.writeText(text());
      copied = true;
    } catch {
      area?.focus();
      area?.select();
      try { copied = document.execCommand("copy"); } catch { copied = false; }
      copyFailed = !copied;
    }
  }

  async function saveLog() {
    savedTo = null; error = null;
    try {
      // In the home folder: with a bare name the dialog opens in Collider's working folder, which is wherever it
      // was started from.
      let defaultPath = logFileName(app.id);
      try { defaultPath = await join(await homeDir(), defaultPath); } catch { /* the bare name */ }
      const path = await save({ defaultPath, title: $tr("Save log…"),
                                filters: [{ name: "Log", extensions: ["log", "txt"] }] });
      if (!path) return;
      await saveTextFile(path, text());
      savedTo = path;
    } catch (e) { error = String(e); }
  }

  const live = $derived(phase === "starting" || phase === "running");
  function onkeydown(e) { if (e.key === "Escape" && !hidden) (live ? onhide : onclose)?.(); }
</script>

<svelte:window {onkeydown} />

<div class="lw" class:hidden role="dialog" aria-labelledby="lw-title-{app.id}">
  <div class="rd">
    <div class="rd-title" id="lw-title-{app.id}">{$tr("{name} — log", { name: app.name })}</div>

    {#if phase === "ready"}
      <div class="rd-line">{$tr("Shows everything {name} and Wine print while it runs. Nothing is written to disk unless you save it.", { name: app.name })}</div>
      <label class="rd-line" for="lw-ch-{app.id}">{$tr("Wine debug channels (optional)")}</label>
      <input id="lw-ch-{app.id}" class="lw-input" bind:value={channels} spellcheck="false" autocomplete="off"
             placeholder={$tr("e.g. +tooltips,+listview")}
             onkeydown={(e) => { if (e.key === "Enter") start(); }} />
      <div class="rd-line muted">{$tr("Traces get large quickly: name only the channels you need.")}</div>
    {:else}
      <div class="rd-line" class:muted={!live}>
        {#if phase === "starting"}{$tr("Starting…")}
        {:else if phase === "running"}{$tr("Running · {n} lines", { n: count })}
        {:else if phase === "ended"}{exitCode === null ? $tr("{name} closed.", { name: app.name })
                                     : $tr("{name} closed (exit code {code}).", { name: app.name, code: exitCode })}
        {/if}
      </div>
      {#if error}<div class="rd-warn">⚠ {error}</div>{/if}
      {#each notes as n}<div class="rd-line muted">{n}</div>{/each}
      {#if dropped}<div class="rd-line muted">{droppedNote}</div>{/if}
      <textarea class="rd-text" readonly bind:this={area} value={shown} spellcheck="false" {onscroll}
                placeholder={live ? $tr("Waiting for output…") : ""}></textarea>
      {#if copied}
        <div class="rd-line ok">{$tr("Copied.")}</div>
      {:else if copyFailed}
        <div class="rd-warn">{$tr("Could not copy it. Select the text above and copy it with Ctrl+C.")}</div>
      {/if}
      {#if savedTo}<div class="rd-line ok">{$tr("Saved to {path}", { path: savedTo })}</div>{/if}
    {/if}

    <div class="rd-actions">
      {#if phase === "ready"}
        <button class="rd-primary" onclick={start}>{$tr("Launch")}</button>
        <button class="rd-ghost" onclick={() => onclose?.()}>{$tr("Close")}</button>
      {:else}
        <button class="rd-primary" disabled={!count} onclick={copy}>{$tr("Copy")}</button>
        <button class="rd-ghost" disabled={!count} onclick={saveLog}>{$tr("Save log…")}</button>
        {#if live}
          <button class="rd-ghost" onclick={() => onhide?.()}>{$tr("Hide")}</button>
        {:else}
          <button class="rd-ghost" onclick={() => onclose?.()}>{$tr("Close")}</button>
        {/if}
      {/if}
    </div>
  </div>
</div>

<style>
  /* ReportDialog's panel, docked bottom-right with no backdrop: the app and the rest of Collider stay usable. */
  .lw { position: fixed; right: 24px; bottom: 24px; z-index: 150; width: min(760px, calc(100vw - 48px)); }
  .lw.hidden { display: none; }
  .lw-input { padding: 10px 12px; border-radius: 10px; background: rgba(var(--fg-rgb),0.07); color: var(--fg);
              border: none; font: 13px/1.4 var(--mono); }
  .lw-input:focus-visible { outline: 2px solid rgba(var(--accent-rgb), 0.6); }
  .rd { width: 100%; max-width: 760px; max-height: calc(100vh - 48px);
        padding: 24px; border-radius: 16px; background: var(--dialog-bg);
        box-shadow: 0 0 0 1px rgba(0,0,0,0.2), 0 12px 40px rgba(0,0,0,0.5);
        display: flex; flex-direction: column; gap: 10px; color: var(--fg); min-height: 0; animation: pop 240ms var(--ease); }
  .rd-title { font-size: 19px; font-weight: 800; text-align: center; margin-bottom: 2px; }
  .rd-line { font-size: 14px; color: rgba(var(--fg-rgb),0.8); line-height: 1.5; }
  .rd-line.muted { color: var(--dim); }
  .rd-line.ok { color: var(--success); }
  .rd-warn { font-size: 13.5px; line-height: 1.5; padding: 10px 12px; border-radius: 10px;
             background: rgba(205,147,9,0.18); color: #ffe2a8; }
  .rd-text { flex: 1; min-height: 240px; height: 46vh; resize: none; padding: 12px 14px; border-radius: 10px;
             background: rgba(var(--fg-rgb),0.05); border: none; color: var(--fg); outline: none;
             font: 12.5px/1.45 var(--mono); white-space: pre; overflow: auto; }
  .rd-actions { display: flex; gap: 10px; margin-top: 10px; }
  .rd-primary, .rd-ghost { flex: 1; min-height: 40px; padding: 8px 14px; border: none; border-radius: 10px;
                           font-size: 14px; font-weight: 700; cursor: pointer; transition: background-color 160ms ease; }
  .rd-primary { background: var(--accent-bg); color: #fff; }
  .rd-primary:hover:not(:disabled) { background: var(--accent-bg-hover); }
  .rd-ghost { background: var(--btn-bg); color: var(--fg); }
  .rd-ghost:hover:not(:disabled) { background: var(--btn-hover); }
  .rd-primary:disabled, .rd-ghost:disabled { opacity: 0.5; cursor: default; }
</style>
