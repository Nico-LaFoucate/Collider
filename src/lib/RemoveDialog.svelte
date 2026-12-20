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
      <div class="ud-bar"><div class="ud-fill"></div></div>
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
        <button class="ud-danger" disabled={!m.canConfirm || rechecking} onclick={confirm}>{m.confirm}</button>
      {/if}
      <button class="ud-ghost" disabled={!m.canCancel} onclick={close}>{m.cancel}</button>
    </div>
  </div>
</div>

<style>
  /* UpdateDialog's panel, lines and buttons; the confirm is the danger ghost button of the page's
     "Move to trash" dialog. */
  .ud-back { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.55);
             display: flex; align-items: center; justify-content: center; padding: 24px; }
  .ud { width: 100%; max-width: 460px; max-height: calc(100vh - 48px); overflow-y: auto;
        padding: 20px 22px; border-radius: 12px; background: #17171c;
        border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 18px 48px -12px rgba(0,0,0,0.8);
        display: flex; flex-direction: column; gap: 9px; color: #e8e8ec; }
  .ud-title { font-size: 15px; font-weight: 600; color: #f0f0f2; margin-bottom: 2px; }
  .ud-line { font-size: 12.5px; color: rgba(255,255,255,0.7); line-height: 1.5; }
  .ud-line.muted { color: rgba(255,255,255,0.45); }
  .ud-path { font-size: 11.5px; word-break: break-all; user-select: text; -webkit-user-select: text; }
  .ud-bar { height: 4px; border-radius: 3px; background: rgba(255,255,255,0.1); overflow: hidden; }
  .ud-fill { height: 100%; width: 100%; background: rgba(255,255,255,0.6); opacity: 0.5; animation: pulse 1.6s infinite; }
  .ud-block { font-size: 12.5px; line-height: 1.5; padding: 9px 11px; border-radius: 8px;
              background: rgba(239,159,39,0.10); border: 1px solid rgba(239,159,39,0.28); color: #f2c374;
              word-break: break-word; }
  .ud-block.bad { background: rgba(226,75,74,0.10); border-color: rgba(226,75,74,0.28); color: #ff9b9b; }
  .ud-link { background: none; border: none; padding: 0; margin-left: 4px; color: #8fd0ff;
             font-size: 12.5px; cursor: pointer; text-decoration: underline; }
  .ud-actions { display: flex; gap: 9px; margin-top: 8px; }
  .ud-ghost, .ud-danger { padding: 8px 14px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.16);
              background: rgba(255,255,255,0.05); color: #e8e8ec; font-size: 12.5px; cursor: pointer; }
  .ud-danger:hover:not(:disabled) { color: #ff6b6b; border-color: rgba(255,107,107,0.4); }
  .ud-ghost:disabled, .ud-danger:disabled { opacity: 0.45; cursor: default; }
  @keyframes pulse { 0%,100% { opacity: 0.5; } 50% { opacity: 0.2; } }
</style>
