<script>
  import { tr } from "$lib/i18n";
  // Support: the ways to fund Neutron, in the website's own words (neutronproject.org/#support), and where a
  // problem goes instead. Links open in the desktop's browser through openLink (api.js), as ReportDialog's do.
  import { onMount } from "svelte";
  import { openLink as open } from "$lib/api.js";
  import { getVersion } from "@tauri-apps/api/app";

  const WAYS = [
    { name: "Patreon", body: "Monthly support through Patreon.", label: "Become a patron",
      url: "https://patreon.com/neutronproject" },
    { name: "GitHub Sponsors", body: "Sponsor directly through GitHub, one-time or recurring.", label: "Sponsor on GitHub",
      url: "https://github.com/sponsors/Nico-LaFoucate" },
    { name: "Ko-fi", body: "Donate through Ko-fi, one-time or monthly.", label: "Support on Ko-fi",
      url: "https://ko-fi.com/neutroncollider" },
  ];
  const STUDIOS = "mailto:contact@neutronproject.org?subject=NEUTRON%20-%20";
  const SITE = "https://neutronproject.org";
  const BUG_FORM = "https://github.com/Nico-LaFoucate/Neutron/issues/new/choose";

  let version = $state("");
  onMount(async () => {
    try { version = await getVersion(); } catch { version = ""; }
  });
</script>

<div class="clamp">
  <div class="status-page sp-head">
    <div class="big-glyph enter">♥</div>
    <div class="title-1 enter-1">{$tr("Support Neutron")}</div>
    <div class="body enter-1">{$tr("Neutron was made for free, and every donation helps keep the project alive and in development.")}</div>
  </div>

  <div class="boxed-list enter-2">
    {#each WAYS as w}
      <div class="row">
        <div class="row-main">
          <div class="row-title">{w.name}</div>
          <div class="row-sub">{$tr(w.body)}</div>
        </div>
        <button class="btn suggested pill sp-btn" onclick={() => open(w.url)}>{$tr(w.label)}</button>
      </div>
    {/each}
  </div>

  <section class="group enter-3">
    <div class="group-head"><div>
      <div class="group-title">{$tr("Studios and companies")}</div>
      <div class="group-desc">
        {$tr("For businesses that want to sponsor the project, or get in touch about funding a specific part of its development. Put")} <b>NEUTRON</b> {$tr("or")} <b>COLLIDER</b>{$tr(" in the subject line so it reaches the right place. Bug reports go to GitHub Issues, not this address.")}
      </div>
    </div></div>
    <div class="boxed-list">
      <button class="row activatable" onclick={() => open(STUDIOS)}>
        <div class="row-main"><div class="row-title">contact@neutronproject.org</div></div>
        <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
    </div>
  </section>

  <div class="sp-foot dim">
    <span>Collider{version ? ` ${version}` : ""}</span>
    <span>·</span>
    <button class="link" onclick={() => open(SITE)}>neutronproject.org</button>
    <span>·</span>
    <button class="link" onclick={() => open(BUG_FORM)}>{$tr("Report a problem")}</button>
  </div>
</div>

<style>
  .sp-head { padding: 12px 0 0; }
  .sp-head .big-glyph { font-size: 44px; }
  .sp-btn { padding: 6px 18px; min-height: 34px; font-size: 13.5px; }
  .sp-foot { display: flex; align-items: center; justify-content: center; gap: 8px; flex-wrap: wrap; font-size: 13px; }
</style>
