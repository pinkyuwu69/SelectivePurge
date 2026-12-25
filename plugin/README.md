# Selective Purge

A private Vencord user plugin for previewing and deleting **your own messages** in selected DMs, group DMs, server text channels, and loaded threads.

## Features

- Select specific conversations, select all, or select/exclude conversations shown by a name or server filter.
- DMs appear first. **DMs only** and **Server channels** switch the list view and show counts. **Select all DMs** selects only available DMs and group DMs, clearing server-channel selections while keeping the message filters.
- **Target all spoilered images:** selects every available conversation, chooses the spoilered-image filter, includes pinned messages, and raises the preview limit to 10,000. Uncheck individual conversations or use **Exclude shown** to remove a whole server before scanning.
- The summary at the top separates **conversations to scan** from **messages selected for deletion**. The **Only spoilered image messages** checkbox keeps that filter visible and locks the message-type dropdown until you explicitly turn it off.
- Filter by text containing a literal phrase, text excluding a phrase, case sensitivity, attachment filename, local date/time range, and pinned-message inclusion.
- Choose all messages, images/GIFs, spoilered image uploads, attachments, web links, or text without images/attachments.
- Review matching text, attachment filenames, conversation names, and dates. Uncheck individual messages before deleting.
- Confirm the selected count by typing `DELETE <count>`. Pause, resume, or stop deletion. Closing the panel stops the job.

The quick-selection buttons choose places to search; they do not select messages for deletion. Build a preview to select only matching messages. Deleting an image message removes the **whole message**, including its text and other attachments. Deletion cannot be undone.

## Install on Windows

This is source code for a custom Vencord build. It is not a plugin you can drag into the standard Vencord installer, and it has not been installed into your Discord.

Use Node.js 24 or newer and Git. The checked Vencord revision uses pnpm 12.29.0. If you already maintain a custom Vencord checkout, start at step 2.

1. Clone Vencord and install dependencies:

   ```powershell
   git clone https://github.com/Vendicated/Vencord.git
   cd Vencord
   git checkout 39263b01c71bc93d0c31dab5df4d28dfc99f29aa
   pnpm dlx pnpm@12.29.0 install --frozen-lockfile
   ```

2. Extract this archive. Copy its `selectivePurge` folder into `Vencord\src\userplugins\`. The final entry-point path must be:

   ```text
   Vencord/src/userplugins/selectivePurge/index.tsx
   ```

3. From the Vencord folder, build:

   ```powershell
   pnpm build --dev
   ```

4. To install the custom build into Discord, close Discord and run the following yourself, then choose your Discord installation in the installer:

   ```powershell
   pnpm inject
   ```

5. Restart Discord. Open **Settings → Vencord → Plugins**, find **SelectivePurge**, and enable it. Open its settings and click **Open Selective Purge**, or use the trash icon next to the chat input.

If you use a newer Vencord revision, follow the `packageManager` version in that checkout's `package.json`. Discord's internal APIs can change, so compatibility with other revisions needs checking.

## Use the spoiler preset

1. Click **Target all spoilered images**.
2. Uncheck DMs or channels you want to keep. To exclude a server, choose it in **Server or DMs** and click **Exclude shown**.
3. Optionally narrow the text, filename, or dates. These filters combine with the spoiler filter.
4. Click **Build preview** and wait for scanning to finish. Review any incomplete-scan warnings.
5. Uncheck any individual messages you want to keep.
6. Type the displayed confirmation, then click **Delete selected messages**.

The spoiler filter checks the attachment's `IS_SPOILER` flag and legacy `SPOILER_` filenames. The same attachment must be an image; a spoilered PDF alongside an ordinary image does not qualify. Spoiler-wrapped links, such as `||https://example.com/photo.png||`, are excluded. See [Discord's attachment flags](https://docs.discord.com/developers/resources/message#attachment-flags).

## Scope and behavior

- **Available conversations:** the picker merges Discord's private-channel cache, sorted DM list, and DM sidebar, then adds readable server channels and loaded threads. DMs are listed first and have a separate counted view. It does not discover every closed DM, inaccessible server, or archived/unloaded thread. If the DM count is zero or a conversation is missing, open that DM in Discord and click **Refresh**. Threads are selected separately from parent channels. Voice-channel chats and forum/media parent channels are not listed.
- **Search:** text and filename filters are literal substring searches, not Discord search syntax or regular expressions. The start time is inclusive; the end time is exclusive. Scanning reads history in pages and may take time in large conversations.
- **Preview limits:** the default is 500 matching messages; the maximum is 10,000. Hitting the limit produces a clearly marked partial preview. Narrow the filters or build another preview after deleting a batch. New messages sent after a scan starts are excluded.
- **Ownership:** only ordinary messages and replies authored by the current account qualify. Other people's messages and system messages are excluded, even if you have moderation permissions.
- **Revalidation:** each selected message is fetched again through a history query around its ID, matching the approach used by existing Vencord plugins. Only the exact ID in the expected channel can be deleted. If its previewed contents or attachment metadata changed, it is skipped. Refreshes to temporary attachment download URLs do not count as edits. Already-deleted messages are skipped. Account changes and deletion errors stop the job.
- **Errors and progress:** the current operation appears both above the preview and beside the confirmation controls. Failures show whether rechecking or deleting failed, the HTTP status, and Discord's error code/message when provided. No request headers or tokens are included. After a failure, build a fresh preview before retrying.
- **Pacing:** requests run sequentially with delays. Rate-limit responses honor Discord's retry delay, with at most five retries. There is no rate-limit bypass. Pause and stop take effect between requests; a deletion already in flight may still complete.
- **Local state:** previews and selections stay in memory. Closing the panel discards them. The plugin does not ask you to paste your token or send messages to a third-party service.

Automating a user account can violate Discord's rules and risk suspension or termination. Deleting messages does not erase copies saved by other people or guarantee immediate removal from every cache.

## Validation

Checked against Vencord commit `39263b01c71bc93d0c31dab5df4d28dfc99f29aa` with Node.js 24.18.0. Type checking, the development build, targeted linting, 20 engine tests, and 6 mocked UI tests passed. Dropdown and option colors were also checked in headless Edge with a dark theme fixture. No live Discord session or real message deletion was used for testing.

To run the included tests after installing the plugin into a Vencord source checkout:

```powershell
node --test src/userplugins/selectivePurge/tests/engine.test.mjs src/userplugins/selectivePurge/tests/ui.test.mjs
```

The UI tests use the checkout's existing `esbuild` dependency and mocked Discord stores. They check the spoiler preset, auto-selection, individual exclusions, whole-server exclusions, a preview that excludes ordinary text and non-spoiler images, DM-only selection, and fallback DM discovery when the sorted DM list is empty, without sending network requests.

Created with Codex assistance as a private user plugin. This is not an official or endorsed Vencord plugin. Licensed under GPL-3.0-or-later; see `LICENSE`.
