/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { ChatBarButton } from "@api/ChatButtons";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin from "@utils/types";
import type { RenderModalProps } from "@vencord/discord-types";
import { AuthenticationStore, ChannelStore, closeModal, FluxDispatcher, GuildStore, Modal, openModal, PermissionsBits, PermissionStore, PrivateChannelSortStore, React, RestAPI, SelectedChannelStore, UserStore } from "@webpack/common";

import { Candidate, check, Client, defaultFilters, describeError, Filters, isSpoilerImage, purge, scan, wait } from "./engine";

type Conversation = { id: string; label: string; group: string; isDM: boolean; };
const messageTypes: Record<Filters["kind"], string> = {
    all: "All messages, including images",
    images: "Images and GIFs",
    spoilerImages: "Spoilered image uploads only",
    attachments: "Any uploaded attachment",
    links: "Contains a web link",
    text: "Text without attachments or images"
};
let active: AbortController | undefined;

function conversations(): Conversation[] {
    const channels = [
        ...Object.values(ChannelStore.getMutablePrivateChannels?.() ?? {}),
        ...ChannelStore.getSortedPrivateChannels(),
        ...(PrivateChannelSortStore?.getPrivateChannelIds?.() ?? []).flatMap(id => {
            const channel = ChannelStore.getChannel(id);
            return channel ? [channel] : [];
        })
    ];
    for (const guildId of Object.keys(GuildStore.getGuilds())) {
        channels.push(...Object.values(ChannelStore.getMutableGuildChannelsForGuild(guildId)),
            ...ChannelStore.getAllThreadsForGuild(guildId));
    }
    const seen = new Set<string>();
    return channels.filter(c => {
        if (seen.has(c.id) || ![0, 1, 3, 5, 10, 11, 12].includes(c.type)) return false;
        seen.add(c.id);
        return !c.guild_id || PermissionStore.can(PermissionsBits.VIEW_CHANNEL, c)
            && PermissionStore.can(PermissionsBits.READ_MESSAGE_HISTORY, c);
    }).map(c => ({
        id: c.id,
        label: c.guild_id ? `#${c.name}` : c.name || (c.recipients ?? []).map(id => {
            const user = UserStore.getUser(id);
            return user?.globalName || user?.username || id;
        }).join(", ") || c.rawRecipients?.map(user => user.username || user.id).join(", ") || c.id,
        group: c.guild_id ? GuildStore.getGuild(c.guild_id)?.name || c.guild_id : "Direct messages",
        isDM: c.type === 1 || c.type === 3
    })).sort((a, b) => Number(b.isDM) - Number(a.isDM) || a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
}

function makeClient(expectedId: string): Client {
    return {
        userId: () => AuthenticationStore.getId(),
        request(method, url, query) {
            if (AuthenticationStore.getId() !== expectedId) throw new Error("Account changed. Start a new preview.");
            return RestAPI[method]({ url, query, retries: 0 });
        },
        deleted(channelId, id) {
            FluxDispatcher.dispatch({ type: "MESSAGE_DELETE", channelId, id });
        }
    };
}

function TrashIcon() {
    return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 10v7m4-7v7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>;
}

const PurgePanel = ErrorBoundary.wrap(function PurgePanel(props: RenderModalProps) {
    const [choices, setChoices] = React.useState(conversations);
    const [selected, setSelected] = React.useState<Set<string>>(() => {
        const current = SelectedChannelStore.getChannelId();
        return new Set(choices.some(c => c.id === current) ? [current] : []);
    });
    const [query, setQuery] = React.useState("");
    const [group, setGroup] = React.useState("all");
    const [view, setView] = React.useState<"all" | "dms" | "servers">("all");
    const [filters, setFilters] = React.useState<Filters>({ ...defaultFilters });
    const [limit, setLimit] = React.useState(500);
    const [preview, setPreview] = React.useState<Candidate[]>([]);
    const [picked, setPicked] = React.useState<Set<string>>(new Set());
    const [previewUser, setPreviewUser] = React.useState("");
    const [previewScope, setPreviewScope] = React.useState<string[]>([]);
    const [reviewed, setReviewed] = React.useState(false);
    const [confirmation, setConfirmation] = React.useState("");
    const [busy, setBusy] = React.useState<"scan" | "delete" | null>(null);
    const [status, setStatus] = React.useState("Choose conversations and filters, then build a preview.");
    const [warnings, setWarnings] = React.useState<string[]>([]);
    const [page, setPage] = React.useState(0);
    const [paused, setPaused] = React.useState(false);
    const pauseRef = React.useRef(false);
    const ownController = React.useRef<AbortController | undefined>(undefined);

    React.useEffect(() => () => ownController.current?.abort(), []);

    function invalidate() {
        setPreview([]);
        setPicked(new Set());
        setReviewed(false);
        setConfirmation("");
        setWarnings([]);
        setPage(0);
    }

    function updateFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
        setFilters(old => ({ ...old, [key]: value }));
        invalidate();
    }

    function toggleConversation(id: string) {
        setSelected(old => {
            const next = new Set(old);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
        invalidate();
    }

    function begin(kind: "scan" | "delete") {
        if (active && !active.signal.aborted) throw new Error("A job is already running. Stop it first.");
        const controller = new AbortController();
        active = controller;
        ownController.current = controller;
        pauseRef.current = false;
        setPaused(false);
        setBusy(kind);
        return controller;
    }

    function finish(controller: AbortController) {
        if (active === controller) active = undefined;
        if (ownController.current === controller) ownController.current = undefined;
        setBusy(null);
        setPaused(false);
        pauseRef.current = false;
    }

    async function buildPreview() {
        let controller: AbortController | undefined;
        try {
            controller = begin("scan");
            invalidate();
            const userId = AuthenticationStore.getId();
            const scope = [...selected];
            const result = await scan(makeClient(userId), scope, { ...filters }, limit, controller.signal, setStatus);
            setPreview(result.found);
            setPicked(new Set(result.found.map(m => m.id)));
            setPreviewUser(result.userId);
            setPreviewScope(scope);
            setReviewed(true);
            setWarnings(result.errors);
            setStatus(`${result.found.length} matches from ${result.scanned} messages read.${result.capped ? " Preview limit reached; this is a partial preview. Narrow filters or run another preview after deletion." : " Scan complete."}`);
        } catch (error) {
            setStatus(controller?.signal.aborted ? "Preview stopped. Build a new preview to continue." : `Preview failed: ${describeError(error)}`);
        } finally {
            if (controller) finish(controller);
        }
    }

    async function deleteReviewed() {
        if (confirmation !== `DELETE ${picked.size}` || !picked.size || !reviewed) return;
        let controller: AbortController | undefined;
        let doneCount = 0;
        let skippedCount = 0;
        try {
            controller = begin("delete");
            const { signal } = controller;
            const candidates = preview.filter(m => picked.has(m.id));
            setConfirmation("");
            const result = await purge(makeClient(previewUser), candidates, previewScope, previewUser, { ...filters }, signal,
                async () => {
                    while (pauseRef.current) await wait(200, signal);
                    check(signal);
                },
                (done, skipped, total, text) => {
                    doneCount = done;
                    skippedCount = skipped;
                    setStatus(`${done}/${total} deleted · ${skipped} skipped. ${text}`);
                },
                id => {
                    setPreview(old => old.filter(m => m.id !== id));
                    setPicked(old => { const next = new Set(old); next.delete(id); return next; });
                });
            setStatus(`Finished: ${result.done} deleted, ${result.skipped} skipped. Build a new preview before another deletion.`);
        } catch (error) {
            setStatus(`${controller?.signal.aborted ? "Stopped" : describeError(error)}. ${doneCount} deleted, ${skippedCount} skipped. Build a new preview before another deletion.`);
        } finally {
            setReviewed(false);
            if (controller) finish(controller);
        }
    }

    const visible = choices.filter(c => (view === "all" || (view === "dms" ? c.isDM : !c.isDM))
        && (group === "all" || c.group === group)
        && `${c.group} ${c.label} ${c.id}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    const groups = [...new Set(choices.filter(c => !c.isDM).map(c => c.group))];
    const dmCount = choices.filter(c => c.isDM).length;
    const selectedDMs = choices.filter(c => c.isDM && selected.has(c.id)).length;
    const pages = Math.max(1, Math.ceil(preview.length / 50));
    const currentPage = Math.min(page, pages - 1);
    const previewPage = preview.slice(currentPage * 50, (currentPage + 1) * 50);
    const labels = new Map(choices.map(c => [c.id, `${c.group} / ${c.label}`]));
    const locked = busy !== null;

    return <Modal {...props} title="Selective Purge" size="xl" onClose={() => { ownController.current?.abort(); props.onClose(); }}
        subtitle="Delete your own messages from selected conversations. Review matches before deleting.">
        <div className="sp-root">
            <div className="sp-actions">
                <button className="sp-primary" disabled={locked} onClick={() => {
                    const all = conversations();
                    setChoices(all);
                    setSelected(new Set(all.map(c => c.id)));
                    setQuery("");
                    setGroup("all");
                    setView("all");
                    setFilters({ ...defaultFilters, kind: "spoilerImages", includePinned: true });
                    setLimit(10000);
                    invalidate();
                    setStatus("Spoiler-only search is ready. Checked conversations are places to scan; no messages have been selected yet. Exclude any conversations, then build a preview of matching spoilered image messages.");
                }}>Target all spoilered images</button>
                <button disabled={locked} onClick={() => {
                    const all = conversations();
                    setChoices(all);
                    setSelected(new Set(all.map(c => c.id)));
                    setQuery("");
                    setGroup("all");
                    setView("all");
                    invalidate();
                }}>Select all conversations</button>
            </div>
            <div className="sp-scope" role="status" aria-live="polite">
                <strong>Messages to match: {messageTypes[filters.kind]}</strong>
                <span>{selected.size} conversations to scan ({selectedDMs} DMs, {selected.size - selectedDMs} server channels) · {reviewed ? `${picked.size} matching messages selected in preview` : "No messages selected for deletion"}</span>
                <label className="sp-check"><input type="checkbox" disabled={locked} checked={filters.kind === "spoilerImages"}
                    onChange={e => updateFilter("kind", e.target.checked ? "spoilerImages" : "all")} />Only spoilered image messages</label>
                {filters.kind === "spoilerImages" && <small>Ordinary text messages and images without spoiler tags are excluded. A matching message is deleted in full, including any other attachments in that same message.</small>}
            </div>
            <p className="sp-note">Conversation checkboxes choose where to search. Build preview selects only messages matching the filter above. Uncheck any DM or channel to exclude it.</p>
            <div className="sp-columns">
                <section aria-label="Conversations">
                    <h3>1. Choose where to search</h3>
                    <div className="sp-actions" role="group" aria-label="Conversation type">
                        <button aria-pressed={view === "all"} onClick={() => { setView("all"); setGroup("all"); setQuery(""); }}>All ({choices.length})</button>
                        <button aria-pressed={view === "dms"} onClick={() => { setView("dms"); setGroup("all"); setQuery(""); }}>DMs only ({dmCount})</button>
                        <button aria-pressed={view === "servers"} onClick={() => { setView("servers"); setGroup("all"); setQuery(""); }}>Server channels ({choices.length - dmCount})</button>
                    </div>
                    <button disabled={locked || dmCount === 0} onClick={() => {
                        setSelected(new Set(choices.filter(c => c.isDM).map(c => c.id)));
                        setView("dms");
                        setGroup("all");
                        setQuery("");
                        invalidate();
                    }}>Select all DMs</button>
                    <label>Find a DM or channel<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Name, server, or channel ID" /></label>
                    <label>Server or DMs<select value={view === "dms" ? "__dms" : group} onChange={e => {
                        const next = e.target.value;
                        setView(next === "__dms" ? "dms" : "all");
                        setGroup(next === "__dms" ? "all" : next);
                    }}>
                        <option value="all">All conversations</option>
                        <option value="__dms">Direct messages ({dmCount})</option>
                        {groups.map(g => <option key={g} value={g}>{g}</option>)}
                    </select></label>
                    <div className="sp-actions">
                        <button disabled={locked} onClick={() => { setSelected(old => new Set([...old, ...visible.map(c => c.id)])); invalidate(); }}>Select shown ({visible.length})</button>
                        <button disabled={locked} onClick={() => { setSelected(old => new Set([...old].filter(id => !visible.some(c => c.id === id)))); invalidate(); }}>Exclude shown</button>
                        <button disabled={locked} onClick={() => { setSelected(new Set()); invalidate(); }}>Clear</button>
                        <button disabled={locked} onClick={() => { setChoices(conversations()); invalidate(); }}>Refresh</button>
                    </div>
                    <p>{dmCount} DMs available · {selected.size} conversations to scan</p>
                    <div className="sp-conversations" key={`${view}:${group}:${query}`}>
                        {visible.map(c => <label className="sp-check sp-conversation" key={c.id}>
                            <input type="checkbox" disabled={locked} checked={selected.has(c.id)} onChange={() => toggleConversation(c.id)} />
                            <span><strong>{c.isDM ? "DM · " : ""}{c.label}</strong><small>{c.group}</small></span>
                        </label>)}
                        {!visible.length && <p>{view === "dms" ? "No DMs are loaded in this view. Open your DMs in Discord, then click Refresh." : "No matching conversations. Open a missing DM or thread in Discord, then refresh."}</p>}
                    </div>
                    <small>Only accessible, loaded DMs, text channels, and threads appear. Select threads separately from their parent channel.</small>
                </section>
                <section aria-label="Search filters">
                    <h3>2. Search filters</h3>
                    <fieldset disabled={locked}>
                        <label>Text contains<input value={filters.contains} onChange={e => updateFilter("contains", e.target.value)} placeholder="Literal word or phrase" /></label>
                        <label>Text does not contain<input value={filters.excludes} onChange={e => updateFilter("excludes", e.target.value)} /></label>
                        <label className="sp-check"><input type="checkbox" checked={filters.caseSensitive} onChange={e => updateFilter("caseSensitive", e.target.checked)} />Match case</label>
                        <label>Message type<select disabled={filters.kind === "spoilerImages"} value={filters.kind} onChange={e => updateFilter("kind", e.target.value as Filters["kind"])}>
                            {Object.entries(messageTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select></label>
                        {filters.kind === "spoilerImages" && <small>To change the message type, uncheck “Only spoilered image messages” above.</small>}
                        <label>Attachment filename contains<input value={filters.filename} onChange={e => updateFilter("filename", e.target.value)} placeholder="e.g. screenshot or .png" /></label>
                        <label>On or after (local time)<input type="datetime-local" value={filters.after} onChange={e => updateFilter("after", e.target.value)} /></label>
                        <label>Before (local time)<input type="datetime-local" value={filters.before} onChange={e => updateFilter("before", e.target.value)} /></label>
                        <label className="sp-check"><input type="checkbox" checked={filters.includePinned} onChange={e => updateFilter("includePinned", e.target.checked)} />Include pinned messages</label>
                        <label>Maximum preview matches<input type="number" min="1" max="10000" step="1" value={Number.isNaN(limit) ? "" : limit} onChange={e => { setLimit(e.target.valueAsNumber); invalidate(); }} /></label>
                    </fieldset>
                    <p className="sp-note">Filters combine. Image matches include uploaded images and image/GIF embeds. Deletion removes the entire message, including its text and other attachments.</p>
                    {filters.kind === "spoilerImages" && <p className="sp-note">Matches images marked as spoiler attachments. Spoiler-wrapped image links are excluded.</p>}
                    <button className="sp-primary" disabled={locked || !selected.size} onClick={() => void buildPreview()}>Build preview</button>
                </section>
            </div>
            <div className="sp-status" role="status" aria-live="polite">{status}</div>
            {warnings.length > 0 && <details className="sp-note"><summary>{warnings.length} conversations could not be fully scanned. Preview is incomplete.</summary>{warnings.map((w, i) => <p key={i}>{w}</p>)}</details>}
            {locked && <div className="sp-actions">
                {busy === "delete" && <button onClick={() => { pauseRef.current = !pauseRef.current; setPaused(pauseRef.current); }}>{paused ? "Resume" : "Pause"}</button>}
                <button onClick={() => { ownController.current?.abort(); setStatus("Stopping after the current request…"); }}>Stop</button>
                <small>{paused ? "Paused between requests. " : ""}Closing this panel also stops the job. An in-flight deletion may still complete.</small>
            </div>}
            {preview.length > 0 && <section aria-label="Message preview">
                <h3>3. Review matching messages ({preview.length})</h3>
                <p>Matching: <strong>{messageTypes[filters.kind]}</strong></p>
                <div className="sp-actions">
                    <button disabled={locked || !reviewed} onClick={() => { setPicked(new Set(preview.map(m => m.id))); setConfirmation(""); }}>Select all matches</button>
                    <button disabled={locked || !reviewed} onClick={() => { setPicked(new Set()); setConfirmation(""); }}>Deselect all</button>
                    <span>{picked.size} marked for deletion</span>
                </div>
                <div className="sp-preview">
                    {previewPage.map(m => <label className="sp-check sp-message" key={m.id}>
                        <input type="checkbox" disabled={locked || !reviewed} checked={picked.has(m.id)} onChange={() => {
                            setPicked(old => { const next = new Set(old); if (next.has(m.id)) next.delete(m.id); else next.add(m.id); return next; });
                            setConfirmation("");
                        }} />
                        <span><small>{labels.get(m.channel_id) || m.channel_id} · {new Date(m.timestamp).toLocaleString()}{m.pinned ? " · PINNED" : ""}</small>
                            <span className="sp-content">{m.content || "[No text]"}</span>
                            {!!m.attachments?.length && <small>Files: {m.attachments.map(a => `${isSpoilerImage(a) ? "[SPOILER IMAGE] " : ""}${a.filename || "attachment"}`).join(", ")}</small>}
                            {!!m.embeds?.length && <small>{m.embeds.length} embed(s)</small>}
                        </span>
                    </label>)}
                </div>
                <div className="sp-actions">
                    <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button>
                    <span>Page {currentPage + 1} of {pages}</span>
                    <button disabled={currentPage >= pages - 1} onClick={() => setPage(currentPage + 1)}>Next</button>
                </div>
                <p className="sp-note">Deletion cannot be undone. Changed messages are skipped. Automated deletion may violate Discord’s terms and can risk your account. Deleting a message does not erase copies saved by others.</p>
                <div className="sp-status">{status}</div>
                <label>Type DELETE {picked.size} to confirm<input aria-label="Deletion confirmation" disabled={locked || !reviewed} value={confirmation} onChange={e => setConfirmation(e.target.value)} placeholder="Click here and type the confirmation" autoComplete="off" /></label>
                {!locked && reviewed && picked.size > 0 && confirmation !== `DELETE ${picked.size}` && <p className="sp-note">Waiting for typed confirmation. Nothing is being deleted yet.</p>}
                <button className="sp-danger" disabled={locked || !reviewed || !picked.size || confirmation !== `DELETE ${picked.size}`} onClick={() => void deleteReviewed()}>Delete {picked.size} selected messages</button>
            </section>}
        </div>
    </Modal>;
}, { noop: false });

function openPanel() {
    openModal(props => <PurgePanel {...props} />, {
        modalKey: "selective-purge",
        onCloseCallback: () => active?.abort()
    });
}

const PurgeChatButton = ErrorBoundary.wrap(() => <ChatBarButton tooltip="Selective Purge" onClick={openPanel}><TrashIcon /></ChatBarButton>, { noop: true });

export default definePlugin({
    name: "SelectivePurge",
    description: "Preview and delete your own messages across selected DMs and channels with search filters.",
    authors: [],
    dependencies: ["ChatInputButtonAPI"],
    settingsAboutComponent: ErrorBoundary.wrap(() => <div className="sp-root"><p>Select conversations, filter your messages, and review a preview before deletion.</p><button onClick={openPanel}>Open Selective Purge</button></div>, { noop: false }),
    chatBarButton: {
        icon: TrashIcon,
        render: () => <PurgeChatButton />
    },
    stop() {
        active?.abort();
        closeModal("selective-purge");
    }
});
