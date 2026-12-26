<script>
  // The prefix name under "All apps": a menu of the registered prefixes, to switch without going to the Prefixes tab.
  // With one prefix there is nothing to switch to, so it is plain text. Idea by arcthurr (Collider pull request 8).
  import { tr } from "$lib/i18n";
  import { shortPath } from "$lib/prefix-path.js";

  // prefixes = [{ name, path, valid, selected, apps }]; prefix = the one in use; onuse(path); onmanage().
  let { prefixes = [], prefix, onuse = null, onmanage = null } = $props();

  let open = $state(false);
  let root = $state(null), button = $state(null), menu = $state(null);
  const current = $derived(prefixes.find((p) => p.path === prefix) ?? prefixes.find((p) => p.selected));
  const name = $derived(current?.name ?? $tr("Neutron prefix"));

  const items = () => [...(menu?.querySelectorAll("button:not(:disabled)") ?? [])];
  function close(refocus = false) { open = false; if (refocus) button?.focus(); }
  function choose(path) {
    close(true);
    if (path !== prefix) onuse?.(path);
  }
  // Opened: the prefix in use has the focus, so the arrow keys start there.
  $effect(() => {
    if (open && menu) (menu.querySelector('[aria-checked="true"]:not(:disabled)') ?? items()[0])?.focus();
  });
  function onkeydown(e) {
    if (!open) return;
    if (e.key === "Escape") { e.preventDefault(); close(true); return; }
    if (e.key === "Tab") { close(); return; }
    const list = items(), at = list.indexOf(document.activeElement);
    const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1
      : e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : null;
    if (to === null || !list.length) return;
    e.preventDefault();
    list[(to + list.length) % list.length].focus();
  }
  function onWindowPointerDown(e) { if (open && !root?.contains(e.target)) close(); }
</script>

<svelte:window onpointerdown={onWindowPointerDown} />

{#if prefixes.length > 1}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="pfx" bind:this={root} {onkeydown}>
    <button class="pfx-btn" bind:this={button} aria-haspopup="menu" aria-expanded={open}
            title={$tr("Switch prefix")} onclick={() => (open = !open)}>
      <span class="pfx-name">{name}</span>
      <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" /></svg>
    </button>
    {#if open}
      <div class="pfx-menu" role="menu" bind:this={menu}>
        <div class="pfx-list">
          {#each prefixes as p (p.path)}
            <button class="pfx-item" role="menuitemradio" aria-checked={p.path === prefix} disabled={!p.valid}
                    title={p.path} onclick={() => choose(p.path)}>
              <span class="pfx-check" aria-hidden="true">{p.path === prefix ? "✓" : ""}</span>
              <span class="pfx-item-name">{p.name}</span>
              <span class="pfx-count">
                {#if !p.valid}{$tr("missing")}
                {:else if p.apps?.length}{p.apps.length === 1 ? $tr("1 app") : $tr("{n} apps", { n: p.apps.length })}{/if}
              </span>
              <span class="pfx-path">{shortPath(p.path)}</span>
            </button>
          {/each}
        </div>
        <div class="pfx-sep"></div>
        <button class="pfx-item manage" role="menuitem" onclick={() => { close(); onmanage?.(); }}>{$tr("Manage prefixes…")}</button>
      </div>
    {/if}
  </div>
{:else}
  <span class="pfx-plain">{name}</span>
{/if}

<style>
  .pfx { position: relative; flex-shrink: 0; margin-left: -9px; }
  .pfx-btn { display: inline-flex; align-items: center; gap: 7px; max-width: 240px; padding: 3px 9px; border-radius: 7px;
             border: 1px solid transparent; background: transparent; color: #e8e8ec; font: inherit; font-size: 12px;
             font-weight: 600; cursor: pointer; }
  .pfx-btn:hover, .pfx-btn[aria-expanded="true"] { background: rgba(255,255,255,0.06); border-color: rgba(255,255,255,0.1); }
  .pfx-btn svg { flex-shrink: 0; fill: none; stroke: currentColor; stroke-width: 1.5; opacity: 0.6; }
  .pfx-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pfx-plain { flex-shrink: 0; }
  .pfx-menu { position: absolute; left: 0; top: calc(100% + 5px); z-index: 30; width: 340px; padding: 4px; border-radius: 9px;
              background: #1a1a20; border: 1px solid rgba(255,255,255,0.1); box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
  .pfx-list { max-height: min(360px, calc(100vh - 220px)); overflow-y: auto; }
  .pfx-item { width: 100%; display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; gap: 2px 8px; align-items: center;
              padding: 8px 10px; border: none; border-radius: 6px; background: transparent; color: #e8e8ec; font: inherit;
              font-size: 12px; text-align: left; cursor: pointer; }
  .pfx-item:hover:not(:disabled), .pfx-item:focus-visible { background: rgba(255,255,255,0.06); outline: none; }
  .pfx-item:disabled { opacity: 0.5; cursor: default; }
  .pfx-check { color: #b98cff; }
  .pfx-item-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pfx-count, .pfx-path { font-size: 10.5px; color: rgba(255,255,255,0.4); }
  .pfx-path { grid-column: 2 / -1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pfx-sep { height: 1px; margin: 4px 6px; background: rgba(255,255,255,0.08); }
  .pfx-item.manage { display: block; padding-left: 34px; color: rgba(255,255,255,0.65); }
</style>
