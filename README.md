# Collider

### by Nico LaFoucate

**Collider** is a graphical launcher and environment manager that brings the Adobe Creative Suite to Linux, powered by [Neutron](https://github.com/Nico-LaFoucate/neutron) — a Wine-based compatibility layer built specifically for Adobe applications.

> ⚠️ **Beta** — Collider is in beta, like the rest of Neutron. Contributions are welcome.

-----

## What is Collider?

Collider gives Linux users a friendly, GUI-based way to install, configure, and launch Adobe Creative Suite applications without touching the command line. Think of it as a creative-focused alternative to Lutris, built from the ground up for Adobe’s ecosystem.

Under the hood, Collider manages your Wine prefixes through Neutron. Premiere Pro and After Effects installed in the same prefix can use Adobe Dynamic Link between them; [Neutron's compatibility table](https://github.com/Nico-LaFoucate/neutron#compatibility) has its status for each release.

-----

## Powered by Neutron

Collider is the user-facing frontend. **Neutron** is the compatibility engine underneath it — a patched Wine environment with custom DXVK and DirectComposition implementations that make Adobe apps actually run.

- Neutron repo: [github.com/Nico-LaFoucate/neutron](https://github.com/Nico-LaFoucate/neutron)

-----

## Features

### Installation (through Mud Hut)

- Download from Adobe (Adobe's own servers and installer)
- Install from an offline package or an `.iso` disc image
- Copy from an existing Windows install

### App Library

- One tile per installed app: launch, and force quit if an app hangs
- Prefixes: provision, rename, check and repair fonts, forget, add an existing prefix
- Health checks from `neutron doctor`, shown in the sidebar

### Display & Appearance

- Display scale: Auto (match desktop) or a Windows scale step
- Color themes and caption-button icon sets for the apps' windows

### Setup & Updates

- Set up, Update Neutron and Uninstall buttons, which run `neutron setup`, `neutron update` and `neutron uninstall`
- Adobe app updates (through Mud Hut): checked when Collider starts and once a day while it's open. Each app's card shows its update to Adobe's newest version, and **Update all** updates every app in a prefix. A version with a known problem on Neutron is shown with the reason and can't be installed. A card keeps one line for all this: a pill with a › or the “+2” opens the rest
- **Go back to …** in an app's menu puts the version before the last update back from a copy on your computer. Apps that were updated after it go back too, and can be updated again right after. **Update apps** then leaves that update out until a newer one appears
- Speech to Text languages (through Mud Hut) for Premiere Pro and Media Encoder: English comes with a new Premiere Pro unless you turn it off, and **Speech to Text languages…** in the app's menu adds and removes the others
- A backup before each update, put back automatically if anything fails (it can be turned off in Preferences)
- New yearly versions installed beside the old one, with the option to remove the old one

-----

## Planned

- Per-app GPU and color controls
- Distro packages (AUR)

-----

## Supported Applications

Collider launches the apps Neutron supports: Premiere Pro, After Effects, Photoshop, Lightroom Classic, Lightroom, Illustrator, Media Encoder, Animate, Audition, InDesign, Bridge and InCopy, plus Acrobat (experimental) and other Windows programs installed in the prefix. Status per app and per release is on the [status board](https://neutronproject.org) and in [Neutron's compatibility table](https://github.com/Nico-LaFoucate/neutron#compatibility).

-----

## Requirements

Collider has the same requirements as Neutron:

- 64-bit Linux with glibc 2.39 or newer (Ubuntu 24.04, Fedora 40, current Arch / CachyOS / Manjaro, openSUSE Tumbleweed) and a **Wayland** session
- An NVIDIA, AMD or Intel GPU. On AMD, Photoshop 2026 and Premiere Pro 2026 use the GPU and Illustrator 2026 runs; on Intel, Premiere Pro runs very well and Photoshop works on Iris Xe graphics
- Up-to-date GPU drivers
- **Python 3** and **cabextract**
- **32-bit (multilib) system libraries**: Adobe's installer and licensing helpers are 32-bit.
- A valid Adobe subscription or existing installation

Neutron is developed on CachyOS with KDE Plasma (Wayland). Users also run it on Fedora, Ubuntu, Bazzite, Nobara and Arch, under GNOME and Hyprland, on NVIDIA, AMD and Intel GPUs.

-----

## Installation

`neutron setup` installs Collider and adds **Neutron Collider** to your application menu. See [Getting Started](https://github.com/Nico-LaFoucate/neutron#getting-started) in Neutron's README.

To build from source: `npm ci`, then `npm run tauri dev` for a development build, or `./release.sh` for the release AppImage (written to `dist/`). You need Rust, Node.js and Tauri's Linux system dependencies.

-----

## Legal

Collider does not include or distribute any proprietary software. Apps you install through its Mud Hut tab come from Adobe's own servers or from your own copies. Users are responsible for ensuring they have appropriate licenses for any software they run through Collider and Neutron.

Neutron is an independent project by Nico LaFoucate and Ficus Media Group. Adobe and its product names are trademarks of Adobe Inc. Neutron is not affiliated with or endorsed by Adobe.

-----

## Support Neutron

Neutron was made for free, and every donation helps keep the project alive and in development.

- [Patreon](https://patreon.com/neutronproject): monthly support
- [Ko-fi](https://ko-fi.com/neutroncollider): one-time or monthly

## License

Collider is licensed under the **Apache License, Version 2.0** (`Apache-2.0`). See [`LICENSE`](LICENSE) for the full text.

Neutron (the CLI) and neutron-wine are licensed under the GNU Lesser General Public License, version 2.1 or later (`LGPL-2.1-or-later`), the same as [Wine](https://www.winehq.org/).

-----

## Contributing

Contributions are very welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md). Please open an issue before submitting large pull requests so we can discuss the approach first.

-----

## Reporting bugs

Report problems with the Collider app on this repository's [Issues](https://github.com/Nico-LaFoucate/Collider/issues/new/choose). If an Adobe app misbehaves while running, report it on [Neutron's Issues](https://github.com/Nico-LaFoucate/Neutron/issues/new/choose) instead: that is where launching and running the apps are handled. Questions go to [Discussions](https://github.com/Nico-LaFoucate/Neutron/discussions). Report security problems privately: see [`SECURITY.md`](SECURITY.md).

-----

*Collider by [Nico LaFoucate](https://github.com/Nico-LaFoucate) - For Creators, Not Coders*