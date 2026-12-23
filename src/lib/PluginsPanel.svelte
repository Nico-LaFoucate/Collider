<script>
  import { t, tr } from "$lib/i18n";
  // Plugins tab: what the selected prefix holds, and a way to add more. `neutron plugins` does the work
  // (where each kind of file goes, the extension signature check, running a vendor installer in the
  // prefix); this panel picks or receives files, shows the engine's verdict for each, and opens folders.
  // A picked or dropped FOLDER is looked through first (core/plugin_folders.rs): an unpacked extension panel
  // (a folder with CSXS/manifest.xml) is copied into the prefix by Collider, since Neutron takes extensions
  // only as .zxp packages; the plugins, packages and scripts in it go to Neutron as before.
  import { onMount } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import { pluginsList, pluginsFolders, pluginsInstall, pluginsExpand, pluginsInstallCepFolder,
           pluginsRemove, programUninstall, openPrefixFolder, chooseFolder } from "$lib/api.js";

  let { prefix } = $props();

  const APP_NAMES = { aftereffects: "After Effects", photoshop: "Photoshop", illustrator: "Illustrator" };
  // What the file picker offers (the engine also takes a folder of .aex/.prm/.8bf/.aip files).
  const EXTENSIONS = ["aex", "prm", "8bf", "8li", "8ba", "8bi", "8be", "8bx", "8by", "8bs", "aip", "vst3",
                      "jsx", "jsxbin", "zxp", "ccx", "exe", "msi"];
  const FOLDER_LABELS = {
    shared: "After Effects, Premiere Pro and Media Encoder plugins",
    extensions: "Extension panels",
    uxp: "UXP plugins",
    vst3: "VST3 audio plugins",
    "aftereffects-plugins": "After Effects only plugins",
    "aftereffects-scripts": "After Effects scripts (ScriptUI panels)",
    "photoshop-plugins": "Photoshop plugins",
    "photoshop-scripts": "Photoshop scripts",
    "illustrator-plugins": "Illustrator plugins",
    "illustrator-scripts": "Illustrator scripts",
  };

  let inv = $state(null);
  let folders = $state({});
  let error = $state(null);
  let loading = $state(true);
  let busy = $state(false);          // an install is running (a vendor installer may take minutes)
  let busyText = $state("");
  let results = $state(null);        // the engine's per-file verdicts of the last install
  let note = $state(null);
  let skipped = $state([]);          // installers found inside a chosen folder; never run on their own
  let pendingScripts = $state(null); // scripts waiting for "which app is this for?"
  let scriptApp = $state(null);
  let dropping = $state(false);
  // Remove: the plugin waiting for "Remove …?" ({kind: "file"|"program", name, path?}), the one being removed
  // (its key), and the last outcome ({ok, text}).
  let confirmRemove = $state(null);
  let removing = $state(null);
  let removed = $state(null);

  // The apps in this prefix that take scripts.
  let scriptApps = $derived(inv ? Object.keys(APP_NAMES).filter((a) => a in (inv.apps ?? {})) : []);
  // The folders most plugins go into first, in FOLDER_LABELS' order; any the engine adds later at the end.
  let folderList = $derived([
    ...Object.keys(FOLDER_LABELS).filter((k) => folders[k]),
    ...Object.keys(folders).filter((k) => !(k in FOLDER_LABELS)),
  ].map((k) => [k, folders[k]]));

  async function load() {
    loading = true;
    error = null;
    try {
      const [l, f] = await Promise.all([pluginsList(prefix), pluginsFolders(prefix)]);
      inv = l;
      folders = f.folders ?? {};
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  const join = (dir, name) => (dir ? `${dir.replace(/\/+$/, "")}/${name}` : null);

  // Files go to the Trash (core/plugin_folders.rs: only from the prefix's plugin folders); a program runs its own
  // uninstaller, which may show a window and wait for the user.
  async function doRemove() {
    const r = confirmRemove;
    confirmRemove = null;
    if (!r) return;
    removing = r.key;
    removed = null;
    try {
      if (r.kind === "program") {
        await programUninstall(prefix, r.name);
        removed = { ok: true, text: t("{name} is uninstalled.", { name: r.name }) };
      } else {
        const out = await pluginsRemove(prefix, r.path);
        removed = { ok: true, text: out.to === "trash"
          ? t("{name} is in the Trash. Restore it from there if you need it again; restart the Adobe app to unload it.", { name: r.name })
          : t("{name} was moved to {path}. Restart the Adobe app to unload it.", { name: r.name, path: out.to }) };
      }
    } catch (e) {
      removed = { ok: false, text: t("{name} was not removed: {error}", { name: r.name, error: String(e) }) };
    } finally {
      removing = null;
      await load();
    }
  }

  const isScript = (p) => /\.(jsx|jsxbin)$/i.test(p);
  const isInstaller = (p) => /\.(exe|msi)$/i.test(p);
  const base = (p) => p.replace(/\/+$/, "").split("/").pop();

  // Folders are looked through first; extension folders are installed here, scripts need to know their app,
  // and everything else is placed by its type. Ask once for the scripts, install the rest right away.
  async function install(paths) {
    if (!paths?.length || busy) return;
    busy = true;
    busyText = t("Looking through what you added…");
    const cep = [], files = [], found = [];
    try {
      for (const p of paths) {
        try {
          const r = await pluginsExpand(p);
          for (const it of r.items ?? []) (it.how === "cep" ? cep : files).push(it.path);
          found.push(...(r.skipped ?? []));
        } catch {
          files.push(p);   // let Neutron say what it makes of it
        }
      }
    } finally {
      busy = false;
    }
    skipped = found;
    const scripts = files.filter(isScript);
    const rest = files.filter((p) => !isScript(p));
    if (cep.length) await runCep(cep);
    if (scripts.length) {
      pendingScripts = scripts;
      scriptApp = scriptApps.length === 1 ? scriptApps[0] : null;
    }
    if (rest.length) await run(rest, null);
  }

  async function installScripts() {
    const files = pendingScripts;
    pendingScripts = null;
    await run(files, scriptApp);
  }

  async function run(files, app) {
    busy = true;
    busyText = files.some(isInstaller)
      ? t("Running the installer. Finish it in its own window; this waits until it is done.")
      : t("Installing…");
    try {
      const r = await pluginsInstall(prefix, files, app);
      results = [...(results ?? []), ...(r.installed ?? [])];
      note = (r.installed ?? []).some((x) => x.ok) ? r.note : note;
    } catch (e) {
      results = [...(results ?? []), ...files.map((f) => ({ file: f, ok: false, reason: String(e) }))];
    } finally {
      busy = false;
      await load();
    }
  }

  // Unpacked extension panels, one at a time: each is a copy into the prefix's CEP extensions folder.
  async function runCep(dirs) {
    busy = true;
    busyText = dirs.length === 1 ? t("Installing the extension {name}…", { name: base(dirs[0]) }) : t("Installing {n} extensions…", { n: dirs.length });
    const out = [];
    try {
      for (const d of dirs) {
        try { out.push(await pluginsInstallCepFolder(prefix, d)); }
        catch (e) { out.push({ file: d, ok: false, type: "extension panel", reason: String(e) }); }
      }
    } finally {
      results = [...(results ?? []), ...out];
      if (out.some((x) => x.ok)) note = t("Restart the Adobe app to load what was installed.");
      busy = false;
      await load();
    }
  }

  async function pickFiles() {
    const picked = await open({ multiple: true, directory: false, title: t("Choose plugins to install"),
                                filters: [{ name: t("Plugins, extensions, scripts and installers"), extensions: EXTENSIONS }] });
    if (picked) install(Array.isArray(picked) ? picked : [picked]);
  }

  async function pickFolder() {
    const picked = await chooseFolder(t("Choose a folder: an extension panel, a plugin's folder, or a download holding several"));
    if (picked) install([picked]);
  }

  let folderError = $state(null);
  async function show(path) {
    folderError = null;
    try { await openPrefixFolder(path); } catch (e) { folderError = String(e); }
  }

  onMount(() => {
    load();
    let unlisten = null;
    getCurrentWebview()
      .onDragDropEvent((ev) => {
        const t = ev.payload.type;
        if (t === "enter" || t === "over") dropping = true;
        else if (t === "leave") dropping = false;
        else if (t === "drop") { dropping = false; install(ev.payload.paths); }
      })
      .then((u) => (unlisten = u))
      .catch(() => {});
    return () => unlisten?.();
  });
</script>

<div class="clamp">
  <section class="group">
    <div class="group-head"><div>
      <div class="group-title">{$tr("Add plugins")}</div>
      <div class="group-desc">{$tr("Close the Adobe apps before running an installer, and restart an app to load what you added. A whole program goes in from the home page, under Programs.")}</div>
    </div></div>
    <div class="drop" class:dropping>
      <svg class="drop-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14" /></svg>
      <div class="title-4">{$tr("Drop plugins or folders here")}</div>
      <div class="drop-text dim">
        {$tr("Effects (.aex), extension panels (.zxp, or an unpacked extension folder), UXP plugins (.ccx), ScriptUI scripts (.jsx), VST3 plugins or a vendor's installer. A folder can hold several: each extension, package, script and plugin in it is installed. Neutron puts each where its Windows installer would.")}
      </div>
      <div class="button-row">
        <button class="btn pill suggested" onclick={pickFiles} disabled={busy}>{$tr("Choose files…")}</button>
        <button class="btn pill" onclick={pickFolder} disabled={busy}>{$tr("Import a folder…")}</button>
      </div>
      {#if busy}<div class="busy"><span class="spinner"></span><span>{busyText}</span></div>{/if}
    </div>

    {#if pendingScripts}
      <div class="boxed-list">
        <div class="row vertical">
          <div class="row-main">
            <div class="row-title">{pendingScripts.length === 1 ? $tr("Which app is this script for?") : $tr("Which app are these scripts for?")}</div>
            <div class="row-sub">{pendingScripts.map(base).join(", ")}</div>
          </div>
          {#if scriptApps.length}
            <div class="ask-row">
              {#each scriptApps as a}
                <label class="ask-opt"><input class="radio-btn" type="radio" bind:group={scriptApp} value={a} /> {APP_NAMES[a]}</label>
              {/each}
            </div>
            <div class="button-row start">
              <button class="btn suggested" disabled={!scriptApp || busy} onclick={installScripts}>{$tr("Install")}</button>
              <button class="btn" onclick={() => (pendingScripts = null)}>{$tr("Cancel")}</button>
            </div>
          {:else}
            <div class="banner warn"><span>{$tr("Scripts go into After Effects, Photoshop or Illustrator, and none of them is installed in this prefix.")}</span></div>
            <div class="button-row start"><button class="btn" onclick={() => (pendingScripts = null)}>{$tr("OK")}</button></div>
          {/if}
        </div>
      </div>
    {/if}

    {#if results?.length || skipped.length}
      <div class="boxed-list">
        {#each results ?? [] as r}
          <div class="row">
            <span class="dot {r.ok ? 'ok' : 'bad'}"></span>
            <div class="row-main">
              <div class="row-title">{r.name ?? base(r.file)}</div>
              <div class="row-sub">
                {#if r.ok}
                  {$tr(r.type ?? "installed")}{r.replaced ? $tr(", replaced the one that was there") : ""}{r.note ? ` · ${r.note}` : ""}
                {:else}
                  {$tr(r.reason ?? "not installed")}
                {/if}
              </div>
            </div>
          </div>
        {/each}
        {#if skipped.length}
          <div class="row">
            <span class="dot warn"></span>
            <div class="row-main">
              <div class="row-title">{$tr("Installers not run: {names}", { names: skipped.map(base).join(", ") })}</div>
              <div class="row-sub">{$tr("An installer in a folder is never run on its own. If it is the one you need, choose it with Choose files.")}</div>
            </div>
          </div>
        {/if}
        <div class="row results-foot">
          <div class="row-main">{#if note}<div class="row-sub t-success">{note}</div>{/if}</div>
          <button class="btn flat sm" onclick={() => { results = null; note = null; skipped = []; }}>{$tr("Clear")}</button>
        </div>
      </div>
    {/if}
  </section>

  {#if error}
    <div class="banner err"><span>{error}</span></div>
  {/if}

  {#if removed}
    <div class="banner {removed.ok ? 'ok' : 'err'}"><span>{removed.text}</span>
      <button class="btn flat sm" onclick={() => (removed = null)}>{$tr("Dismiss")}</button></div>
  {/if}
  {#if removing?.startsWith("prog:")}
    <div class="banner"><span class="spinner"></span><span>{$tr("Running the uninstaller. Finish it in its own window; this waits until it is done.")}</span></div>
  {/if}

  {#if loading && !inv}
    <div class="busy center"><span class="spinner"></span><span class="dim">{$tr("Looking at the prefix…")}</span></div>
  {:else if inv}
    <section class="group">
      <div class="group-head"><div>
        <div class="group-title">{$tr("Effects")}</div>
        <div class="group-desc">{$tr("After Effects, Premiere Pro and Media Encoder all load these.")}</div>
      </div></div>
      <div class="boxed-list">
        {#each inv.shared as n}
          <div class="row"><div class="row-main"><div class="row-title">{n}</div></div>
            {#if folders.shared}<button class="btn flat sm danger rm" disabled={!!removing || busy} title={$tr("Remove")}
                    onclick={() => (confirmRemove = { key: "fx:" + n, kind: "file", name: n, path: join(folders.shared, n)})}>{removing === "fx:" + n ? $tr("Removing…") : $tr("Remove")}</button>{/if}</div>
        {:else}
          <div class="row"><div class="row-main"><div class="row-sub">{$tr("None installed.")}</div></div></div>
        {/each}
      </div>
    </section>
    <section class="group">
      <div class="group-head"><div>
        <div class="group-title">{$tr("Extension panels")}</div>
        <div class="group-desc">{$tr("In the Adobe apps, under Window > Extensions.")}</div>
      </div></div>
      <div class="boxed-list">
        {#each inv.extensions as e (e.id)}
          <div class="row"><div class="row-main"><div class="row-title">{e.name}</div></div>
            {#if e.version}<span class="row-sub">{e.version}</span>{/if}
            {#if e.path}<button class="btn flat sm danger rm" disabled={!!removing || busy} title={$tr("Remove")}
                    onclick={() => (confirmRemove = { key: "cep:" + e.id, kind: "file", name: e.name, path: e.path})}>{removing === "cep:" + e.id ? $tr("Removing…") : $tr("Remove")}</button>{/if}</div>
        {:else}
          <div class="row"><div class="row-main"><div class="row-sub">{$tr("None installed.")}</div></div></div>
        {/each}
      </div>
    </section>
    <section class="group">
      <div class="group-head"><div><div class="group-title">{$tr("UXP plugins")}</div></div></div>
      <div class="boxed-list">
        {#each inv.uxp ?? [] as e (e.path)}
          <div class="row"><div class="row-main"><div class="row-title">{e.name}</div></div>
            {#if e.version}<span class="row-sub">{e.version}</span>{/if}
            <button class="btn flat sm danger rm" disabled={!!removing || busy} title={$tr("Remove")}
                    onclick={() => (confirmRemove = { key: "uxp:" + e.path, kind: "file", name: e.name, path: e.path})}>{removing === "uxp:" + e.path ? $tr("Removing…") : $tr("Remove")}</button></div>
        {:else}
          <div class="row"><div class="row-main"><div class="row-sub">{$tr("None installed.")}</div></div></div>
        {/each}
      </div>
    </section>
    {#if inv.vst3?.length}
      <section class="group">
        <div class="group-head"><div><div class="group-title">{$tr("VST3 audio plugins")}</div></div></div>
        <div class="boxed-list">
          {#each inv.vst3 as n}<div class="row"><div class="row-main"><div class="row-title">{n}</div></div>
            {#if folders.vst3}<button class="btn flat sm danger rm" disabled={!!removing || busy} title={$tr("Remove")}
                    onclick={() => (confirmRemove = { key: "vst:" + n, kind: "file", name: n, path: join(folders.vst3, n)})}>{removing === "vst:" + n ? $tr("Removing…") : $tr("Remove")}</button>{/if}</div>{/each}
        </div>
      </section>
    {/if}
    <section class="group">
      <div class="group-head"><div><div class="group-title">{$tr("Other programs in this prefix")}</div></div></div>
      <div class="boxed-list">
        {#each inv.programs as p (p.name)}
          <div class="row"><div class="row-main"><div class="row-title">{p.name}</div>
            {#if p.publisher || p.version}<div class="row-sub">{[p.publisher, p.version].filter(Boolean).join(" · ")}</div>{/if}
          </div>
            <button class="btn flat sm danger rm" disabled={!!removing || busy} title={$tr("Remove")}
                    onclick={() => (confirmRemove = { key: "prog:" + p.name, kind: "program", name: p.name})}>{removing === "prog:" + p.name ? $tr("Removing…") : $tr("Remove")}</button></div>
        {:else}
          <div class="row"><div class="row-main"><div class="row-sub">{$tr("None.")}</div></div></div>
        {/each}
      </div>
    </section>
    <section class="group">
      <div class="group-head"><div>
        <div class="group-title">{$tr("Folders")}</div>
        <div class="group-desc">{$tr("To add a plugin by hand, put it in its folder.")}</div>
      </div></div>
      <div class="boxed-list">
        {#each folderList as [key, path] (key)}
          <button class="row activatable" onclick={() => show(path)} title={path}>
            <div class="row-main">
              <div class="row-title">{$tr(FOLDER_LABELS[key] ?? key)}</div>
              <div class="row-sub ellipsis">{path}</div>
            </div>
            <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 3H3.5a.5.5 0 0 0-.5.5v9a.5.5 0 0 0 .5.5h9a.5.5 0 0 0 .5-.5V9.5M9.5 3H13v3.5M13 3 7.5 8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        {/each}
      </div>
      {#if folderError}
        <div class="banner err" style="margin-top: 10px"><span>{folderError}</span></div>
      {/if}
    </section>
  {/if}
</div>

{#if confirmRemove}
  <div class="dialog-back">
    <div class="dialog" role="alertdialog" aria-labelledby="rm-h">
      <div class="dialog-h" id="rm-h">{confirmRemove.kind === "program" ? $tr("Uninstall {name}?", { name: confirmRemove.name }) : $tr("Remove {name}?", { name: confirmRemove.name })}</div>
      {#if confirmRemove.kind === "program"}
        <div class="dialog-p">{$tr("This runs {name}'s own uninstaller in this prefix, the way Windows does. It may show its window; finish it there. The plugins it installed go with it.", { name: confirmRemove.name })}</div>
      {:else}
        <div class="dialog-p">{$tr("It moves to the Trash, so you can restore it from there.")}</div>
        <div class="dialog-p selectable caption dim">{confirmRemove.path}</div>
      {/if}
      <div class="dialog-p">{$tr("Close the Adobe apps first, or restart them afterwards.")}</div>
      <div class="dialog-actions">
        <button class="btn" onclick={() => (confirmRemove = null)}>{$tr("Cancel")}</button>
        <button class="btn destructive" onclick={doRemove}>{confirmRemove.kind === "program" ? $tr("Uninstall") : $tr("Remove")}</button>
      </div>
    </div>
  </div>
{/if}

<svelte:window onkeydown={(e) => { if (e.key === "Escape" && confirmRemove) confirmRemove = null; }} />

<style>
  .drop { display: flex; flex-direction: column; align-items: center; gap: 10px; text-align: center;
          padding: 26px 22px; border-radius: var(--radius); border: 2px dashed rgba(var(--fg-rgb),0.16);
          transition: border-color 160ms ease, background-color 160ms ease; }
  .drop.dropping { border-color: var(--accent); background: rgba(var(--accent-rgb), 0.1); }
  .drop-icon { width: 34px; height: 34px; fill: none; stroke: var(--accent); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .drop-text { font-size: 13px; line-height: 1.5; max-width: 520px; }
  .busy { display: flex; align-items: center; gap: 10px; font-size: 13.5px; }
  .busy.center { justify-content: center; padding: 20px; }
  .ask-row { display: flex; gap: 18px; flex-wrap: wrap; }
  .ask-opt { font-size: 14px; display: flex; align-items: center; gap: 7px; cursor: pointer; }
  .results-foot { min-height: 44px; }
  /* Remove: quiet until the row is hovered, like a row's secondary action in libadwaita. */
  .rm { opacity: 0.55; transition: opacity 140ms ease, background-color 140ms ease; }
  .row:hover .rm, .rm:focus-visible { opacity: 1; }
</style>
