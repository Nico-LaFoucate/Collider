<script>
  import { tr } from "$lib/i18n";
  // "Copy details" from the Debug menu: the text of `neutron report` for the selected prefix, shown so it
  // can be read before it is posted, and put on the clipboard. The CLI collects it and replaces the
  // personal details; this dialog only shows and copies it.
  import { onMount, tick } from "svelte";
  import { openLink as open, report } from "$lib/api.js";

  const BUG_FORM = "https://github.com/Nico-LaFoucate/Neutron/issues/new/choose";

  let { prefix = null, onclose } = $props();

  let text = $state("");
  let error = $state(null);
  let loading = $state(true);
  let copied = $state(false);
  let copyFailed = $state(false);
  let area = $state();

  // The async clipboard first; WebKitGTK builds without it, or a write it refuses outside a click,
  // fall back to selecting the text and copying it the old way.
  async function copy(quiet = false) {
    copied = copyFailed = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      area?.focus();
      area?.select();
      try { copied = document.execCommand("copy"); } catch { copied = false; }
      copyFailed = !copied && !quiet;
    }
  }

  onMount(async () => {
    try {
      text = await report(prefix);
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
    if (text) {
      await tick();
      copy(true);
    }
  });

  function onkeydown(e) { if (e.key === "Escape") onclose?.(); }
</script>

<svelte:window {onkeydown} />

<div class="rd-back">
  <div class="rd" role="dialog" aria-modal="true" aria-labelledby="rd-title">
    <div class="rd-title" id="rd-title">{$tr('Details for a bug report')}</div>
    <div class="rd-line">{$tr('Personal details are already replaced with placeholders. Read it before you post it.')}</div>

    {#if loading}
      <div class="rd-line muted">{$tr('Collecting the details…')}</div>
    {:else if error}
      <div class="rd-warn">{error}</div>
    {:else}
      <textarea class="rd-text" readonly bind:this={area} value={text} spellcheck="false"></textarea>
      {#if copied}
        <div class="rd-line ok">{$tr('Copied. Paste it into the bug report form.')}</div>
      {:else if copyFailed}
        <div class="rd-warn">{$tr('Could not copy it. Select the text above and copy it with Ctrl+C.')}</div>
      {/if}
    {/if}

    <div class="rd-actions">
      <button class="rd-primary" disabled={loading || !text} onclick={() => copy()}>{$tr('Copy')}</button>
      <button class="rd-ghost" onclick={() => open(BUG_FORM)}>{$tr('Open the bug report form')}</button>
      <button class="rd-ghost" onclick={() => onclose?.()}>{$tr('Close')}</button>
    </div>
  </div>
</div>

<style>
  /* libadwaita's dialog look (see app.css .dialog). */
  .rd-back { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.5); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px);
             display: flex; align-items: center; justify-content: center; padding: 24px; animation: fade 160ms ease; }
  .rd { width: 100%; max-width: 760px; max-height: calc(100vh - 48px);
        padding: 24px; border-radius: 16px; background: var(--dialog-bg);
        box-shadow: 0 0 0 1px rgba(0,0,0,0.2), 0 12px 40px rgba(0,0,0,0.5);
        display: flex; flex-direction: column; gap: 10px; color: var(--fg); min-height: 0; animation: pop 240ms var(--ease); }
  .rd-title { font-size: 19px; font-weight: 800; text-align: center; margin-bottom: 2px; }
  .rd-line { font-size: 14px; color: rgba(var(--fg-rgb),0.8); line-height: 1.5; text-align: center; }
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
  .rd-ghost:hover { background: var(--btn-hover); }
  .rd-primary:disabled { opacity: 0.5; cursor: default; }
</style>
