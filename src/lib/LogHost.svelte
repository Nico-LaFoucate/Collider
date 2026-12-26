<script>
  import { tr } from "$lib/i18n";
  // Every "Launch with log…" window of the page, bottom-right: the open one, and a small bar with a Show button for
  // each hidden one. Mounted once by the page, so switching tabs or prefixes keeps the windows and their text.
  import LogWindow from "$lib/LogWindow.svelte";
  import { logs } from "$lib/logs.svelte.js";
  import { showLog, hideLog, closeLog, logStarted, logLaunched, logEnded } from "$lib/log-sessions.js";
</script>

{#if logs.list.length}
  <div class="logs">
    {#each logs.list as s (s.id)}
      <LogWindow app={s.app} prefix={s.prefix} hidden={s.hidden}
                 onstart={() => logStarted(logs.list, s.id)}
                 onlaunched={(pid) => logLaunched(logs.list, s.id, pid)}
                 onended={() => logEnded(logs.list, s.id)}
                 onhide={() => hideLog(logs.list, s.id)}
                 onclose={() => closeLog(logs.list, s.id)} />
      {#if s.hidden}
        <div class="log-bar" title={s.prefix}>
          <span class="log-dot" class:live={s.live}></span>
          <span class="log-name">{$tr("{name} — log", { name: s.app.name })}</span>
          <button class="log-btn" onclick={() => showLog(logs.list, s.id)}>{$tr("Show")}</button>
          {#if !s.live}
            <button class="log-btn" onclick={() => closeLog(logs.list, s.id)}>{$tr("Close")}</button>
          {/if}
        </div>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .logs { position: fixed; right: 24px; bottom: 24px; z-index: 150; max-height: calc(100vh - 48px);
          display: flex; flex-direction: column; align-items: flex-end; gap: 8px; pointer-events: none; }
  .logs > :global(*) { pointer-events: auto; }
  .log-bar { display: flex; align-items: center; gap: 9px; flex-shrink: 0; max-width: min(420px, calc(100vw - 48px));
             padding: 7px 8px 7px 13px; border-radius: 10px; background: #17171c; color: #e8e8ec;
             border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 10px 28px -10px rgba(0,0,0,0.8); }
  .log-dot { width: 7px; height: 7px; border-radius: 50%; background: rgba(255,255,255,0.3); flex-shrink: 0; }
  .log-dot.live { background: #7ee2a8; }
  .log-name { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .log-btn { padding: 5px 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.16); flex-shrink: 0;
             background: rgba(255,255,255,0.05); color: #e8e8ec; font-size: 12px; cursor: pointer; }
  .log-btn:hover { background: rgba(255,255,255,0.10); }
</style>
