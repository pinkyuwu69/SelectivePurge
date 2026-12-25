SELECTIVEPURGE - EASY WINDOWS INSTALLER

1. Extract the entire ZIP. Do not run it from inside the ZIP viewer.
2. Quit Discord, including its tray icon beside the Windows clock.
3. Double-click Install.cmd.
4. Press Enter when it says the build is ready, then choose your Discord
   installation in the official Vencord installer's terminal prompts.
5. Open Discord > Settings > Vencord > Plugins. Enable SelectivePurge.

No Node.js, Git, pnpm, or build commands are needed. Internet access is needed
to download Vencord's official installer. This package targets 64-bit Windows
and the Discord desktop app, not the Discord website or Vesktop.

The files are installed permanently in:
    %LOCALAPPDATA%\SelectivePurge

You may delete the extracted ZIP folder afterward, but KEEP that permanent
folder. Discord loads the custom Vencord build from it.

UPDATING
Open "Update SelectivePurge" from the Windows Start menu. It checks the latest
stable release at https://github.com/pinkyuwu69/SelectivePurge/releases,
asks before downloading, and waits for Discord to close before replacing
files. Reopen Discord afterward. No manual installer download is needed.

If the Start menu shortcut is missing, run:
    %LOCALAPPDATA%\SelectivePurge\Update.cmd

Friends using an earlier package without that shortcut must install this
updater-enabled package once. Updates cannot work until the repository's
first release has been published. Friends do not need GitHub accounts.

The previous build and updater are backed up before replacement. An interrupted
swap is rolled back when possible. This custom build's upstream Vencord updater
is disabled so it cannot replace the plugin with the ordinary upstream build.
Update SelectivePurge uses only this package's configured GitHub repository.

IF SOMETHING FAILS
The installer window stays open so you can read or copy the error. Logs are
saved under %LOCALAPPDATA%\SelectivePurge\logs. The script does not forcibly
close Discord, change your system's permanent execution policy, or require
you to enter your Discord login or token. Local machine policies may prevent
scripts from running; those policies must be respected.

UNINSTALLING / RETURNING TO STANDARD VENCORD
Use Vencord's official installer to uninstall or repair Vencord on your
Discord installation. Do this before removing the permanent folder, since
Discord may still reference its patcher. See https://vencord.dev/download

WHAT THIS PACKAGE CONTAINS
The installer bundles a custom Vencord build with SelectivePurge. It verifies
bundled files against a manifest before copying them. These hashes detect
corruption; they are not a digital signature or independent proof of origin.
It downloads the official Windows installer only from the Vencord/Installer
GitHub repository and checks its published SHA-256 digest when available.
The Update shortcut requires GitHub's published SHA-256 asset digest before
accepting an update, validates ZIP paths and payload hashes, and refuses
older/same versions. The configured repository owner controls the update code.
The updater does not patch Discord again or replace the user's channel config.

Corresponding source, build instructions, and licenses are included under
source\Vencord-with-SelectivePurge-source.zip. The plugin's own README covers
search filters, spoilers, deletion scope, and limitations.

Installation does not delete messages. Deletion must be started and confirmed
inside the plugin. Only the logged-in user's messages qualify. Deleting an
image message deletes its entire message, including any other attachments.
Automating a Discord user account can risk account suspension or termination.

TESTING STATUS
The bundled plugin passed compilation, type checking, linting, and 26 mocked
tests. Installer preparation, repeat updates/backups, payload integrity checks,
and failure paths passed 10 checks, including Windows PowerShell 5.1. A real
download of the official Vencord installer was also checked without executing
it. These tests did not patch a live Discord installation.
The updater additionally passed 8 checks covering release metadata, hashes,
archive paths, self-updates, backups, rollback, and a complete simulated update
on Windows PowerShell 5.1. The GitHub update channel needs a published release
before friends can use it; local tests do not mean a release is already live.
Live deletion has not yet been confirmed after the latest request fix.

This is a private, Codex-assisted custom build. It is not an official Vencord
plugin or an installer endorsed by Vencord or Discord. GPL-3.0-or-later.
