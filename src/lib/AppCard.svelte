<script>
  import { tr } from "$lib/i18n";
  // One app: a libadwaita-style card (icon, name, Launch on the right; status tags, notes and update
  // progress below). Self-contained launch state, tinted to the app's brand colour via --ac/--acrgb. Wired to the generic per-app commands.
  import { launchApp, isAppAlive, cleanExitApp, forceQuitApp, adoptApp } from "$lib/api.js";
  import { onDestroy } from "svelte";
  import LogWindow from "$lib/LogWindow.svelte";
  import { upd, outcomeFor } from "$lib/updates.svelte.js";
  import { cardView, pickRow } from "$lib/updates-logic.js";
  import { removableRow, removeVersion } from "$lib/app-remove.js";
  import { placeMenu } from "$lib/menu-place.js";

  // app = { id, name, accent, export, installed }; info = shared prefix info.
  // neutronBusy: a Neutron update is running (Adobe updates wait for it).
  // onupdate(action, row): the user clicked the update button; the page opens the dialog.
  // onexit(): the app was closed, so what is open in the prefix changed.
  // onremove(row, version): the user chose "Remove…"; the page opens the confirmation (RemoveDialog).
  let { app, prefix, info = null, neutronBusy = false, onupdate = null, onexit = null, onremove = null } = $props();

  // Adobe-style 2-letter badge; fall back to the first two name letters.
  const BADGES = { premiere: "Pr", photoshop: "Ps", lightroom: "Lr", lightroomcc: "Lr",
                   animate: "An", mediaencoder: "Me", aftereffects: "Ae", illustrator: "Ai",
                   audition: "Au", indesign: "Id" };
  const badge = $derived(BADGES[app.id] ?? app.name.slice(0, 2));

  // "#rrggbb" -> "r, g, b" for the rgba() tints in the scoped CSS.
  function accentRgb(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex).trim());
    if (!m) return "154, 92, 245";
    return [1, 2, 3].map((i) => parseInt(m[i], 16)).join(", ");
  }
  const acrgb = $derived(accentRgb(app.accent));

  // --- per-app launch state ---
  let step = $state({ step: "Idle" });
  let busy = $state(false);
  let error = $state(null);
  let menuOpen = $state(false);
  let pollTimer = null;
  // "Launch with log…" (LogWindow): mounted from the menu item until closed after the app ends; hidden, it keeps
  // collecting. logLive: its launch is starting or running.
  let logOpen = $state(false);
  let logHidden = $state(false);
  let logLive = $state(false);
  let logKey = $state(0);            // a new window (fresh text) for each "Launch with log…" after the last one ended

  const running = $derived(step.step === "Running");
  const failed = $derived(step.step === "Failed");

  const STEP_PROGRESS = {
    Idle: 0, Resolving: 0.2, ApplyingDisplayFix: 0.4,
    LaunchingPremiere: 0.6, Running: 1, Stopped: 0, Failed: 1,
  };
  const progress = $derived(STEP_PROGRESS[step.step] ?? 0);

  // --- Adobe app update for this app in this prefix: Mud Hut's row, rendered (updates-logic.js).
  const urow = $derived(pickRow(upd.prefixes[prefix]?.apps, app));
  const uv = $derived(cardView({
    row: urow, id: app.id, name: app.name, pstate: upd.prefixes[prefix], job: upd.jobs[prefix],
    outcome: outcomeFor(prefix, app.id, urow), appRunning: running || busy, neutronBusy,
  }, $tr));
  // An update (or yearly install) holds the whole prefix: launching would start wine in it while
  // Adobe's installer works there. A running app keeps its button (Force quit stays reachable).
  const launchLocked = $derived(!!uv.launchLock && !running);
  // The two notes under the card. While Mud Hut changes the prefix, a waiting Update button's reason
  // is the same "Wait for ... to finish." as the locked Launch: say it once.
  const lockNote = $derived(launchLocked && !uv.progress ? uv.launchLock : null);
  const reasonNote = $derived(uv.button?.reason && urow?.update?.can_update === false
    && uv.button.reason !== lockNote ? uv.button.reason : null);
  // `busy` covers EVERY in-flight action, so a single "Launching…" label lied during a quit —
  // the user watched the button say "Launching…" while the app shut down. Name the action.
  let action = $state(null);   // "launch" | "quit" | null
  const buttonLabel = $derived(
    action === "quit" ? $tr("Quitting…")
    : busy ? $tr("Launching…")
    : running ? $tr("Running") : failed ? $tr("Retry") : $tr("Launch"));
  const buttonClass = $derived(running ? "running" : failed ? "failed" : "");

  // An app can already be running when this card mounts — launched from the application menu, or
  // left over from a previous Collider run. Adopt it so the card shows Running and force-quit
  // works, instead of offering "Launch" and starting a second copy.
  // `app.running`/`app.pid` are a SNAPSHOT from the last list_apps refresh and go stale the moment
  // the app exits — most sharply right after a force quit, where the card would otherwise adopt
  // the pid it just killed and show a fabricated Running state. Remember every pid we have already
  // acted on and never touch it twice; the backend refuses a dead pid as well.
  let handledPid = $state(null);
  $effect(() => {
    if (app?.running && app?.pid && app.pid !== handledPid && step.step !== "Running") {
      const pid = app.pid;
      handledPid = pid;
      adoptApp(app.id, prefix, pid)
        .then((s) => { if (s.step === "Running") { step = s; startPolling(); } })
        .catch((e) => { error = String(e); });
    }
  });

  async function onLaunch() {
    busy = true; action = "launch"; error = null;
    try {
      step = await launchApp(app.id, prefix, null);
      if (step.step === "Failed") error = `${step.detail.at}: ${step.detail.reason}`;
      else if (step.step === "Running") startPolling();
    } catch (e) { error = String(e); }
    finally { busy = false; action = null; }
  }

  // While Running, poll liveness; on exit, auto clean-exit (stop daemon, reset).
  function startPolling() {
    stopPolling();
    pollTimer = setInterval(async () => {
      try {
        if (!(await isAppAlive(app.id, prefix))) {
          stopPolling(); action = "quit";
          try { step = await cleanExitApp(app.id, prefix); } finally { action = null; }
          onexit?.();
        }
      } catch (e) { stopPolling(); error = String(e); }
    }, 1500);
  }
  function stopPolling() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

  async function onForceQuit() {
    menuOpen = false; busy = true; action = "quit";
    // Claim the pid BEFORE quitting, so the adopt effect cannot resurrect it from a stale
    // list_apps snapshot while the process is on its way out.
    handledPid = app?.pid ?? step.detail?.premiere_pid ?? handledPid;
    try { stopPolling(); step = await forceQuitApp(app.id, prefix); }
    catch (e) { error = String(e); }
    finally { busy = false; action = null; onexit?.(); }
  }

  // Clicking while Running toggles the force-quit menu (Running is a status).
  function onButtonClick() { if (running) toggleMenu(primaryEl); else onLaunch(); }

  function openLogWindow() {
    menuOpen = false;
    if (!logLive) logKey++;
    logOpen = true; logHidden = false;
  }
  // The log launch started the app: supervise its pid as a plain launch's (Running, liveness poll, Force quit).
  function onLogLaunched(pid) {
    busy = false; action = null; handledPid = pid;
    adoptApp(app.id, prefix, pid)
      .then((s) => { if (s.step === "Running") { step = s; startPolling(); } })
      .catch((e) => { error = String(e); });
  }

  // "Remove…" (Neutron Discussion #73): offered on an Adobe app card when Mud Hut lists this install
  // and could remove it (app-remove.js); never on a program card. Mud Hut does the removal.
  const removeRow = $derived(onremove ? removableRow(app, upd.prefixes[prefix]?.apps) : null);
  function openRemove() {
    menuOpen = false;
    if (removeRow) onremove?.(removeRow, removeVersion(upd.prefixes[prefix]?.apps, removeRow));
  }

  // The menu opens from the ▾ button, the Running button, or a right-click anywhere on the card
  // (what a tester tried first). Selectable text keeps the desktop's own menu (Copy). It opens
  // only when its button could: not while launching, updating or streaming a log.
  const menuBlocked = $derived(!running && (busy || launchLocked || logLive));
  function onContextMenu(e) {
    if (e.target?.closest?.(".selectable, input, textarea, code")) return;
    e.preventDefault();
    if (menuBlocked) return;
    menuAnchor = { kind: "point", x: e.clientX, y: e.clientY };
    menuOpen = true;
  }
  // Where it opens (menu-place.js): below the button it came from, or at the pointer for a right-click; inside the
  // window and clear of the card's title row, so the app's name and icon stay visible. It is measured hidden first.
  let menuAnchor = $state(null);     // { kind: "button", el } | { kind: "point", x, y }
  let menuPos = $state(null);        // { left, top } in window coordinates
  function toggleMenu(el) {
    if (menuOpen) { menuOpen = false; return; }
    menuAnchor = { kind: "button", el };
    menuOpen = true;
  }
  $effect(() => {
    if (!menuOpen || !menuEl || !menuAnchor) { menuPos = null; return; }
    const m = menuEl.getBoundingClientRect();
    const a = menuAnchor.kind === "button"
      ? { kind: "button", rect: menuAnchor.el.getBoundingClientRect() } : menuAnchor;
    menuPos = placeMenu({ anchor: a, menu: { width: m.width, height: m.height },
                          view: { width: window.innerWidth, height: window.innerHeight },
                          avoid: headEl?.getBoundingClientRect() ?? null });
  });
  // A click (or right-click) anywhere else closes it; so do scrolling and resizing, which would leave it behind.
  let menuEl = $state(null), moreEl = $state(null), primaryEl = $state(null), headEl = $state(null);
  function onWindowPointerDown(e) {
    if (!menuOpen) return;
    if ([menuEl, moreEl, primaryEl].some((el) => el?.contains(e.target))) return;
    menuOpen = false;
  }
  function onWindowKeydown(e) { if (menuOpen && e.key === "Escape") menuOpen = false; }
  $effect(() => {
    if (!menuOpen) return;
    const close = (e) => { if (!menuEl?.contains(e.target)) menuOpen = false; };
    const closeAll = () => (menuOpen = false);
    document.addEventListener("scroll", close, true);
    window.addEventListener("resize", closeAll);
    return () => { document.removeEventListener("scroll", close, true); window.removeEventListener("resize", closeAll); };
  });

  const menuStyle = $derived(menuPos ? `left: ${menuPos.left}px; top: ${menuPos.top}px;` : "visibility: hidden;");

  onDestroy(stopPolling);
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} />

{#snippet launchButton()}
  <div class="launch-wrap">
    <button class="btn suggested pill {buttonClass}" class:locked={launchLocked}
            onclick={onButtonClick} disabled={busy || launchLocked} bind:this={primaryEl}
            title={launchLocked ? uv.launchLock : running ? $tr("Running. Click for Force quit") : $tr("Start {name}", { name: app.name })}>
      {#if running}<span class="run-dot"></span>{/if}
      {#if busy}<span class="spinner"></span>{/if}
      <span>{buttonLabel}</span>
      {#if busy}<span class="launch-progress" style="width: {progress * 100}%"></span>{/if}
    </button>
    {#if !running}
      <button class="btn pill more-btn" title={$tr("More options")} aria-label={$tr("More options")} bind:this={moreEl}
              aria-haspopup="menu" aria-expanded={menuOpen} disabled={menuBlocked} onclick={() => toggleMenu(moreEl)}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6.5 8 10.5 12 6.5" /></svg></button>
    {/if}
    {#if menuOpen}
      <div class="popover launch-menu" bind:this={menuEl} style={menuStyle}>
        {#if running}
          {#if logOpen && logHidden}
            <button class="popover-item" onclick={() => { menuOpen = false; logHidden = false; }}>{$tr("Show log")}</button>
          {/if}
          <button class="popover-item danger" onclick={onForceQuit}>{$tr("Force quit {name}", { name: app.name })}</button>
        {:else}
          <button class="popover-item" onclick={openLogWindow}>{$tr("Launch with log…")}</button>
          {#if removeRow}
            <button class="popover-item danger" onclick={openRemove}>{$tr("Remove…")}</button>
          {/if}
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet updateButton()}
  {#if uv.button}
    <button class="btn warning pill sm-pill" disabled={uv.button.disabled}
            title={uv.button.reason ?? ""}
            onclick={() => onupdate?.(uv.button.action, urow)}>{uv.button.label}</button>
  {/if}
{/snippet}

{#snippet tags()}
  {#if info}
    <!-- `valid` only says the prefix exists (drive_c and a user folder); health is doctor's, in the
         Debug menu. -->
    <span class="tag {info.valid ? 'ok' : 'bad'}">{info.valid ? $tr("Prefix valid") : $tr("Invalid prefix")}</span>
    <!-- The display-fix state comes from Premiere's own preferences file, so it means nothing on any other
         card. Not applied yet is normal before Premiere's first launch: the fix is applied before every
         launch, so this is not a warning. Premiere 2026 has no fix to apply (it runs on Adobe's own DirectX
         display): the CLI sends display_fix_needed false and there is no tag. -->
    {#if app.id === "premiere" && info.display_fix_needed !== false}
      <span class="tag {info.display_fix_applied ? 'ok' : ''}"
            title={$tr("Applied automatically before Premiere launches")}>{info.display_fix_applied ? $tr("Display fix") : $tr("Display fix pending")}</span>
    {/if}
  {:else}
    <span class="tag">{$tr("Not checked")}</span>
  {/if}
  {#each uv.pills as p}
    <span class="tag {p.cls}" title={p.title ?? ""}>{p.text}</span>
  {/each}
  {#if running}
    {#if step.detail?.display === "wayland"}
      <span class="tag ok">Wayland</span>
    {:else if step.detail?.display === "x11"}
      <span class="tag warn">X11</span>
    {/if}
    {#if step.detail && step.detail.neutron_wine === false}
      <span class="tag bad" title={$tr("Neutron wine not found — playback/HiDPI fixes are inactive")}>{$tr("⚠ Neutron wine missing")}</span>
    {/if}
  {/if}
{/snippet}

{#snippet notes()}
  {#if error}<div class="note bad">{error}</div>{/if}
  <!-- Neutron runs on X11 sessions (Linux Mint's default); X11 support is experimental (his call, 2026-10-28). -->
  {#if running && step.detail?.display === "x11"}
    <div class="note warn">{$tr("X11 session: X11 support is experimental, and Neutron's Wayland fixes are off.")}</div>
  {/if}
  {#if uv.progress}
    <div class="upd">
      <div class="progress"><div class:indet={uv.progress.pct === null} style="width: {uv.progress.pct ?? 100}%"></div></div>
      {#if uv.progress.text}<div class="note ellipsis" class:wrap={uv.progress.waiting} class:warn={uv.progress.waiting}>{uv.progress.text}</div>{/if}
      {#if uv.progress.detail}<div class="note">{uv.progress.detail}</div>{/if}
    </div>
  {/if}
  {#if uv.note}<div class="note {uv.noteCls}">{uv.note}</div>{/if}
  {#if uv.log}<div class="note">{$tr("Log:")} <span class="selectable">{uv.log}</span></div>{/if}
  <!-- Another app in this prefix is updating: say why Launch is grey, not just in a tooltip. -->
  {#if lockNote}<div class="note">{lockNote}</div>{/if}
  {#if reasonNote}<div class="note">{reasonNote}</div>{/if}
{/snippet}

  <article class="boxed-list app-card" style="--acrgb: {acrgb}; --ac: {app.accent};" oncontextmenu={onContextMenu}>
    <div class="row">
      {#if app.icon}
        <img class="badge-img" src={app.icon} alt="" />
      {:else}
        <div class="badge">{badge}</div>
      {/if}
      <div class="row-main" bind:this={headEl}>
        <div class="row-title">{app.name}</div>
        <div class="row-sub">{app.kind === "program" ? $tr("Windows program") : app.version ? `${app.version} · GPU` : "GPU"}</div>
      </div>
      <div class="row-suffix">
        {@render updateButton()}
        {@render launchButton()}
      </div>
    </div>
    <div class="row vertical details">
      <div class="tags">{@render tags()}</div>
      {@render notes()}
    </div>
  </article>

  {#if logOpen}
    {#key logKey}
      <LogWindow {app} {prefix} hidden={logHidden}
                 onstart={() => { logLive = true; busy = true; action = "launch"; error = null; }}
                 onlaunched={onLogLaunched}
                 onended={() => { logLive = false; busy = false; action = null; logHidden = false; }}
                 onhide={() => (logHidden = true)}
                 onclose={() => { logOpen = false; logHidden = false; }} />
    {/key}
  {/if}

<style>
  .badge-img { width: 40px; height: 40px; border-radius: 9px; object-fit: contain; flex-shrink: 0; }
  /* Adobe's app-icon look: a dark square in the app's own colour, its two letters in that colour. */
  .badge { width: 40px; height: 40px; border-radius: 9px; flex-shrink: 0; display: flex; align-items: center;
           justify-content: center; font-weight: 800; font-size: 17px; color: var(--ac);
           background: color-mix(in srgb, var(--ac) 14%, #0c0c14); box-shadow: inset 0 0 0 1.5px var(--ac); }
  .details { min-height: 0; padding-top: 8px; padding-bottom: 11px; }
  .tags { display: flex; gap: 6px; flex-wrap: wrap; }

  .launch-wrap { position: relative; display: flex; gap: 6px; align-items: center; }
  .launch-wrap .btn { position: relative; overflow: hidden; min-width: 104px;
                      background: rgb(var(--acrgb)); color: #10102a; }
  .launch-wrap .btn:hover:not(:disabled) { background: color-mix(in srgb, rgb(var(--acrgb)) 85%, white); }
  .launch-wrap .btn.running { background: rgba(38, 162, 105, 0.25); color: var(--success); }
  .launch-wrap .btn.running:hover:not(:disabled) { background: rgba(38, 162, 105, 0.35); }
  .launch-wrap .btn.failed { background: var(--warning-bg); color: #1d1400; }
  /* Locked while another app in the prefix updates: plainly grey, so it never reads as clickable. */
  .launch-wrap .btn.locked { background: var(--btn-bg); color: var(--faint); opacity: 1; }
  .launch-wrap .btn:disabled { opacity: 0.75; }
  .launch-wrap .spinner { width: 15px; height: 15px; border-color: rgba(0,0,0,0.2); border-top-color: currentColor; }
  .launch-progress { position: absolute; left: 0; bottom: 0; height: 3px; background: rgba(var(--fg-rgb),0.7);
                     border-radius: 0 2px 2px 0; transition: width 0.4s ease; }
  .run-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--success); animation: pulse 1.6s infinite; }
  /* The menu beside Launch ("Launch with log…", "Remove…"); right-clicking the card opens it too. */
  .launch-wrap .btn.more-btn { min-width: 0; width: 40px; padding: 0; justify-content: center; background: var(--btn-bg); color: var(--fg); }
  .launch-wrap .btn.more-btn:hover:not(:disabled) { background: var(--hover); }
  .more-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
  /* Placed in window coordinates by menu-place.js (left/top set inline); hidden until measured. */
  .launch-menu { position: fixed; left: 0; top: 0; right: auto; bottom: auto; min-width: 180px; width: max-content;
                 max-width: calc(100vw - 16px); animation: none; }
  .sm-pill { padding: 5px 16px; min-height: 34px; }

  .upd { display: flex; flex-direction: column; gap: 5px; }
  .note { font-size: 12.5px; line-height: 1.45; color: var(--dim); overflow-wrap: anywhere; }
  .note.ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .note.wrap { white-space: normal; }
  .note.warn { color: var(--warning); }
  .note.bad { color: var(--error); }

</style>
