<script>
  import { t, tr } from "$lib/i18n";
  // One app widget — a per-app instance of the original Premiere card. Same
  // markup/interactions; self-contained launch state; tinted to the app's brand
  // color via --acrgb. Wired to the generic per-app command surface.
  import { launchApp, isAppAlive, cleanExitApp, forceQuitApp, adoptApp, currentStepApp } from "$lib/api.js";
  import { onDestroy, onMount } from "svelte";
  import { watchAway, takeBack } from "$lib/app-watch.js";
  import { logs, openLogFor } from "$lib/logs.svelte.js";
  import { logFor, showLog } from "$lib/log-sessions.js";
  import { upd, outcomeFor, speechNoteFor } from "$lib/updates.svelte.js";
  import { cardView, pickRow, installedProblem, speechNoteView, backLabel, backBlocked, activeUpdate, waitSentence } from "$lib/updates-logic.js";
  import { removableRow, removeVersion } from "$lib/app-remove.js";
  import { speechRow } from "$lib/speech-packs.js";
  import SpeechNote from "$lib/SpeechNote.svelte";
  import { cardStatus, fitPills } from "$lib/card-status.js";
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
  let watched = null;  // [id, prefix] the poll is about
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
  // Why the Update button is grey (Mud Hut's reason, or another job in the prefix).
  const reasonNote = $derived(uv.button?.reason && urow?.update?.can_update === false ? uv.button.reason : null);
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
    takeBack(app.id, prefix);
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
    watched = [app.id, prefix];
    if (gone) return watchAway(...watched);   // the answer came after the user left the tab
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

  // --- the status line: one line of pills, the rest behind "+n", all of it in full in a popover over the page. Nothing a
  // card has to say changes its height or moves its buttons (card-status.js).
  const speech = $derived(speechNoteView(speechNoteFor(prefix, app.id, urow), $tr));
  const items = $derived(cardStatus({
    uv, problem, speech, locked: launchLocked, reason: reasonNote, error, backWait,
    valid: info ? !!info.valid : null,
    // The display-fix state comes from Premiere's own preferences file, so it means nothing on any other card. Not applied
    // yet is normal before Premiere's first launch: the fix is applied before every launch, so this is not a warning.
    // Premiere 2026 has no fix to apply (it runs on Adobe's own DirectX display): the CLI sends display_fix_needed false.
    displayFix: app.id === "premiere" && info && info.display_fix_needed !== false ? (info.display_fix_applied ? "applied" : "pending") : null,
    run: running ? { display: step.detail?.display, neutronWine: step.detail?.neutron_wine } : null,
  }, $tr));
  // The list leaves out pills that only say all is well.
  const shown = $derived(row ? items.filter((i) => !i.cls.includes("quiet")) : items);
  let statusEl = $state(null), sizerEl = $state(null), room = $state(0), widths = $state([]), moreWidth = $state(0);
  function measure() {
    if (!sizerEl) return;
    const w = [...sizerEl.children].map((e) => Math.ceil(e.getBoundingClientRect().width));
    moreWidth = w.pop() ?? 0;
    widths = w;
  }
  $effect(() => { shown.map((i) => i.text); measure(); });
  onMount(() => { globalThis.document?.fonts?.ready?.then(measure); });
  const fits = $derived(room && widths.length === shown.length ? fitPills(widths, room, moreWidth) : shown.length);
  const hidden = $derived(shown.length - fits);
  const cut = $derived(fits === 1 && room > 0 && widths[0] > room - (hidden ? moreWidth + 6 : 0));

  // Is there more to read than the pills show?
  const says = (i) => !!(i.detail || i.button || i.progress);
  const more = $derived(hidden > 0 || cut || shown.some(says));

  let popOpen = $state(false), popEl = $state(null), popPos = $state(null), popFrom = null;
  function togglePop(e) {
    popFrom = e.currentTarget; menuOpen = false; popOpen = !popOpen;
  }
  function closePop(focusBack = false) {
    if (popOpen && focusBack) (popFrom?.isConnected ? popFrom : statusEl?.querySelector("button"))?.focus();
    popOpen = false;
  }
  $effect(() => {
    if (!popOpen || !popEl || !statusEl) { popPos = null; return; }
    items.map((i) => [i.text, i.detail]);   // it is placed again when it says something else
    const m = popEl.getBoundingClientRect();
    popPos = placeMenu({ anchor: { kind: "button", rect: statusEl.getBoundingClientRect() }, menu: { width: m.width, height: m.height },
                         view: { width: window.innerWidth, height: window.innerHeight }, avoid: headEl?.getBoundingClientRect() ?? null });
  });
  $effect(() => { if (popOpen && popPos && popEl && !popEl.contains(document.activeElement)) popEl.focus({ preventScroll: true }); });
  $effect(() => {
    if (!popOpen) return;
    const scrolled = (e) => { if (!popEl?.contains(e.target)) closePop(); };
    const resized = () => closePop();
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", resized);
    return () => { document.removeEventListener("scroll", scrolled, true); window.removeEventListener("resize", resized); };
  });
  $effect(() => { if (popOpen && !more) closePop(); });   // the job it was opened for is over
  const popStyle = $derived(popPos ? `left: ${popPos.left}px; top: ${popPos.top}px;` : "opacity: 0;");
  function runItem(b) {
    closePop();
    if (b.run === "back") goBack(); else onupdate?.("again", urow);
  }

  // The menu opens from the ▾ button, the Running button, or a right-click anywhere on the card
  // (what a tester tried first). Selectable text keeps the desktop's own menu (Copy). It opens
  // only when its button could: not while launching, updating or streaming a log.
  const menuBlocked = $derived(!running && (busy || launchLocked || logLive));
  function onContextMenu(e) {
    if (e.target?.closest?.(".sel, .pop, input, textarea, code")) return;
    e.preventDefault();
    if (menuBlocked) return;
    closePop();
    menuAnchor = { kind: "point", x: e.clientX, y: e.clientY };
    menuOpen = true;
  }
  // Where it opens (menu-place.js): below the button it came from, or at the pointer for a right-click; inside the
  // window and clear of the card's title row, so the app's name and icon stay visible. It is measured hidden first.
  let menuAnchor = $state(null);     // { kind: "button", el } | { kind: "point", x, y }
  let menuPos = $state(null);        // { left, top } in window coordinates
  function toggleMenu(el) {
    closePop();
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
    if (popOpen && !popEl?.contains(e.target) && !statusEl?.contains(e.target)) closePop();
    if (!menuOpen) return;
    if ([menuEl, moreEl, primaryEl].some((el) => el?.contains(e.target))) return;
    menuOpen = false;
  }
  function onWindowKeydown(e) {
    if (e.key !== "Escape") return;
    menuOpen = false; closePop(true);
  }
  $effect(() => {
    if (!menuOpen) return;
    const close = (e) => { if (!menuEl?.contains(e.target)) menuOpen = false; };
    const closeAll = () => (menuOpen = false);
    document.addEventListener("scroll", close, true);
    window.addEventListener("resize", closeAll);
    return () => { document.removeEventListener("scroll", close, true); window.removeEventListener("resize", closeAll); };
  });

  const menuStyle = $derived(menuPos ? `left: ${menuPos.left}px; top: ${menuPos.top}px;` : "visibility: hidden;");

  onDestroy(() => { gone = true; if (pollTimer) watchAway(...watched); stopPolling(); });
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

  <div class="status" bind:this={statusEl} bind:clientWidth={room}>
    {#each shown.slice(0, fits) as i (i.key)}
      {#if says(i) || cut}
        <button class="pill more {i.cls}" class:job={i.progress} aria-haspopup="dialog" aria-expanded={popOpen} title={i.full ?? i.text} onclick={togglePop}>
          {#if i.progress}<span class="job-fill" class:indet={i.progress.pct === null} style="width: {i.progress.pct ?? 100}%"></span>{/if}
          <span class="pill-text">{i.text}</span>{#if i.progress && i.progress.pct !== null}<span class="job-pct">{Math.round(i.progress.pct)}%</span>{/if}
        </button>
      {:else}
        <span class="pill {i.cls}" title={i.title ?? i.full ?? ""}><span class="pill-text">{i.text}</span></span>
      {/if}
    {/each}
    {#if hidden > 0}
      <button class="pill more plus" aria-haspopup="dialog" aria-expanded={popOpen} title={shown.slice(fits).map((i) => i.full ?? i.text).join(" · ")}
              aria-label={$tr("{n} more", { n: hidden })} onclick={togglePop}>+{hidden}</button>
    {/if}
    <!-- The natural widths, measured out of sight. -->
    <div class="sizer" aria-hidden="true" bind:this={sizerEl}>
      {#each shown as i (i.key)}<span class="pill" class:more={says(i)}><span class="pill-text">{i.text}</span>{#if i.progress && i.progress.pct !== null}<span class="job-pct">100%</span>{/if}</span>{/each}
      <span class="pill more plus">+9</span>
    </div>
  </div>
  {#if popOpen}
    <div class="pop" role="dialog" tabindex="-1" aria-label={app.name} bind:this={popEl} style={popStyle}>
      {#each items as i (i.key)}
        <div class="pop-item">
          <div class="pop-title {i.cls}">{i.full ?? i.text}</div>
          {#if i.key === "speech"}
            <SpeechNote {prefix} id={app.id} row={urow} />
          {:else}
            {#if i.detail}<div class="pop-text {i.detailCls ?? ''}" class:sel={i.key === "error"}>{i.detail}</div>
            {:else if i.title && i.title !== i.text}<div class="pop-text">{i.title}</div>{/if}
            {#if i.progress}
              <div class="upd-bar"><div class="upd-fill" class:indet={i.progress.pct === null} style="width: {i.progress.pct ?? 100}%"></div></div>
              {#if i.progress.detail}<div class="pop-text">{i.progress.detail}</div>{/if}
            {/if}
            {#if i.log}<div class="pop-text log">{$tr('Log:')} <span class="sel">{i.log}</span></div>{/if}
            {#if i.button}<button class="note-btn" disabled={i.button.disabled} title={i.button.title ?? ""} onclick={() => runItem(i.button)}>{i.button.label}</button>{/if}
          {/if}
        </div>
      {/each}
    </div>
  {/if}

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
    {#if uv.button}
      <button class="update-btn" disabled={uv.button.disabled}
              title={uv.button.reason ?? ""}
              onclick={() => onupdate?.(uv.button.action, urow)}>{uv.button.label}</button>
    {/if}
    <!-- Always there and always at the right edge, so nothing moves when an app starts or an update turns up. While the app
         runs it opens the Running menu. -->
    <button class="more-btn" title={$tr("More options")} aria-label={$tr("More options")} bind:this={moreEl}
            disabled={menuBlocked} onclick={() => toggleMenu(moreEl)}>▾</button>
  </div>
</article>

<style>
  /* Copied verbatim from the original Premiere card, with the hardcoded purple
     (rgba(154,92,245,…) / #9a5cf5 / #c9a4ff) replaced by the per-app --acrgb/--ac. */
  /* touch to force HMR CSS re-injection on cold tauri-dev start (dev-only bug) */
  .card { border-radius: 14px; padding: 14px; background: linear-gradient(155deg, rgba(var(--acrgb),0.16), #14141aF5); border: 1px solid color-mix(in srgb, rgb(var(--acrgb)) 30%, #000); }
  /* Every part has a fixed height, so every card has the same one. */
  .card-head { display: flex; align-items: center; gap: 10px; height: 38px; margin-bottom: 12px; }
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
  .app-name { font-size: 14px; line-height: 20px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .app-ver { font-size: 10.5px; line-height: 15px; color: rgba(255,255,255,0.4); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .status { position: relative; display: flex; align-items: center; gap: 6px; height: 21px; min-width: 0; margin-bottom: 11px; }
  .sizer { position: absolute; left: 0; top: 0; width: 0; height: 0; overflow: hidden; visibility: hidden; display: flex; gap: 6px; }
  .sizer .pill { flex: none; }
  .pill { position: relative; display: flex; align-items: center; box-sizing: border-box; height: 21px; min-width: 0; overflow: hidden; white-space: nowrap;
          font-family: inherit; line-height: 15px; font-size: 10px; padding: 0 8px; border-radius: 20px; background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.45); border: 1px solid rgba(255,255,255,0.08); }
  .pill.ok { background: rgba(60,200,140,0.12); color: #6fe3b0; border-color: rgba(60,200,140,0.25); }
  .pill.warn { background: rgba(239,159,39,0.12); color: #f2c374; border-color: rgba(239,159,39,0.25); }
  .pill.bad { background: rgba(226,75,74,0.12); color: #ff9b9b; border-color: rgba(226,75,74,0.25); }
  .pill-text { position: relative; overflow: hidden; text-overflow: ellipsis; }
  /* A pill with more to say: it opens the popover. */
  .pill.more { cursor: pointer; }
  .pill.more:not(.plus)::after { content: "›"; flex: none; position: relative; margin-left: 5px; opacity: 0.7; }
  .pill.more:hover { filter: brightness(1.25); }
  .pill.more:focus-visible { outline: 2px solid rgba(143,208,255,0.8); outline-offset: 1px; }
  .pill.plus { flex: none; color: rgba(255,255,255,0.7); }
  .pill.job { flex: 1; color: rgba(255,255,255,0.8); }
  .pill.job > .pill-text { flex: 1; text-align: left; }
  .pill.job.warn { color: #f2c374; }
  .job-fill { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(var(--acrgb),0.45); transition: width 0.4s ease; }
  .job-fill.indet { background: rgba(var(--acrgb),0.25); animation: pulse 1.6s infinite; }
  .job-pct { position: relative; flex: none; padding-left: 6px; }

  /* Over the page, placed like the menu: it never takes room in the card. */
  .pop { position: fixed; left: 0; top: 0; width: 280px; max-width: calc(100vw - 16px); max-height: calc(100vh - 16px); overflow-y: auto; box-sizing: border-box;
         background: #1a1a20; border: 1px solid rgba(255,255,255,0.12); border-radius: 10px; padding: 4px 13px; z-index: 11; box-shadow: 0 8px 24px -8px rgba(0,0,0,0.7); outline: none; }
  .pop-item { padding: 9px 0; }
  .pop-item + .pop-item { border-top: 1px solid rgba(255,255,255,0.07); }
  .pop-item :global(.sn) { margin: 3px 0 0; font-size: 11.5px; }
  .pop-title { font-size: 12px; font-weight: 600; color: #e8e8ec; overflow-wrap: anywhere; }
  .pop-title.ok { color: #6fe3b0; }
  .pop-title.warn { color: #f2c374; }
  .pop-title.bad { color: #ff9b9b; }
  .pop-text { margin-top: 3px; font-size: 11.5px; line-height: 1.45; color: rgba(255,255,255,0.7); overflow-wrap: anywhere; }
  .pop-text.log { font-size: 10.5px; color: rgba(255,255,255,0.45); }
  .pop .sel { user-select: text; -webkit-user-select: text; }
  .pop .upd-bar { margin-top: 7px; }

  .actions { display: flex; gap: 6px; }
  .launch-wrap { position: relative; flex: 1; min-width: 0; }
  .primary { position: relative; overflow: hidden; width: 100%; height: 34px; padding: 0 4px; border-radius: 9px; border: none; cursor: pointer; font-size: 12.5px; font-weight: 600; color: #fff; background: rgba(var(--acrgb),0.8); display: flex; align-items: center; justify-content: center; gap: 6px; }
  .btn-label { position: relative; z-index: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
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

  /* An update's bar in the popover, and the button beside Launch. */
  .upd-bar { height: 4px; border-radius: 3px; background: rgba(255,255,255,0.1); overflow: hidden; }
  .upd-fill { height: 100%; background: rgba(var(--acrgb),0.85); transition: width 0.4s ease; }
  .upd-fill.indet { opacity: 0.5; animation: pulse 1.6s infinite; }
  .note-btn { display: block; margin-top: 6px; padding: 5px 10px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.16);
              background: rgba(255,255,255,0.05); color: #e8e8ec; font-size: 11.5px; cursor: pointer; }
  .note-btn:hover:not(:disabled) { background: rgba(255,255,255,0.1); }
  .note-btn:disabled { opacity: 0.45; cursor: default; }
  /* One width whatever it says, so Launch beside it has one too. */
  .update-btn { flex: none; width: 94px; height: 34px; box-sizing: border-box; padding: 0 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border-radius: 9px; cursor: pointer; font-size: 12.5px; font-weight: 600;
                border: 1px solid rgba(239,159,39,0.35); background: rgba(239,159,39,0.12); color: #f2c374; }
  .update-btn:hover:not(:disabled) { background: rgba(239,159,39,0.2); }
  .update-btn:disabled { opacity: 0.5; cursor: default; }
  /* The menu beside Launch ("Launch with log…", "Remove…"): the update button's geometry, neutral like a ghost button. */
  .more-btn { flex: none; width: 34px; height: 34px; box-sizing: border-box; padding: 0; border-radius: 9px; cursor: pointer; font-size: 12.5px;
              border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.05); color: #e8e8ec; }
  .more-btn:hover:not(:disabled) { background: rgba(255,255,255,0.1); }
  .more-btn:disabled { opacity: 0.5; cursor: default; }

  /* The list view (`row`): icon, name, version, status, update, Launch and ▾, always on one line of one height. Launch has a
     fixed width and ▾ is always there, so the buttons line up in every row and stay put when an app starts. */
  .card.row { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(0, 1fr) auto; column-gap: 12px; align-items: center; height: 46px; box-sizing: border-box;
              padding: 0 10px 0 12px; border: none; border-radius: 0; background: none; }
  .card.row:hover { background: rgba(var(--acrgb),0.07); }
  .card.row + :global(.card.row) { box-shadow: inset 0 1px rgba(255,255,255,0.05); }
  .card.row > .card-head { grid-row: 1; grid-column: 1; margin: 0; gap: 12px; min-width: 0; }
  .card.row > .status { grid-row: 1; grid-column: 2; margin: 0; justify-content: flex-end; }
  .card.row > .actions { grid-row: 1; grid-column: 3; }
  .card.row .badge-img, .card.row .badge { width: 30px; height: 30px; border-radius: 7px; }
  .card.row .badge { font-size: 12px; }
  .card.row .head-text { display: flex; align-items: baseline; gap: 10px; }
  .card.row .app-name { font-size: 13px; min-width: 0; }
  .card.row .app-ver { flex-shrink: 1000; min-width: 0; }   /* the name keeps its room longest */
  /* width, not flex-basis: WebKit sizes the column from the label otherwise, so it was too narrow and moved with the label. */
  .card.row > .actions { gap: 8px; }
  .card.row .launch-wrap { flex: none; width: 96px; }
  .card.row .primary { height: 30px; font-size: 12px; border-radius: 8px; }
  .card.row .more-btn { width: 30px; height: 30px; font-size: 12px; border-radius: 8px; }
  .card.row .update-btn { order: -1; height: 30px; font-size: 12px; border-radius: 8px; }

  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }
</style>
