<script>
  import { tr } from "$lib/i18n";
  // One line about the Speech to Text language packs of an installed app, with the button that adds one: an install that went
  // through without its pack, an update of a Premiere Pro that has none, how an add ended. On the app's card, in Mud Hut's
  // Updates view and on the finished install (`progress`: there the add's own progress shows here too).
  import { upd, speechNoteFor, runSpeechPacks } from "$lib/updates.svelte.js";
  import { speechNoteView, stageLabel, downloadDetail, activeUpdate, waitSentence } from "$lib/updates-logic.js";

  let { prefix, id, row = null, progress = false } = $props();

  const note = $derived(speechNoteFor(prefix, id, row));
  const view = $derived(speechNoteView(note, $tr));
  const act = $derived(activeUpdate(upd.jobs[prefix], upd.prefixes[prefix]));
  const job = $derived(progress && upd.jobs[prefix]?.langs ? upd.jobs[prefix] : null);
  const locked = $derived(act ? waitSentence(act, upd.prefixes[prefix], $tr) : null);

  function add() {
    if (locked || !note) return;
    runSpeechPacks({ prefix, action: "add", app: id, name: note.name, version: note.version, build: note.build ?? note.version,
                     langs: note.langs, names: note.names });
  }
</script>

{#if job}
  <div class="sn">
    <div class="sn-bar"><div class="sn-fill" style="width: {job.pct ?? 100}%"></div></div>
    <div class="sn-text" class:warn={job.stage === "waiting"}>{job.msg || stageLabel(job.stage, $tr)}</div>
    {#if downloadDetail(job.bytes, $tr)}<div class="sn-text">{downloadDetail(job.bytes, $tr)}</div>{/if}
  </div>
{:else if view}
  <div class="sn">
    <span class="sn-text {view.cls}">{view.text}</span>
    {#if view.button}
      <button class="sn-btn" disabled={!!locked} title={locked ?? view.title ?? ""} onclick={add}>{view.button}</button>
    {/if}
  </div>
{/if}

<style>
  .sn { font-size: 10.5px; line-height: 1.45; margin-bottom: 10px; text-align: left; }
  .sn-text { color: rgba(255,255,255,0.55); word-break: break-word; }
  .sn-text.warn { color: #f2c374; }
  .sn-btn { background: none; border: none; padding: 0; margin-left: 5px; color: #8fd0ff; font-size: inherit; cursor: pointer;
            text-decoration: underline; white-space: nowrap; }
  .sn-btn:disabled { opacity: 0.5; cursor: default; }
  .sn-bar { height: 4px; border-radius: 3px; background: rgba(255,255,255,0.1); overflow: hidden; margin-bottom: 4px; }
  .sn-fill { height: 100%; background: linear-gradient(90deg, #2f7fd6, #31a8ff); transition: width 0.4s ease; }
</style>
