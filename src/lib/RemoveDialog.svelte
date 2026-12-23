<script>
  import { tr } from "$lib/i18n";
  // "Remove…" from an Adobe app's menu (Neutron Discussion #73). Collider runs Mud Hut and shows what
  // it says; Mud Hut does the removal and makes every decision (`mudhut remove`, Adobe's own
  // uninstaller, settings kept, refused while an Adobe app in the prefix is open).
  //
  // On open: `mudhut remove --dry-run` (what it would remove, nothing changes) and a local re-read
  // of the prefix (which Adobe apps are open NOW), as the update dialog does. Remove runs the real
  // thing; when it has removed the app the page refreshes the app list behind this dialog
  // (`onremoved`), which stays open with the outcome until closed.
  import { onMount } from "svelte";
  import { upd, check } from "$lib/updates.svelte.js";
  import { removeAdobeApp } from "$lib/api.js";
  import { removeOutcome, removeDialogModel, stageText } from "$lib/app-remove.js";

  // req = { prefix, app: {id, name}, row (Mud Hut's row for the card's install), version (--version or null) }
  let { req, prefixName, onremoved = null, onclose } = $props();

  let phase = $state("checking");     // checking | ready | removing | done
  let dry = $state(null);
  let result = $state(null);
  let progress = $state(null);
  let rechecking = $state(false);
  const appsRunning = $derived(rechecking ? [] : (upd.prefixes[req.prefix]?.apps_running ?? []));
  const m = $derived(removeDialogModel({ name: req.app.name, prefixName, row: req.row, phase, dry, result,
                                         appsRunning, progress, version: req.version }, $tr));

  async function recheck() {
    rechecking = true;
    try { await check([req.prefix], { offline: true, partial: true }); }
    finally { rechecking = false; }
  }

  onMount(async () => {
    recheck();
    try {
      dry = removeOutcome(await removeAdobeApp({ app: req.app.id, prefix: req.prefix, version: req.version, dryRun: true }));
    } catch (e) { dry = removeOutcome(null, e); }
    phase = "ready";
  });

  async function confirm() {
    if (!m.canConfirm || rechecking) return;
    phase = "removing"; progress = null;
    try {
      const r = await removeAdobeApp({ app: req.app.id, prefix: req.prefix, version: req.version,
                                      onEvent: (ev) => { const s = stageText(ev, $tr); if (s) progress = s; } });
      result = removeOutcome(r);
    } catch (e) { result = removeOutcome(null, e); }
    phase = "done";
    // Mud Hut may have changed the prefix even on a failure (prefix_changed); re-read it either way
    // unless it said nothing changed.
    if (result.state === "removed" || result.prefixChanged !== false) onremoved?.();
  }

  function close() { if (m.canCancel) onclose?.(); }
  function onkeydown(e) { if (e.key === "Escape") close(); }
</script>

<svelte:window {onkeydown} />

<div class="ud-back">
  <div class="ud" role="alertdialog" aria-modal="true" aria-labelledby="rm-title">
    <div class="ud-title" id="rm-title">{m.title}</div>
    {#each m.lines as line}
      <div class="ud-line" class:muted={m.busy}>{line}</div>
    {/each}
    {#if m.folder}
      <div class="ud-line">{$tr('Its folder:')} <code class="ud-path">{m.folder}</code></div>
    {/if}
    {#if m.busy}
      <div class="progress"><div class="indet" style="width: 100%"></div></div>
    {/if}
    {#if phase === "ready" && rechecking}
      <div class="ud-line muted">{$tr('Checking which Adobe apps are open…')}</div>
    {:else if m.block}
      <div class="ud-block" class:bad={m.blockCls === "bad"}>
        {m.block}
        {#if phase === "ready" && appsRunning.length}
          <button class="ud-link" onclick={recheck}>{$tr('Check again')}</button>
        {/if}
      </div>
    {/if}

    <div class="ud-actions">
      {#if phase === "ready" && dry?.state === "ready"}
        <button class="btn destructive" disabled={!m.canConfirm || rechecking} onclick={confirm}>{m.confirm}</button>
      {/if}
      <button class="btn" disabled={!m.canCancel} onclick={close}>{m.cancel}</button>
    </div>
  </div>
</div>

<style>
  /* UpdateDialog's look; the buttons and the progress bar are app.css's. */
  .ud-back { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.5); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px);
             display: flex; align-items: center; justify-content: center; padding: 24px; animation: fade 160ms ease; }
  .ud { width: 100%; max-width: 440px; max-height: calc(100vh - 48px); overflow-y: auto;
        padding: 26px 24px 22px; border-radius: 16px; background: var(--dialog-bg);
        box-shadow: 0 0 0 1px rgba(0,0,0,0.2), 0 12px 40px rgba(0,0,0,0.5);
        display: flex; flex-direction: column; gap: 10px; color: var(--fg); animation: pop 240ms var(--ease); }
  .ud-title { font-size: 19px; font-weight: 800; text-align: center; margin-bottom: 2px; }
  .ud-line { font-size: 14px; color: rgba(var(--fg-rgb),0.8); line-height: 1.5; }
  .ud-line.muted { color: var(--dim); }
  .ud-block { font-size: 13.5px; line-height: 1.5; padding: 10px 12px; border-radius: 10px;
              background: rgba(205,147,9,0.18); color: #ffe2a8; }
  .ud-link { background: none; border: none; padding: 0; margin-left: 4px; color: var(--accent);
             font-size: 13.5px; cursor: pointer; text-decoration: underline; }
  .ud-actions { display: flex; gap: 10px; margin-top: 12px; }
  .ud-actions > .btn { flex: 1; min-height: 40px; border-radius: 10px; }
  .ud-path { font-size: 12.5px; word-break: break-all; user-select: text; -webkit-user-select: text; }
  .ud-block.bad { background: rgba(192,28,40,0.18); color: var(--error); }
</style>
