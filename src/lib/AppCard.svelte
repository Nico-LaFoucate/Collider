<script>
  import { t, tr } from "$lib/i18n";
  // One app widget — a per-app instance of the original Premiere card. Same
  // markup/interactions; self-contained launch state; tinted to the app's brand
  // color via --acrgb. Wired to the generic per-app command surface.
  import { launchApp, isAppAlive, cleanExitApp, forceQuitApp, adoptApp, currentStepApp } from "$lib/api.js";
  import { onDestroy, onMount } from "svelte";
  import { logs, openLogFor } from "$lib/logs.svelte.js";
  import { logFor, showLog } from "$lib/log-sessions.js";
  import { upd, outcomeFor } from "$lib/updates.svelte.js";
  import { cardView, pickRow, installedProblem, backLabel, backBlocked, activeUpdate, waitSentence } from "$lib/updates-logic.js";
  import { removableRow, removeVersion } from "$lib/app-remove.js";
  import { speechRow } from "$lib/speech-packs.js";
  import SpeechNote from "$lib/SpeechNote.svelte";
  import { placeMenu } from "$lib/menu-place.js";

  // app = { id, name, accent, export, installed }; info = shared prefix info.
  // neutronBusy: a Neutron update is running (Adobe updates wait for it).
  // onupdate(action, row): the user clicked the update button; the page opens the dialog.
  // onexit(): the app was closed, so what is open in the prefix changed.
  // onremove(row, version): the user chose "Remove…"; the page opens the confirmation (RemoveDialog).
  // onspeech(row, version): "Speech to Text languages…"; the page opens SpeechDialog.
  // row: the list view, one slim row instead of a tile. Same component, so switching views keeps the launch state.
  let { app, prefix, info = null, neutronBusy = false, row = false, onupdate = null, onexit = null, onremove = null, onspeech = null } = $props();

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
  let acting = $state(false);          // this card's own launch or quit is under way
  let error = $state(null);
  let menuOpen = $state(false);
  let pollTimer = null;
  let gone = false;    // this card is no longer on screen
  // "Launch with log…": its window belongs to the page (logs.svelte.js), so it survives a visit to another tab. This
  // card only reads it. logLive: its launch is starting or running.
  const log = $derived(logFor(logs.list, prefix, app.id));
  const logLive = $derived(!!log?.live);
  const busy = $derived(acting || (logLive && !log.pid));

  const running = $derived(step.step === "Running");
  const failed = $derived(step.step === "Failed");

  const STEP_PROGRESS = {
    Idle: 0, Resolving: 0.2, ApplyingDisplayFix: 0.4,
    LaunchingPremiere: 0.6, Running: 1, Stopped: 0, Failed: 1,
  };
  const progress = $derived(STEP_PROGRESS[step.step] ?? 0);

  // --- Adobe app update for this app in this prefix: Mud Hut's row, rendered (updates-logic.js).
  const urow = $derived(pickRow(upd.prefixes[prefix]?.apps, app));
  const problem = $derived(installedProblem(urow, $tr));   // the installed version is one with a known problem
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

  // This card is rebuilt every time All apps opens; the backend's session for the app stays. Ask it
  // first, or an app launched from here shows "Launch" again after a visit to another tab.
  let asked = $state(false);
  onMount(async () => {
    try {
      const s = await currentStepApp(app.id, prefix);
      if (s?.step === "Running" && !busy && step.step === "Idle") { step = s; startPolling(); }
    } catch (_) { /* no session: the app list below decides */ }
    asked = true;
  });

  // An app can already be running when this card mounts — launched from the application menu, or
  // left over from a previous Collider run. Adopt it so the card shows Running and force-quit
  // works, instead of offering "Launch" and starting a second copy.
  // `app.running`/`app.pid` are a SNAPSHOT from the last list_apps refresh and go stale the moment
  // the app exits — most sharply right after a force quit, where the card would otherwise adopt
  // the pid it just killed and show a fabricated Running state. Remember every pid we have already
  // acted on and never touch it twice; the backend refuses a dead pid as well.
  let handledPid = $state(null);
  $effect(() => {
    if (asked && app?.running && app?.pid && app.pid !== handledPid && step.step !== "Running") {
      const pid = app.pid;
      handledPid = pid;
      adoptApp(app.id, prefix, pid)
        .then((s) => { if (s.step === "Running") { step = s; startPolling(); } })
        .catch((e) => { error = String(e); });
    }
  });

  async function onLaunch() {
    acting = true; action = "launch"; error = null;
    try {
      step = await launchApp(app.id, prefix, null);
      if (step.step === "Failed") error = `${step.detail.at}: ${step.detail.reason}`;
      else if (step.step === "Running") startPolling();
    } catch (e) { error = String(e); }
    finally { acting = false; action = null; }
  }

  // While Running, poll liveness; on exit, auto clean-exit (stop daemon, reset). It answers Running
  // when the app is still open in another process (a second copy or a launcher ended): keep watching.
  function startPolling() {
    stopPolling();
    if (gone) return;   // the answer came after the user left the tab
    pollTimer = setInterval(async () => {
      try {
        if (!(await isAppAlive(app.id, prefix))) {
          stopPolling(); action = "quit";
          try { step = await cleanExitApp(app.id, prefix); } finally { action = null; }
          if (step.step === "Running") startPolling();
          else onexit?.();
        }
      } catch (e) { stopPolling(); error = String(e); }
    }, 1500);
  }
  function stopPolling() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

  async function onForceQuit() {
    menuOpen = false; acting = true; action = "quit";
    // Claim the pid BEFORE quitting, so the adopt effect cannot resurrect it from a stale
    // list_apps snapshot while the process is on its way out.
    handledPid = app?.pid ?? step.detail?.premiere_pid ?? handledPid;
    try { stopPolling(); step = await forceQuitApp(app.id, prefix); }
    catch (e) { error = String(e); }
    finally { acting = false; action = null; onexit?.(); }
  }

  // Clicking while Running toggles the force-quit menu (Running is a status).
  function onButtonClick() { if (running) toggleMenu(primaryEl); else onLaunch(); }

  function openLogWindow() {
    menuOpen = false;
    openLogFor(app, prefix);
  }
  // The log launch started the app: supervise its pid as a plain launch's (Running, liveness poll, Force quit).
  $effect(() => {
    const pid = logLive ? log.pid : null;
    if (!asked || !pid || pid === handledPid) return;
    handledPid = pid; error = null;
    if (step.step === "Running") return;      // the backend's session already said so (this card was rebuilt)
    adoptApp(app.id, prefix, pid)
      .then((s) => { if (s.step === "Running") { step = s; startPolling(); } })
      .catch((e) => { error = String(e); });
  });

  // "Remove…" (Neutron Discussion #73): offered on an Adobe app card when Mud Hut lists this install
  // and could remove it (app-remove.js); never on a program card. Mud Hut does the removal.
  const removeRow = $derived(onremove ? removableRow(app, upd.prefixes[prefix]?.apps) : null);
  function openRemove() {
    menuOpen = false;
    if (removeRow) onremove?.(removeRow, removeVersion(upd.prefixes[prefix]?.apps, removeRow));
  }

  // "Speech to Text languages…": Premiere Pro and Media Encoder, when this Mud Hut can list and add them.
  const speechOf = $derived(onspeech ? speechRow(app, upd.prefixes[prefix]?.apps, upd.speech) : null);
  function openSpeech() {
    menuOpen = false;
    if (speechOf) onspeech?.(speechOf, removeVersion(upd.prefixes[prefix]?.apps, speechOf));
  }

  // "Go back to Premiere Pro 27.0.0": while Mud Hut has a copy it can put back over this install.
  const back = $derived(backLabel(urow, $tr));
  const backWhy = $derived(backBlocked(urow, $tr));      // it was updated, but can't go back: a grey line with the reason
  const backWait = $derived.by(() => {
    const act = activeUpdate(upd.jobs[prefix], upd.prefixes[prefix]);
    return act ? waitSentence(act, upd.prefixes[prefix], $tr) : neutronBusy ? $tr("Wait for the Neutron update to finish.") : null;
  });
  function goBack() {
    menuOpen = false;
    onupdate?.("rollback", urow);
  }

  // The menu opens from the ▾ button, the Running button, or a right-click anywhere on the card
  // (what a tester tried first). Selectable text keeps the desktop's own menu (Copy). It opens
  // only when its button could: not while launching, updating or streaming a log.
  const menuBlocked = $derived(!running && (busy || launchLocked || logLive));
  function onContextMenu(e) {
    if (e.target?.closest?.(".sel, input, textarea, code")) return;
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

  onDestroy(() => { gone = true; stopPolling(); });
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} />

<article class="card" class:row style="--acrgb: {acrgb}; --ac: {app.accent};" oncontextmenu={onContextMenu}>
  <div class="card-head" bind:this={headEl}>
    {#if app.icon}
      <img class="badge-img" src={app.icon} alt={app.name} />
    {:else}
      <div class="badge">{badge}</div>
    {/if}
    <div class="head-text">
      <div class="app-name">{app.name}</div>
      <div class="app-ver">{app.kind === "program" ? $tr("Windows program") : app.version ? `${app.version} · GPU` : "GPU"}</div>
    </div>
  </div>


  <div class="pills">
    {#if info}
      <!-- `valid` only says the prefix exists (drive_c and a user folder); health is doctor's,
           in the sidebar. -->
      <span class="pill {info.valid ? 'ok quiet' : 'bad'}">{info.valid ? $tr("Prefix valid") : $tr("Invalid prefix")}</span>
      <!-- The display-fix state comes from Premiere's own preferences file, so it means nothing
           on any other card. Not applied yet is normal before Premiere's first launch: the fix
           is applied before every launch, so this is not a warning. Premiere 2026 has no fix to
           apply (it runs on Adobe's own DirectX display): the CLI sends display_fix_needed false
           and there is no pill. -->
      {#if app.id === "premiere" && info.display_fix_needed !== false}
        <span class="pill quiet {info.display_fix_applied ? 'ok' : ''}"
              title={$tr('Applied automatically before Premiere launches')}>{info.display_fix_applied ? $tr("Display fix") : $tr("Display fix pending")}</span>
      {/if}
    {:else}
      <span class="pill quiet">{$tr('Not checked')}</span>
    {/if}
    {#each uv.pills as p}
      <span class="pill {p.cls}" title={p.title ?? ""}>{row ? p.short ?? p.text : p.text}</span>
    {/each}
    {#if running}
      {#if step.detail?.display}
        {#if step.detail.display === "wayland"}
          <span class="pill ok quiet">Wayland</span>
        {:else if step.detail.display === "x11"}
          <span class="pill warn">X11</span>
        {/if}
      {/if}
      {#if step.detail && step.detail.neutron_wine === false}
        <span class="pill bad" title={$tr('Neutron wine not found — playback/HiDPI fixes are inactive')}>{$tr('⚠ Neutron wine missing')}</span>
      {/if}
    {/if}
  </div>

  {#if error}<div class="card-err">{error}</div>{/if}
  <!-- Neutron runs on X11 sessions (Linux Mint's default); X11 support is experimental (his call, 2026-10-28). -->
  {#if running && step.detail?.display === "x11"}
    <div class="card-note warn">{$tr('X11 session: X11 support is experimental, and Neutron\'s Wayland fixes are off.')}</div>
  {/if}

  {#if uv.progress}
    <div class="upd">
      <div class="upd-bar">
        <div class="upd-fill" class:indet={uv.progress.pct === null}
             style="width: {uv.progress.pct ?? 100}%"></div>
      </div>
      {#if uv.progress.text}<div class="upd-msg" class:upd-wait={uv.progress.waiting}>{uv.progress.text}</div>{/if}
      {#if uv.progress.detail}<div class="upd-msg upd-detail">{uv.progress.detail}</div>{/if}
    </div>
  {/if}
  {#if uv.note}<div class="card-note {uv.noteCls}">{uv.note}{#if uv.again}<button class="note-btn" onclick={() => onupdate?.("again", urow)}>{uv.again}</button>{/if}</div>{/if}
  {#if problem && !uv.progress}<div class="card-note warn">{problem.text}{#if problem.why}{" "}{problem.why}{/if}{#if problem.button}<button class="note-btn" disabled={!!backWait} title={backWait ?? ""} onclick={goBack}>{problem.button}</button>{/if}</div>{/if}
  {#if !uv.progress}<SpeechNote {prefix} id={app.id} row={urow} />{/if}
  {#if uv.log}<div class="card-log">{$tr('Log:')} <span class="sel">{uv.log}</span></div>{/if}

  <div class="actions">
    <div class="launch-wrap">
      <button class="primary {buttonClass}" class:locked={launchLocked} onclick={onButtonClick} bind:this={primaryEl}
              disabled={busy || launchLocked} title={launchLocked ? uv.launchLock : ""}>
        {#if running}<span class="run-dot"></span>{/if}
        <span class="btn-label">{buttonLabel}</span>
        {#if busy}<span class="progress" style="width: {progress * 100}%"></span>{/if}
      </button>
      {#if running && menuOpen}
        <div class="menu" bind:this={menuEl} style={menuStyle}>
          {#if log?.hidden}
            <button class="menu-item" onclick={() => { menuOpen = false; showLog(logs.list, log.id); }}>{$tr("Show log")}</button>
          {/if}
          {#if speechOf}
            <button class="menu-item" onclick={openSpeech}>{$tr("Speech to Text languages…")}</button>
          {/if}
          {#if back}
            <button class="menu-item" disabled={!!backWait} title={backWait ?? ""} onclick={goBack}>{back}…</button>
          {:else if backWhy}
            <div class="menu-off" aria-disabled="true">{$tr("Go back to the previous version")}<div class="menu-why">{backWhy}</div></div>
          {/if}
          <button class="menu-item danger" onclick={onForceQuit}>{$tr("Force quit {name}", { name: app.name })}</button>
        </div>
      {:else if !running && menuOpen}
        <div class="menu" bind:this={menuEl} style={menuStyle}>
          <button class="menu-item" onclick={openLogWindow}>{$tr("Launch with log…")}</button>
          {#if speechOf}
            <button class="menu-item" onclick={openSpeech}>{$tr("Speech to Text languages…")}</button>
          {/if}
          {#if back}
            <button class="menu-item" disabled={!!backWait} title={backWait ?? ""} onclick={goBack}>{back}…</button>
          {:else if backWhy}
            <div class="menu-off" aria-disabled="true">{$tr("Go back to the previous version")}<div class="menu-why">{backWhy}</div></div>
          {/if}
          {#if removeRow}
            <button class="menu-item danger" onclick={openRemove}>{$tr("Remove…")}</button>
          {/if}
        </div>
      {/if}
    </div>
    {#if row || !running}
      <!-- In the list it is always there, so Launch keeps its size and place when it turns into Running, in line with the
           other rows; it then opens the Running menu. On a tile Running takes the whole width, as before. -->
      <button class="more-btn" title={$tr("More options")} aria-label={$tr("More options")} bind:this={moreEl}
              disabled={menuBlocked} onclick={() => toggleMenu(moreEl)}>▾</button>
    {/if}
    {#if uv.button}
      <button class="update-btn" disabled={uv.button.disabled}
              title={uv.button.reason ?? ""}
              onclick={() => onupdate?.(uv.button.action, urow)}>{uv.button.label}</button>
    {/if}
  </div>
  {#if lockNote}
    <!-- Another app in this prefix is updating: say why Launch is grey, not just in a tooltip. -->
    <div class="card-note lock-note">{lockNote}</div>
  {/if}
  {#if reasonNote}
    <div class="card-note">{reasonNote}</div>
  {/if}
</article>

<style>
  /* Copied verbatim from the original Premiere card, with the hardcoded purple
     (rgba(154,92,245,…) / #9a5cf5 / #c9a4ff) replaced by the per-app --acrgb/--ac. */
  /* touch to force HMR CSS re-injection on cold tauri-dev start (dev-only bug) */
  .card { border-radius: 14px; padding: 14px; background: linear-gradient(155deg, rgba(var(--acrgb),0.16), #14141aF5); border: 1px solid color-mix(in srgb, rgb(var(--acrgb)) 30%, #000); }
  .card-head { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
  .head-text { flex: 1; min-width: 0; }
  /* Real extracted app logo (lowest-ID exe icon via icoutils); monogram fallback below. */
  .badge-img { width: 38px; height: 38px; border-radius: 9px; object-fit: contain; flex-shrink: 0; }
  /* Authentic Adobe CC app-icon look: dark brand-tinted square + glowing brand monogram. */
  .badge { width: 38px; height: 38px; border-radius: 9px;
    background: linear-gradient(145deg, rgba(var(--acrgb),0.30), #0d0d12);
    border: 1px solid rgba(var(--acrgb),0.55);
    box-shadow: inset 0 0 12px -4px rgba(var(--acrgb),0.55);
    display: flex; align-items: center; justify-content: center;
    color: var(--ac); font-weight: 700; font-size: 15px; letter-spacing: 0.3px; }
  .app-name { font-size: 14px; font-weight: 600; }
  .app-ver { font-size: 10.5px; color: rgba(255,255,255,0.4); }

  .pills { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
  .pill { font-size: 10px; padding: 3px 8px; border-radius: 20px; background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.45); border: 1px solid rgba(255,255,255,0.08); }
  .pill.ok { background: rgba(60,200,140,0.12); color: #6fe3b0; border-color: rgba(60,200,140,0.25); }
  .pill.warn { background: rgba(239,159,39,0.12); color: #f2c374; border-color: rgba(239,159,39,0.25); }
  .pill.bad { background: rgba(226,75,74,0.12); color: #ff9b9b; border-color: rgba(226,75,74,0.25); }
  .pill.pulse { animation: pulse 1.6s infinite; }

  .card-err { font-size: 10.5px; color: #ff9b9b; margin-bottom: 10px; word-break: break-word; }

  .actions { display: flex; gap: 8px; }
  .launch-wrap { position: relative; flex: 1; }
  .primary { position: relative; overflow: hidden; width: 100%; padding: 9px 0; border-radius: 9px; border: none; cursor: pointer; font-size: 12.5px; font-weight: 600; color: #fff; background: rgba(var(--acrgb),0.8); display: flex; align-items: center; justify-content: center; gap: 8px; }
  .btn-label { position: relative; z-index: 1; }
  .progress { position: absolute; left: 0; bottom: 0; height: 3px; background: rgba(255,255,255,0.55); border-radius: 0 2px 2px 0; transition: width 0.4s ease; z-index: 0; }
  .primary:disabled { opacity: 0.7; cursor: default; }
  /* Locked while another app in the prefix updates: plainly grey, so it never reads as clickable. */
  .primary.locked { background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.42); opacity: 1; }
  .primary.running { background: rgba(60,200,140,0.22); color: #6fe3b0; cursor: pointer; }
  .primary.failed { background: rgba(239,159,39,0.85); }
  .run-dot { width: 7px; height: 7px; border-radius: 50%; background: #3ce08c; animation: pulse 1.6s infinite; z-index: 1; }

  /* Placed in window coordinates by menu-place.js (left/top set inline); hidden until measured. */
  .menu { position: fixed; left: 0; top: 0; min-width: 170px; width: max-content; max-width: calc(100vw - 16px); box-sizing: border-box; background: #1a1a20; border: 1px solid rgba(255,255,255,0.1); border-radius: 9px; padding: 4px; z-index: 10; box-shadow: 0 8px 24px -8px rgba(0,0,0,0.7); }
  .menu-item { display: block; width: 100%; padding: 8px 10px; border-radius: 6px; border: none; background: transparent; color: #e8e8ec; font-size: 12px; text-align: left; cursor: pointer; }
  .menu-item:hover { background: rgba(255,255,255,0.06); }
  .menu-off { padding: 8px 10px; font-size: 12px; color: rgba(255,255,255,0.4); cursor: default; }
  .menu-why { max-width: 240px; margin-top: 3px; font-size: 10.5px; line-height: 1.4; }
  .menu-item:disabled { opacity: 0.45; cursor: default; background: transparent; }
  .menu-item.danger { color: #ff9b9b; }
  .menu-item.danger:hover { background: rgba(226,75,74,0.14); }

  /* Adobe app update: progress, outcome note, log path, and the button beside Launch. */
  .upd { margin-bottom: 10px; }
  .upd-bar { height: 4px; border-radius: 3px; background: rgba(255,255,255,0.1); overflow: hidden; }
  .upd-fill { height: 100%; background: rgba(var(--acrgb),0.85); transition: width 0.4s ease; }
  .upd-fill.indet { opacity: 0.5; animation: pulse 1.6s infinite; }
  .upd-msg { font-size: 10.5px; color: rgba(255,255,255,0.5); margin-top: 4px;
             overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .upd-detail { white-space: normal; }   /* sizes and time left: wrap rather than lose the end */
  .upd-wait { white-space: normal; color: #f2c374; line-height: 1.45; }   /* "… Close After Effects to finish." */
  .card-note { font-size: 10.5px; color: rgba(255,255,255,0.55); margin-bottom: 10px; line-height: 1.45; }
  .card-note.warn { color: #f2c374; }
  .card-note.bad { color: #ff9b9b; }
  .note-btn { display: block; margin-top: 6px; padding: 5px 10px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.16);
              background: rgba(255,255,255,0.05); color: #e8e8ec; font-size: 11.5px; cursor: pointer; }
  .note-btn:hover:not(:disabled) { background: rgba(255,255,255,0.1); }
  .note-btn:disabled { opacity: 0.45; cursor: default; }
  .card-note.lock-note { margin: 8px 0 0; }
  .card-log { font-size: 10px; color: rgba(255,255,255,0.4); margin: -6px 0 10px; word-break: break-all; }
  .card-log .sel { user-select: text; -webkit-user-select: text; color: rgba(255,255,255,0.6); }
  /* 8px + a 1px border = Launch's 9px with none, so the two buttons line up. */
  .update-btn { flex-shrink: 0; padding: 8px 12px; border-radius: 9px; cursor: pointer; font-size: 12.5px; font-weight: 600;
                border: 1px solid rgba(239,159,39,0.35); background: rgba(239,159,39,0.12); color: #f2c374; }
  .update-btn:hover:not(:disabled) { background: rgba(239,159,39,0.2); }
  .update-btn:disabled { opacity: 0.5; cursor: default; }
  /* The menu beside Launch ("Launch with log…", "Remove…"): the update button's geometry, neutral like a ghost button. */
  .more-btn { flex-shrink: 0; padding: 8px 11px; border-radius: 9px; cursor: pointer; font-size: 12.5px;
              border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.05); color: #e8e8ec; }
  .more-btn:hover:not(:disabled) { background: rgba(255,255,255,0.1); }
  .more-btn:disabled { opacity: 0.5; cursor: default; }

  /* The list view (`row`): icon, name, version, update, Launch and ▾ on one line; anything longer (progress, notes, errors)
     goes on its own line below. Launch has a fixed width and ▾ is always there, so the buttons line up in every row and
     stay put when an app starts. Pills that only say all is well (.quiet) are left out. */
  .card.row { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(0, auto) auto; column-gap: 12px; align-items: center;
              padding: 8px 10px 8px 12px; border: none; border-radius: 0; background: none; }
  .card.row:hover { background: rgba(var(--acrgb),0.07); }
  .card.row + :global(.card.row) { border-top: 1px solid rgba(255,255,255,0.05); }
  .card.row > * { grid-column: 1 / -1; }
  .card.row > .card-head { grid-row: 1; grid-column: 1; margin: 0; gap: 12px; min-width: 0; }
  .card.row > .pills { grid-row: 1; grid-column: 2; margin: 0; justify-content: flex-end; }
  .card.row > .actions { grid-row: 1; grid-column: 3; }
  .card.row .pill.quiet { display: none; }
  .card.row .badge-img, .card.row .badge { width: 30px; height: 30px; border-radius: 7px; }
  .card.row .badge { font-size: 12px; }
  .card.row .head-text { display: flex; align-items: baseline; gap: 10px; }
  .card.row .app-name { font-size: 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card.row .app-ver { flex-shrink: 1000; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }   /* the name keeps its room longest */
  /* width, not flex-basis: WebKit sizes the column from the label otherwise, so it was too narrow and moved with the label. */
  .card.row .launch-wrap { flex: none; width: 96px; }
  .card.row .more-btn { flex: none; }
  .card.row .primary { padding: 7px 0; font-size: 12px; border-radius: 8px; }
  .card.row .more-btn { width: 30px; padding: 6px 0; font-size: 12px; border-radius: 8px; }
  .card.row .update-btn { order: -1; padding: 6px 11px; font-size: 12px; border-radius: 8px; }
  .card.row > .upd, .card.row > .card-note, .card.row > .card-err { margin: 6px 0 2px; }
  .card.row > .card-log { margin: 0 0 2px; }

  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }
</style>
