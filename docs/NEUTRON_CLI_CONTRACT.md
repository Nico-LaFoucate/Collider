# Neutron CLI Contract (v0)

*The engine's front door. Collider depends on this. This is the contract — implement
in the Neutron repo (LGPL-2.1-or-later). The contract is the stable surface; internals can
evolve. (Historical: the first version's commands wrapped the existing launcher logic.)*

> **SHIPPED (v0).** The CLI now exists and is tested. Real-world deltas from this idealized
> contract:
> - `--json` is a **top-level flag, before the subcommand**: `neutron --json prefix info <path>`.
> - Non-zero exits also emit a **JSON error object** on stdout (`error_code` + `reason`) —
>   parse it; surface `reason` to the user.
> - Exit `4` means **dependency missing OR feature unavailable in v0**. `launch --software`
>   returns exit 4 — software mode is an honest v0 gap; Collider must not offer it.
> - `prefix info` and `doctor` carry `"_schema": "provisional-v0"`; their `neutron_stack`
>   and `checks` are **not frozen** until the minimal-stack cleanup.
> - `apply-display-fix` and `launch` (GPU) are **finalized** — safe to integrate against now.
>   (This line used to list `hwmux start/stop` too; see the corrections below.)

> ## ⛔ CORRECTIONS — 2026-08-07 (this document has drifted; trust the CLI, not this file)
> - **`hwmux start/stop` NO LONGER EXISTS.** It was removed from the engine in neutron commit
>   `272ece2` ("retire collider-hwmux") — the daemon was a workaround for broken muxing, and the
>   real fix (the ucrtbase `_wstat64` shim) made it unnecessary. Calling it returns an argparse
>   error, not a JSON object. Collider called it until 2026-08-06 and reported every export-app
>   launch as Failed as a result. Do not reintroduce it. The line above once marked it
>   "finalized — safe to integrate against"; that was **wrong**.
> - **`teardown --app <id> --if-exited`** — what Collider runs after an app has closed by itself: ends
>   only what the app left running, and nothing (exit 3) when it is open again or being opened.
> - **`teardown` while the prefix is being set up or updated** — closes nothing: `ok:false`, `setup_running:true`,
>   `reason`, exit 3, also with `--app` and `--if-exited`. `--force` (Force quit) ends it anyway.
> - **`note` events in a provision's progress** — `{"event":"note","stage":"init","msg":...}` once, when the first
>   Wine start takes longer than 2 minutes (the limit is 10). Show `msg`; there is no `pct`.
> - **`apps`: a program's `own_exe`** — `false` when `pid` only runs from the program's folder: the
>   program its launcher entry started, or a helper it left behind. `null` when nothing runs.
> - **New: `teardown --app <id> --prefix <p>`** — closes ONE app, leaving the prefix's other apps
>   running, and sweeps Adobe's shared daemons when the last app exits. Use this on app exit; a
>   bare `kill(pid)` leaks Adobe helpers that wedge the next launch.
> - Current subcommand set: `display`, `prefix {info,apply-display-fix,provision}`, `launch`,
>   `apps`, `teardown`, `gates`, `theme {apply,show,icons}`, `fonts {check,repair}`, `doctor`,
>   `setup`, `update`, `uninstall`, `runtime {install,which}`.
> - **New: `--progress`** (top-level, with `--json`) — streams newline-delimited
>   `{event:progress|note|error|result}` before the terminal object, the same NDJSON contract Mud
>   Hut uses. Implemented for `prefix provision`, `setup` and `update`. ⚠️ **Opt-in on
>   purpose:** Mud Hut runs `neutron prefix provision` with INHERITED stdout, so streaming by
>   default would inject these lines into Mud Hut's own stream and Collider would read neutron's
>   result as Mud Hut's. Without `--progress` the output is byte-compatible with before: exactly
>   one object, no `event` key.
>
> ⚠️ **This file is hand-maintained and nothing enforces it against the CLI.** That is exactly how
> the hwmux drift survived. Verify against `neutron --help` before building on any claim here.

---

## Design rules

1. **Structured output:** every command supports a top-level `--json`. JSON to stdout
   (one object per call, success OR failure), human `[neutron] …` logs to stderr.
   Collider parses stdout only.
2. **Exit codes are meaningful:** `0` success, `1` generic failure, `2` prefix not
   found / invalid, `3` an Adobe app is running in the prefix, `4` dependency missing
   **or feature unavailable in v0**.
3. **Idempotent where possible:** `apply-display-fix` on an already-fixed prefix is a
   no-op success, not an error.
4. **No interactivity:** never prompt. Collider drives this non-interactively.

---

## Commands

### `neutron prefix info <path> [--json]`
Inspect a prefix. Resolves and reports paths Collider needs.
```json
{
  "valid": true,
  "wineprefix": "/path/to/prefix",
  "drive_c": "/path/to/prefix/drive_c",
  "user": "<user>",
  "documents_symlink": "/path/to/prefix/drive_c/users/<user>/Documents",
  "documents_real": "~/Documents",
  "display_fix_applied": true,
  "neutron_stack": { "wine": "...", "dxvk": "...", "vkd3d": "..." }
}
```
`documents_real` is the symlink-resolved target, or `null` when the in-prefix Documents link is missing
or unreachable; Collider never requires it. (Historical: it was the watch path of the
retired hwmux daemon.) `neutron_stack.wine` is whatever `wine --version` prints.

### `neutron prefix apply-display-fix <path> [--json]`
Write `DS.DisableDirectXDisplay=true` into `Debug Database.txt` (CRLF, tab-separated,
key/current/default). Idempotent. Exit `3` if Premiere is running.
```json
{ "changed": true, "already_applied": false, "premiere_running": false }
```

### `neutron launch <app> --prefix <path> [--json] [--gpu|--software]`
Launch an app through the Neutron stack with correct env + DLL overrides. `<app>` is any
profile `neutron launch --help` lists (premiere, photoshop, lightroom, lightroomcc, animate,
mediaencoder, aftereffects, illustrator, audition, indesign). Returns the spawned PID so Collider can supervise
it. (Historical: the first version launched Premiere only.)
```json
{ "ok": true, "launched": true, "app": "premiere", "pid": 48213, "gpu_mode": "gpu",
  "display": "wayland", "neutron_wine": true, "log": "..." }
```

### `neutron fonts check --prefix <path> [--json]` (added 2026-09-13)
Font verdict for a prefix. Read-only — never starts wine — so Collider runs it for every
registered prefix when the Prefixes tab opens. Exit 0 for `good`/`warn`, exit 1 for `bad`
(a verdict, not a failure: use `run_json_status`, like doctor).
```json
{ "ok": true, "prefix": "...", "status": "good|warn|bad",
  "summary": "one plain-English sentence Collider shows",
  "checks": [ { "name": "roman-default|cooltype-cache|ms-core-fonts|replacements|registered",
                "status": "good|warn|bad", "detail": "..." } ],
  "repair": [ "what `fonts repair` would do, in order" ],
  "apps_running": [], "note": "only when a wine session is live in the prefix" }
```

### `neutron fonts repair --prefix <path> [--json]` (added 2026-09-13)
Restores genuine Microsoft core fonts (from this machine, else Microsoft's font installers),
restores the `HKCU\\Software\\Wine\\Fonts\\Replacements` map (Segoe UI and 15 others -> Adobe
Clean, from the runtime's `fonts.json`), registers everything staged in `windows/Fonts`,
invalidates CoolType's cache, waits for the registry to reach disk, re-verifies. Exit 3 + `reason` while an Adobe app is running in the
prefix; exit 1 + `reason` when the resolved runtime would re-stamp the prefix, or when the
prefix is still `bad` afterwards.
```json
{ "ok": true, "prefix": "...", "before": { "status": "bad", "summary": "..." },
  "steps": [ { "step": "roman_default|ms_core_fonts|font_replacements|font_register|cooltype_cache_invalidate", "ok": true } ],
  "after": { "status": "good", "summary": "...", "checks": [ ... ] } }
```

### `neutron display [--json]` (added 2026-10-05)
The desktop's display scale, the only scale detector (KDE, GNOME, Sway, Hyprland, generic
Wayland). Collider shows it in Preferences and passes `--scale` to `launch` only for a manual
override. `collider_scale` (added 1.0.0-beta.7) is that manual override as the CLI reads it from
`~/.config/collider/config.json` (`scale_mode: "manual"`, `scale_value`), or `null` for Auto.
`scale`/`dpi`/`source` stay the desktop's own.
```json
{ "ok": true, "scale": 1.75, "output": "DP-1", "source": "kde", "dpi": 168,
  "windows_step": true, "warning": null, "collider_scale": null }
```
`neutron launch` picks its scale in this order: `--scale`, then `collider_scale`, then the
desktop's scale (1.0.0-beta.7; before that a launch without `--scale`, such as from the app menu
or a desktop icon, ignored Collider's setting — GitHub Neutron#16). Its log line says which:
`display: wayland | scale=1.0 (collider setting) LogPixels=96`.

### `neutron setup` / `neutron update` `[--json --progress]` (added 2026-10-05)
Install / update everything: the CLI, neutron-wine, Microsoft's components, Mud Hut (and Adobe's
ACCCx), Collider, ntsync (may show the desktop's password dialog once). `update` also moves every
prefix onto the new runtime. Streams `progress` events, then a result:
`{ "ok": bool, "steps": [ { "step", "ok", "version"?, "detail"? } ] }`. Collider's Set up /
Update buttons; when the CLI is missing, Collider downloads it from the neutron repo's latest
release (checked against `SHA256SUMS`) and runs its `setup`.

### `neutron uninstall --yes [--delete-prefixes] [--json]` (added 2026-10-05)
Removes what setup installed, Collider's settings, the KWin script, and the KWin window rule an
earlier version could install. Prefixes only with `--delete-prefixes`, which erases them; the default
keeps them. Without `--yes` the answer is the plan (`prefixes` names every prefix Neutron knows) and
nothing is removed. Collider never passes `--delete-prefixes`: it lists those prefixes, asks
separately, and moves them to the trash with `neutron prefix remove` first.

### `neutron theme apply --prefix <path> [--colors <file>|-] [--json]`
Writes the theme into the prefix (`HKCU\Control Panel\Colors`). With `--colors`, the palette
(a JSON object of `{key: "R G B"}`, from a file or `-` for stdin) replaces the default. Collider
runs it before every launch; `prefix provision` applies the default.

### `neutron theme icons --prefix <path> (--from <dir> [--name <id>] | --off) [--json]` (added 2026-10-05)
Installs a window-button icon set (close/min/max/restore `.ico` in `<dir>`) into the prefix and
writes `HKCU\Software\Neutron\Caption`. Collider owns the sets and passes a folder.

### `neutron doctor [--prefix <path>] [--json]`
Health check of what affects launching and running the apps: the runtime and its integrity,
ntsync, and, with `--prefix`, the prefix, its runtime stamp and graphics driver, the Adobe apps
in it, Microsoft components, WebView2, fonts, CEP extension signatures and the Premiere display fix. Powers
Collider's "is the prefix healthy" status surface.
```json
{
  "ok": true,
  "healthy": true,
  "checks": [
    { "name": "wine", "ok": true, "detail": "... (Neutron runtime)" },
    { "name": "ntsync", "ok": true, "detail": "..." },
    { "name": "prefix", "ok": true, "detail": "/path/to/prefix" },
    { "name": "display_fix", "ok": true, "detail": "pending — applied automatically on Premiere's first launch", "pending": true },
    { "name": "webview2", "ok": true, "detail": "154.0.4258.62 ...", "warning": true }
  ],
  "_schema": "provisional-v0"
}
```
`"pending": true` marks a step that hasn't happened yet (`ok` stays true).
`"warning": true` marks a check that passes but needs the user's attention (ntsync not active, an
untested WebView2 version). Collider shows it with a yellow dot and `detail` as the tooltip.
`"third_party": true` (only on `cep-third-party`) marks damage to a third-party CEP extension's own
install: signed files missing or changed, so CEP refuses it and its panel never opens. It comes
with `"warning": true` and does not affect `healthy`; `extensions` lists each one as
`{"id", "name", "missing", "changed", "edited_by_neutron"}`. Damage to Adobe's own extensions, or to
a manifest an older Neutron edited, is reported on `cep-signatures` instead (red unless
PlayerDebugMode is on). `cep-cef-flags` was removed in CLI 1.0.0-beta.6.

GPU checks (CLI after 1.0.0-beta.12; all `ok: true`, at most `"warning": true`, so they never change `healthy`):
`gpu` on every machine (each GPU's vendor, name, kernel driver, AMD gfx target and Vulkan driver; the check object
also carries a `gpus` list: `pci`, `vendor_id`, `device_id`, `vendor`, `name`, `driver`, `gfx`, `gfx_version`, `vulkan`). On machines with an AMD GPU and no NVIDIA GPU: `amd-rocm-opencl` (AMD's ROCm OpenCL, which
Premiere, After Effects and Media Encoder need for GPU acceleration; Mesa's Rusticl is rejected by those apps),
`opencl-loader` (`libOpenCL.so.1`), and with `--prefix` `amd-gfx-override` (whether an RDNA2 card ROCm doesn't list
has `HSA_OVERRIDE_GFX_VERSION=10.3.0` in the environment or `<prefix>/neutron-env.conf`). Each warning's `detail`
says what to install or add.

---

## Historical: the hwmux daemon — ownership (RESOLVED → Option A)

> **Historical.** The hwmux daemon and `neutron hwmux` were retired (see the corrections at the
> top); native muxing replaced them. This section is kept for context only.

**Decision:** Neutron owns the daemon (script, muxing logic, AND the config/target
knowledge). Collider supervises the process lifecycle only.

Flow at the time (the daemon did not self-detect its target):
  1. Collider calls `neutron prefix info --json`, reads `documents_real`
     (the symlink-resolved watch path — Neutron computed it, Collider didn't).
  2. Collider carries that value into `neutron hwmux start --watch <documents_real>`.
  3. Collider supervises the process (restart on crash, stop on app exit) but owns
     none of the muxing/symlink/same-filesystem logic — that's all engine-side.

Collider never *computes* the target — it only *carries* the value Neutron gave it
from one call to the next. No symlink logic leaks into the cockpit.

Future upgrade path: when the daemon learns to auto-detect its target, `neutron hwmux
start` drops the `--watch` flag and resolves internally. Collider's supervision code
barely changes — it just stops passing the flag.

This is the original Option A below, now confirmed.

---

### Original options (kept for context)

The hwmux daemon (`collider-hwmux.sh`) is engine knowledge (it encodes the symlink and
same-filesystem lessons) but Collider supervises its lifecycle. Two options:

- **A:** Neutron owns the daemon script; Collider starts/stops it via
  `neutron hwmux start --watch <real-dir>` / `neutron hwmux stop`. Keeps all
  engine knowledge in Neutron. **(Recommended — consistent with the split.)**
- **B:** Collider bundles and runs the daemon directly. Faster for MVP but splits
  systems knowledge across both repos.

Recommendation: **A.** Neutron owns the script and exposes start/stop; Collider's Rust
core supervises the process (restart on crash, stop on app exit) but doesn't own the
muxing logic. Resolves the §1.2 lessons in one place.
