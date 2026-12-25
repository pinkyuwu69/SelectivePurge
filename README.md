# SelectivePurge

A private custom Vencord build for previewing and deleting your own Discord messages, with multi-select DMs/channels, search filters, and a spoilered-image preset. This is not an official Vencord plugin.

## Install

Download `SelectivePurge-Easy-Installer.zip` from this repository's latest release. Extract it, quit Discord from the tray, and run `Install.cmd`. Choose your Discord installation, reopen Discord, and enable **SelectivePurge** under **Vencord → Plugins**.

Windows desktop only. No Node.js, Git, or build commands are needed on friends' computers. A one-time installation of the updater-enabled package is required if an earlier package lacked the updater.

## Update

Open **Update SelectivePurge** from the Windows Start menu. It checks this public repository's latest stable release, asks before updating, verifies GitHub's published asset digest and the payload file hashes, and waits for Discord to close before replacing files. Reopen Discord afterward. The previous build is backed up locally.

The fallback launcher is `%LOCALAPPDATA%\SelectivePurge\Update.cmd`. Never delete `%LOCALAPPDATA%\SelectivePurge` while Discord still references that installation.

## Publish a new version

1. Commit updated plugin files under `plugin/`, or installer/updater files under `installer/`.
2. Open **Actions → Publish release → Run workflow**.
3. Enter a new version such as `1.0.1` and run it.

The workflow builds the pinned Vencord source, runs type checking, lint, 26 plugin tests, 10 installer checks, and 8 updater checks, creates the installer/source ZIP, and publishes it as the stable latest release. Friends then use their existing Update shortcut. Published version numbers must never be reused. Their computers do not need GitHub accounts or tokens for this public channel.

The initial repository must contain the workflow on its default branch before it can be run. No update is available until the first release has actually been published.

For a local maintainer build, use Node.js 24+, Git, and a clean checkout of Vencord at commit `39263b01c71bc93d0c31dab5df4d28dfc99f29aa`, then run:

```powershell
./tools/Build-Release.ps1 -Version 1.0.1 -VencordDirectory C:\path\to\Vencord
```

## Scope and limitations

Only messages authored by the logged-in account qualify. Deleting an image message removes its whole message and all its attachments. Previews, an explicit count confirmation, and stop controls are provided. Automating a Discord account can risk suspension or termination.

The upstream Vencord updater is disabled in this custom build; updates come from this repository's releases. The repository owner controls the code supplied through that channel. Release hashes detect corruption and bind downloads to GitHub's release metadata; the package does not use an independent signing key.

The latest plugin build passed compilation, type checking, lint, and 26 mocked tests. The latest deletion-request fix has not yet been confirmed against a live Discord session. Installer and updater tests do not delete real messages or patch a live Discord installation.

Created with Codex assistance. GPL-3.0-or-later. Installer ZIPs include the full corresponding Vencord/plugin source and bundled dependency license notices.
