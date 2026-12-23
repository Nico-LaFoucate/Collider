<script>
  import { tr, locale } from "$lib/i18n";
  // Remove on a row of the Plugins page. Collider runs `neutron plugins remove` and shows what it says; the
  // CLI does the removal and makes every decision (trash or uninstaller, what it refuses and why).
  //
  // On open: `--dry-run` (the same checks, nothing changes). Remove runs the real thing; the page then reads
  // the list again behind this dialog (`onremoved`), which stays open with the outcome until closed, as
  // RemoveDialog does for an Adobe app.
  import { onMount } from "svelte";
  import { pluginsRemove } from "$lib/api.js";
  import { pluginOutcome, pluginRemoveModel } from "$lib/plugin-remove.js";

  // item = the row's entry in `plugins list`'s items: { id, kind, name, path }
  let { item, prefix, prefixName, onremoved = null, onclose } = $props();

  let target = $state(null);          // what is removed: the row's item, or the program it belongs to
  let phase = $state("checking");     // checking | ready | removing | done
  let dry = $state(null);
  let result = $state(null);
  const m = $derived(pluginRemoveModel({ item: target ?? item, prefixName, phase, dry, result }, $tr, $locale));

  async function run(dryRun) {
    try { return pluginOutcome(await pluginsRemove(prefix, (target ?? item).id, dryRun)); }
    catch (e) { return pluginOutcome(null, e); }
  }
  async function ask() {
    phase = "checking"; dry = null; result = null;
    dry = await run(true);
    phase = "ready";
  }
  onMount(ask);

  function instead() { target = { ...m.instead, kind: "program" }; ask(); }

  async function confirm() {
    if (!m.canConfirm) return;
    phase = "removing";
    result = await run(false);
    phase = "done";
    onremoved?.();                    // also after a failure: an uninstaller may have changed something
  }

  function close() { if (m.canCancel) onclose?.(); }
  function onkeydown(e) { if (e.key === "Escape") close(); }
</script>

<svelte:window {onkeydown} />

<div class="ud-back">
  <div class="ud" role="alertdialog" aria-modal="true" aria-labelledby="prm-title">
    <div class="ud-title" id="prm-title">{m.title}</div>
    {#each m.lines as line}
      <div class="ud-line" class:muted={m.busy}>{line}</div>
    {/each}
    {#if m.path}
      <div class="ud-line">{$tr('Where it is:')} <code class="ud-path">{m.path}</code></div>
    {/if}
    {#if m.busy}
      <div class="ud-bar"><div class="ud-fill"></div></div>
    {/if}
    {#if m.block}
      <div class="ud-block">
        {m.block}
        {#if m.recheck}<button class="ud-link" onclick={ask}>{$tr('Check again')}</button>{/if}
        {#if m.instead}<button class="ud-link" onclick={instead}>{$tr('Uninstall {name}…', { name: m.instead.name })}</button>{/if}
      </div>
    {/if}

    <div class="ud-actions">
      {#if m.canConfirm}
        <button class="ud-danger" onclick={confirm}>{m.confirm}</button>
      {/if}
      <button class="ud-ghost" disabled={!m.canCancel} onclick={close}>{m.cancel}</button>
    </div>
  </div>
</div>

<style>
  /* RemoveDialog's panel, lines and buttons. */
  .ud-back { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.55);
             display: flex; align-items: center; justify-content: center; padding: 24px; }
  .ud { width: 100%; max-width: 460px; max-height: calc(100vh - 48px); overflow-y: auto;
        padding: 20px 22px; border-radius: 12px; background: #17171c;
        border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 18px 48px -12px rgba(0,0,0,0.8);
        display: flex; flex-direction: column; gap: 9px; color: #e8e8ec; }
  .ud-title { font-size: 15px; font-weight: 600; color: #f0f0f2; margin-bottom: 2px; overflow-wrap: anywhere; }
  .ud-line { font-size: 12.5px; color: rgba(255,255,255,0.7); line-height: 1.5; overflow-wrap: anywhere; }
  .ud-line.muted { color: rgba(255,255,255,0.45); }
  .ud-path { font-size: 11.5px; word-break: break-all; user-select: text; -webkit-user-select: text; }
  .ud-bar { height: 4px; border-radius: 3px; background: rgba(255,255,255,0.1); overflow: hidden; }
  .ud-fill { height: 100%; width: 100%; background: rgba(255,255,255,0.6); opacity: 0.5; animation: pulse 1.6s infinite; }
  .ud-block { font-size: 12.5px; line-height: 1.5; padding: 9px 11px; border-radius: 8px;
              background: rgba(239,159,39,0.10); border: 1px solid rgba(239,159,39,0.28); color: #f2c374;
              overflow-wrap: anywhere; }
  .ud-link { background: none; border: none; padding: 0; margin-left: 4px; color: #8fd0ff;
             font-size: 12.5px; cursor: pointer; text-decoration: underline; }
  .ud-actions { display: flex; gap: 9px; margin-top: 8px; }
  .ud-ghost, .ud-danger { padding: 8px 14px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.16);
              background: rgba(255,255,255,0.05); color: #e8e8ec; font-size: 12.5px; cursor: pointer; }
  .ud-danger:hover:not(:disabled) { color: #ff6b6b; border-color: rgba(255,107,107,0.4); }
  .ud-ghost:disabled { opacity: 0.45; cursor: default; }
  @keyframes pulse { 0%,100% { opacity: 0.5; } 50% { opacity: 0.2; } }
</style>
