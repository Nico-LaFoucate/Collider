<script>
  import { t, tr } from "$lib/i18n";
  // "Speech to Text languages…" from Premiere Pro's or Media Encoder's menu: the language packs that are installed and the
  // ones Adobe has, with Add and Remove. Collider runs `mudhut speech-packs` and shows what it says (speech-packs.js).
  //
  // Adding and removing are jobs in the shared store, so the card shows them too and this window can be closed meanwhile.
  import { onMount } from "svelte";
  import { upd, runSpeechPacks } from "$lib/updates.svelte.js";
  import { speechPacks } from "$lib/api.js";
  import { speechList } from "$lib/speech-packs.js";
  import { activeUpdate, waitSentence, stageLabel, downloadDetail } from "$lib/updates-logic.js";

  // req = { prefix, app: {id, name}, row (Mud Hut's row for the card's install), version (--version or null) }
  let { req, prefixName, onclose } = $props();

  let list = $state(null);        // speechList(), null until Mud Hut answered
  let result = $state(null);      // how the last Add or Remove ended (speechOutcome)
  let asking = $state(null);      // the language whose Remove waits for its confirmation
  const job = $derived(upd.jobs[req.prefix]?.langs ? upd.jobs[req.prefix] : null);
  const act = $derived(activeUpdate(upd.jobs[req.prefix], upd.prefixes[req.prefix]));
  const locked = $derived(act ? waitSentence(act, upd.prefixes[req.prefix], $tr) : null);
  const groups = $derived(list ? [[$tr("Installed"), list.installed], [$tr("Available from Adobe"), list.available]].filter((g) => g[1].length) : []);

  async function load() {
    try { list = speechList(await speechPacks({ action: "list", prefix: req.prefix, app: req.app.id, version: req.version }), req.app, t); }
    catch (e) { list = speechList(null, req.app, t, e); }
  }
  onMount(load);

  async function run(action, p) {
    if (locked) return;
    asking = null; result = null;
    // Mud Hut listed exactly this build: naming it leaves nothing to guess when another year is installed too.
    const build = list?.app?.version ?? req.row?.installed?.version ?? null;
    result = await runSpeechPacks({ prefix: req.prefix, action, app: req.app.id, name: req.app.name, version: build ?? req.version,
                                    langs: [p.lang], names: [p.name] });
    await load();
  }

  function onkeydown(e) { if (e.key === "Escape") { if (asking) asking = null; else onclose?.(); } }
</script>

<svelte:window {onkeydown} />

<div class="ud-back">
  <div class="ud" role="dialog" aria-modal="true" aria-labelledby="sp-title">
    <div class="ud-title" id="sp-title">{$tr("Speech to Text languages")}</div>
    <div class="ud-line">{$tr("{name} in “{prefix}”. It needs a language pack for each language people speak in your recordings.",
      { name: `${req.app.name} ${list?.app?.year ?? req.row?.installed?.year ?? ""}`.trim(), prefix: prefixName })}</div>

    {#if !list}
      <div class="ud-line muted">{$tr("Asking Adobe which languages there are…")}</div>
      <div class="ud-bar"><div class="ud-fill indet"></div></div>
    {:else if list.block}
      <div class="ud-block">{list.block}</div>
    {/if}

    {#if job}
      <div class="sp-job">
        <div class="ud-line">{job.label}</div>
        <div class="ud-bar"><div class="ud-fill" class:indet={job.pct === null} style="width: {job.pct ?? 100}%"></div></div>
        <!-- Waiting for apps to close: Mud Hut's sentence names them. -->
        <div class="ud-line {job.stage === 'waiting' ? 'wait' : 'muted sp-msg'}">{job.msg || stageLabel(job.stage, $tr)}</div>
        {#if downloadDetail(job.bytes, $tr)}<div class="ud-line muted">{downloadDetail(job.bytes, $tr)}</div>{/if}
      </div>
    {:else if locked}
      <div class="ud-block">{locked}</div>
    {:else if result}
      <div class="ud-block" class:good={(result.state === "added" || result.state === "removed") && !result.warn}
           class:bad={result.state === "failed"} role="status">{result.message}</div>
    {/if}

    {#if groups.length}
      <div class="sp-list">
        {#each groups as [title, packs] (title)}
          <div class="sp-group">{title}</div>
          {#each packs as p (p.lang)}
            <div class="sp-row">
              <span class="sp-name">{$tr(p.name)}{#if p.note}<span class="sp-note">{p.note}</span>{/if}</span>
              {#if asking === p.lang}
                <button class="sp-btn danger" onclick={() => run("remove", p)}>{$tr("Remove {name}", { name: $tr(p.name) })}</button>
                <button class="sp-btn" onclick={() => (asking = null)}>{$tr("Cancel")}</button>
              {:else}
                {#if p.size}<span class="sp-size">{p.size}</span>{/if}
                <button class="sp-btn" disabled={!!locked} title={locked ?? ""} aria-label="{p.action === 'add' ? $tr('Add') : $tr('Remove')} {$tr(p.name)}"
                        onclick={() => (p.action === "add" ? run("add", p) : (asking = p.lang))}>{p.action === "add" ? $tr("Add") : $tr("Remove")}</button>
              {/if}
            </div>
          {/each}
        {/each}
      </div>
    {/if}
    {#if list?.incomplete && groups.length}
      <div class="ud-line muted">{$tr("Adobe couldn't be reached, so only the languages that are already here are listed.")}</div>
    {/if}

    <div class="ud-actions">
      <button class="ud-ghost" onclick={() => onclose?.()}>{$tr("Close")}</button>
      {#if job}<span class="ud-line muted">{$tr("It keeps going when you close this window.")}</span>{/if}
    </div>
  </div>
</div>

<style>
  /* UpdateDialog's panel, lines and buttons. The list scrolls inside it, so the outcome and Close stay in view. */
  .ud-back { position: fixed; inset: 0; z-index: 200; background: rgba(0,0,0,0.55);
             display: flex; align-items: center; justify-content: center; padding: 24px; }
  .ud { width: 100%; max-width: 460px; max-height: calc(100vh - 48px);
        padding: 20px 22px; border-radius: 12px; background: #17171c;
        border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 18px 48px -12px rgba(0,0,0,0.8);
        display: flex; flex-direction: column; gap: 9px; color: #e8e8ec; }
  .ud > * { flex-shrink: 0; }
  .ud-title { font-size: 15px; font-weight: 600; color: #f0f0f2; margin-bottom: 2px; }
  .ud-line { font-size: 12.5px; color: rgba(255,255,255,0.7); line-height: 1.5; word-break: break-word; }
  .ud-line.muted { color: rgba(255,255,255,0.45); }
  .ud-line.wait { color: #f2c374; }
  .ud-bar { height: 4px; border-radius: 3px; background: rgba(255,255,255,0.1); overflow: hidden; }
  .ud-fill { height: 100%; background: linear-gradient(90deg, #2f7fd6, #31a8ff); transition: width 0.4s ease; }
  .ud-fill.indet { width: 100%; background: rgba(255,255,255,0.6); animation: pulse 1.6s infinite; }
  .ud-block { font-size: 12.5px; line-height: 1.5; padding: 9px 11px; border-radius: 8px;
              background: rgba(239,159,39,0.10); border: 1px solid rgba(239,159,39,0.28); color: #f2c374; word-break: break-word; }
  .ud-block.bad { background: rgba(226,75,74,0.10); border-color: rgba(226,75,74,0.28); color: #ff9b9b; }
  .ud-block.good { background: rgba(60,200,140,0.10); border-color: rgba(60,200,140,0.25); color: #6fe3b0; }
  .sp-msg { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }   /* a retry's note carries whole addresses */
  .sp-job { display: flex; flex-direction: column; gap: 6px; }
  .ud > .sp-list { flex: 0 1 auto; min-height: 90px; overflow-y: auto; border: 1px solid rgba(255,255,255,0.08); border-radius: 8px;
                   padding: 4px 11px 6px; }
  .sp-group { font-size: 11.5px; color: rgba(255,255,255,0.45); margin: 7px 0 3px; }
  .sp-row { display: flex; align-items: center; gap: 9px; min-height: 30px; font-size: 12.5px; }
  .sp-name { flex: 1; min-width: 0; color: rgba(255,255,255,0.85); }
  .sp-note { display: block; font-size: 11px; color: #f2c374; }
  .sp-size { font-size: 11.5px; color: rgba(255,255,255,0.45); font-variant-numeric: tabular-nums; }
  .sp-btn { padding: 4px 11px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.05);
            color: #e8e8ec; font-size: 11.5px; cursor: pointer; }
  .sp-btn:hover:not(:disabled) { background: rgba(255,255,255,0.1); }
  .sp-btn.danger { color: #ff9b9b; border-color: rgba(255,107,107,0.4); }
  .sp-btn:disabled { opacity: 0.45; cursor: default; }
  .ud-actions { display: flex; align-items: center; gap: 9px; margin-top: 8px; }
  .ud-ghost { padding: 8px 14px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.16);
              background: rgba(255,255,255,0.05); color: #e8e8ec; font-size: 12.5px; cursor: pointer; }
  @keyframes pulse { 0%,100% { opacity: 0.5; } 50% { opacity: 0.2; } }
</style>
