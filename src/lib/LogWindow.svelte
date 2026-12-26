<script>
  import { tr } from "$lib/i18n";
  // "Launch with log…" from an app's menu: launches the app with everything it and Wine print shown here while it
  // runs (`neutron launch --console`, `--debug <channels>` when given). The text stays in memory: nothing reaches the
  // disk unless the user picks Save log…. Hiding the window while the app runs keeps collecting; its bar
  // (LogHost) and the card's menu show it again. Styles are ReportDialog's (rd-*), without the backdrop, so the rest of Collider stays usable.
  import { onDestroy, tick } from "svelte";
  import { save } from "@tauri-apps/plugin-dialog";
  import { homeDir, join } from "@tauri-apps/api/path";
  import { launchAppWithLog, saveTextFile } from "$lib/api.js";
  import { logChannels } from "$lib/log-sessions.js";
  import { createLogBuffer, appendLines, tailText, fullText, logFileName } from "$lib/log-buffer.js";

  // app = {id, name}; hidden: only its bar shows (it keeps collecting); onlaunched(pid): the app started, so the
  // card supervises it; onstart(): Launch was clicked; onended(): the launch ended (the app closed, or it failed); onhide(): Hide while it runs; onclose(): Close after it ended.
  let { app, prefix, hidden = false, onstart = null, onlaunched = null, onended = null, onhide = null, onclose = null } = $props();

  let channels = $state("");
  let fixme = $state(false);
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
      const result = await launchAppWithLog(app.id, prefix, logChannels(channels, fixme), (ev) => {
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
      <label class="lw-check"><input type="checkbox" bind:checked={fixme} />
        {$tr("Show everything plain Wine prints, including features it lacks (fixme)")}</label>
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
  /* ReportDialog's panel, docked bottom-right by LogHost with no backdrop: the app and the rest of Collider stay usable. */
  .lw { width: min(760px, calc(100vw - 48px)); display: flex; min-height: 0; }
  .lw.hidden { display: none; }
  .lw-check { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: rgba(255,255,255,0.7); cursor: pointer; }
  .lw-input { padding: 8px 10px; border-radius: 8px; background: rgba(0,0,0,0.35); color: #e8e8ec;
              border: 1px solid rgba(255,255,255,0.10); font: 12px/1.4 ui-monospace, "JetBrains Mono", "DejaVu Sans Mono", monospace; }
  /* Below: ReportDialog.svelte's rd-* rules, verbatim except the panel's height (it docks, it does not center). */
  .rd { width: 100%; 
        padding: 20px 22px; border-radius: 12px; background: #17171c;
        border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 18px 48px -12px rgba(0,0,0,0.8);
        display: flex; flex-direction: column; gap: 9px; color: #e8e8ec; min-height: 0; }
  .rd-title { font-size: 15px; font-weight: 600; color: #f0f0f2; margin-bottom: 2px; }
  .rd-line { font-size: 12.5px; color: rgba(255,255,255,0.7); line-height: 1.5; }
  .rd-line.muted { color: rgba(255,255,255,0.45); }
  .rd-line.ok { color: #7ee2a8; }
  .rd-warn { font-size: 12.5px; line-height: 1.5; padding: 9px 11px; border-radius: 8px;
             background: rgba(239,159,39,0.10); border: 1px solid rgba(239,159,39,0.28); color: #f2c374; }
  .rd-text { flex: 0 1 46vh; min-height: 120px; resize: none; padding: 10px 12px; border-radius: 8px;
             background: rgba(0,0,0,0.35); border: 1px solid rgba(255,255,255,0.10); color: #d8d8de;
             font: 11.5px/1.45 ui-monospace, "JetBrains Mono", "DejaVu Sans Mono", monospace; white-space: pre;
             overflow: auto; }
  .rd-actions { display: flex; gap: 9px; margin-top: 8px; }
  .rd-primary { padding: 8px 16px; border-radius: 9px; border: 1px solid rgba(49,168,255,0.4);
                background: rgba(49,168,255,0.16); color: #8fd0ff; font-size: 13px; font-weight: 600; cursor: pointer; }
  .rd-primary:hover:not(:disabled) { background: rgba(49,168,255,0.24); }
  .rd-ghost { padding: 8px 14px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.16);
              background: rgba(255,255,255,0.05); color: #e8e8ec; font-size: 12.5px; cursor: pointer; }
  .rd-primary:disabled, .rd-ghost:disabled { opacity: 0.45; cursor: default; }
</style>
