<script>
  import { tr } from "$lib/i18n";
  // The one confirmation dialog for Adobe app updates. Every entry point (card, Apps header,
  // Mud Hut's "Update installed apps", the Prefixes tab) opens this with a request; its text comes
  // from updates-logic.js dialogModel, so it reads the same wherever it was opened from.
  //
  // It re-reads the prefix when it opens (a local read, Adobe is not contacted), so "close these
  // apps first" reflects what is open NOW rather than the last scheduled check. Mud Hut still
  // refuses at the start if something opened in between; that refusal changes nothing.
  import { onMount } from "svelte";
  import { upd, check } from "$lib/updates.svelte.js";
  import { dialogModel, dialogAction } from "$lib/updates-logic.js";

  // req = { kind, prefix, row, related, rows, excluded, target } (see dialogModel)
  let { req, prefixName, snapshot = true, onconfirm, oncancel } = $props();

  let checking = $state(true);
  let choices = $state({});
  const appsRunning = $derived(checking ? [] : (upd.prefixes[req.prefix]?.apps_running ?? []));
  const m = $derived(dialogModel(req, { prefixName, snapshot, appsRunning }, $tr));
  // For a build Neutron has not verified, waiting is the recommended answer, so it is the button
  // that looks like the default.
  const waitFirst = $derived(req.kind === "unverified");

  async function recheck() {
    checking = true;
    try { await check([req.prefix], { offline: true, partial: true }); }
    finally { checking = false; }
  }

  onMount(() => {
    for (const o of dialogModel(req, { prefixName }).options) choices[o.key] = o.value;
    recheck();
  });

  function confirm() {
    const a = dialogAction(req, choices);
    if (a) onconfirm?.(a);
  }
  function onkeydown(e) { if (e.key === "Escape") oncancel?.(); }
</script>

<svelte:window {onkeydown} />

<div class="ud-back">
  <div class="ud" role="dialog" aria-modal="true" aria-labelledby="ud-title">
    <div class="ud-title" id="ud-title">{m.title}</div>
    {#if m.items.length}
      <ul class="ud-items">
        {#each m.items as it}<li>{it}</li>{/each}
      </ul>
    {/if}
    {#each m.lines as line}
      <div class="ud-line">{line}</div>
    {/each}
    {#each m.options as o (o.key)}
      <label class="ud-opt">
        <input type="checkbox" bind:checked={choices[o.key]} />
        <span>
          {o.label}
          {#if o.help}<span class="ud-help">{o.help}</span>{/if}
        </span>
      </label>
    {/each}

    {#if checking}
      <div class="ud-line muted">{$tr('Checking which Adobe apps are open…')}</div>
    {:else if m.blockedBy}
      <div class="ud-block">
        {m.blockedBy}
        <button class="ud-link" onclick={recheck}>{$tr('Check again')}</button>
      </div>
    {/if}

    <div class="ud-actions">
      {#if waitFirst}
        <button class="ud-primary" onclick={() => oncancel?.()}>{m.cancel}</button>
        <button class="ud-ghost" disabled={checking || !!m.blockedBy} onclick={confirm}>{m.confirm}</button>
      {:else}
        <button class="ud-primary" disabled={checking || !!m.blockedBy} onclick={confirm}>{m.confirm}</button>
        <button class="ud-ghost" onclick={() => oncancel?.()}>{m.cancel}</button>
      {/if}
    </div>
  </div>
</div>

<style>
  /* libadwaita's alert dialog (see app.css .dialog): heading, body, the choices, then the responses. */
  .ud-back { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.5); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px);
             display: flex; align-items: center; justify-content: center; padding: 24px; animation: fade 160ms ease; }
  .ud { width: 100%; max-width: 440px; max-height: calc(100vh - 48px); overflow-y: auto;
        padding: 26px 24px 22px; border-radius: 16px; background: var(--dialog-bg);
        box-shadow: 0 0 0 1px rgba(0,0,0,0.2), 0 12px 40px rgba(0,0,0,0.5);
        display: flex; flex-direction: column; gap: 10px; color: var(--fg); animation: pop 240ms var(--ease); }
  .ud-title { font-size: 19px; font-weight: 800; text-align: center; margin-bottom: 2px; }
  .ud-line { font-size: 14px; color: rgba(var(--fg-rgb),0.8); line-height: 1.5; }
  .ud-line.muted { color: var(--dim); }
  .ud-items { margin: 0; padding: 10px 14px 10px 30px; font-size: 14px; line-height: 1.6; border-radius: 10px;
              background: rgba(var(--fg-rgb),0.06); }
  .ud-opt { display: flex; align-items: flex-start; gap: 10px; font-size: 14px; cursor: pointer; line-height: 1.45;
            margin-top: 2px; padding: 10px 12px; border-radius: 10px; background: rgba(var(--fg-rgb),0.06); }
  .ud-opt input { accent-color: var(--accent-bg); width: 17px; height: 17px; margin: 1px 0 0; flex-shrink: 0; }
  .ud-help { display: block; font-size: 12.5px; color: var(--dim); margin-top: 2px; }
  .ud-block { font-size: 13.5px; line-height: 1.5; padding: 10px 12px; border-radius: 10px;
              background: rgba(205,147,9,0.18); color: #ffe2a8; }
  .ud-link { background: none; border: none; padding: 0; margin-left: 4px; color: var(--accent);
             font-size: 13.5px; cursor: pointer; text-decoration: underline; }
  .ud-actions { display: flex; gap: 10px; margin-top: 12px; }
  .ud-primary, .ud-ghost { flex: 1; min-height: 40px; padding: 8px 14px; border: none; border-radius: 10px;
                           font-size: 14px; font-weight: 700; cursor: pointer; transition: background-color 160ms ease; }
  .ud-primary { background: var(--accent-bg); color: #fff; }
  .ud-primary:hover:not(:disabled) { background: var(--accent-bg-hover); }
  .ud-ghost { background: var(--btn-bg); color: var(--fg); }
  .ud-ghost:hover:not(:disabled) { background: var(--btn-hover); }
  .ud-primary:disabled, .ud-ghost:disabled { opacity: 0.5; cursor: default; }
</style>
