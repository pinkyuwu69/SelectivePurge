/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface Attachment {
    id?: string;
    filename?: string;
    content_type?: string;
    flags?: number;
    size?: number;
    description?: string;
}

export interface Message {
    id: string;
    channel_id: string;
    author: { id: string; };
    type: number;
    timestamp: string;
    edited_timestamp?: string | null;
    content: string;
    pinned?: boolean;
    attachments?: Attachment[];
    embeds?: { type?: string; image?: unknown; thumbnail?: unknown; }[];
}

export interface Filters {
    contains: string;
    excludes: string;
    caseSensitive: boolean;
    filename: string;
    kind: "all" | "images" | "spoilerImages" | "attachments" | "links" | "text";
    after: string;
    before: string;
    includePinned: boolean;
}

export interface Candidate extends Message {
    fingerprint: string;
}

export interface Client {
    userId(): string;
    request(method: "get" | "del", url: string, query?: Record<string, string | number>): Promise<any>;
    deleted(channelId: string, id: string): void;
}

export const defaultFilters: Filters = {
    contains: "", excludes: "", caseSensitive: false, filename: "", kind: "all",
    after: "", before: "", includePinned: false
};

export function validate(filters: Filters, limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10000) throw new Error("Preview limit must be between 1 and 10,000.");
    for (const value of [filters.after, filters.before]) {
        if (value && !Number.isFinite(Date.parse(value))) throw new Error("Enter valid dates.");
    }
    if (filters.after && filters.before && Date.parse(filters.after) >= Date.parse(filters.before)) {
        throw new Error("The start date must be earlier than the end date.");
    }
}

function isImage(a: Attachment) {
    return Boolean(a.content_type?.startsWith("image/")
        || /\.(png|jpe?g|gif|webp|avif|bmp|heic|heif|tiff?|svg)$/i.test(a.filename ?? ""));
}

export function isSpoilerImage(a: Attachment) {
    return isImage(a) && (Boolean((a.flags ?? 0) & (1 << 3)) || Boolean(a.filename?.startsWith("SPOILER_")));
}

export function hasImage(m: Message) {
    return (m.attachments ?? []).some(isImage)
        || (m.embeds ?? []).some(e => e.type === "image" || e.type === "gifv" || Boolean(e.image));
}

export function matches(m: Message, userId: string, f: Filters): boolean {
    if (m.author?.id !== userId || ![0, 19].includes(m.type)) return false;
    if (m.pinned && !f.includePinned) return false;
    const time = Date.parse(m.timestamp);
    if (!Number.isFinite(time)) return false;
    if (f.after && time < Date.parse(f.after)) return false;
    if (f.before && time >= Date.parse(f.before)) return false;
    const normalize = (v: string) => f.caseSensitive ? v : v.toLocaleLowerCase();
    const content = normalize(m.content ?? "");
    if (f.contains && !content.includes(normalize(f.contains))) return false;
    if (f.excludes && content.includes(normalize(f.excludes))) return false;
    if (f.filename && !(m.attachments ?? []).some(a => normalize(a.filename ?? "").includes(normalize(f.filename)))) return false;
    const attachments = Boolean(m.attachments?.length);
    switch (f.kind) {
        case "images": return hasImage(m);
        case "spoilerImages": return (m.attachments ?? []).some(isSpoilerImage);
        case "attachments": return attachments;
        case "links": return /https?:\/\/\S+/i.test(m.content ?? "");
        case "text": return !attachments && !hasImage(m);
        case "all": return true;
        default: return false;
    }
}

export function fingerprint(m: Message) {
    const attachments = (m.attachments ?? []).map(a => [a.id, a.filename, a.content_type,
        (a.flags ?? 0) & (1 << 3), a.size, a.description]);
    return JSON.stringify([m.id, m.channel_id, m.author?.id, m.type, m.timestamp, m.edited_timestamp ?? null,
        m.content, Boolean(m.pinned), attachments, m.embeds ?? []]);
}

export function statusOf(error: any): number {
    return Number(error?.status ?? error?.response?.status ?? 0);
}

export function describeError(error: any): string {
    const body = error?.body ?? error?.response?.body;
    const status = statusOf(error);
    const code = body?.code;
    const message = typeof body?.message === "string" ? body.message
        : typeof error?.message === "string" ? error.message
            : typeof error === "string" ? error : "Discord did not provide an error message";
    const details = [status ? `HTTP ${status}` : "", code != null && Number.isFinite(Number(code)) ? `Discord code ${code}` : ""].filter(Boolean);
    return `${details.length ? `${details.join(" / ")}: ` : ""}${message.replace(/\s+/g, " ").slice(0, 300)}`;
}

export function check(signal: AbortSignal) {
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
}

export function wait(ms: number, signal: AbortSignal): Promise<void> {
    check(signal);
    return new Promise((resolve, reject) => {
        const abort = () => {
            clearTimeout(timer);
            reject(new DOMException("Stopped", "AbortError"));
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
        }, ms);
        signal.addEventListener("abort", abort, { once: true });
    });
}

export async function request(client: Client, method: "get" | "del", url: string,
    signal: AbortSignal, query?: Record<string, string | number>, onWait?: (text: string) => void,
    beforeAttempt?: () => Promise<void>) {
    for (let attempt = 0; ; attempt++) {
        await beforeAttempt?.();
        check(signal);
        try {
            const result = await client.request(method, url, query);
            if (method !== "del") check(signal);
            if (result?.status >= 400) throw result;
            return result;
        } catch (error) {
            check(signal);
            if (statusOf(error) !== 429 || attempt >= 5) throw error;
            const raw = Number((error as any)?.body?.retry_after ?? (error as any)?.response?.body?.retry_after);
            const seconds = Number.isFinite(raw) && raw > 0 ? raw : 10;
            if (seconds > 3600) throw new Error("Rate limit exceeds one hour. Stop and try again later.");
            onWait?.(`Rate limited. Waiting ${Math.ceil(seconds)} seconds…`);
            await wait(Math.ceil(seconds * 1000) + 1000, signal);
        }
    }
}

export async function scan(client: Client, channelIds: string[], filters: Filters, limit: number,
    signal: AbortSignal, progress: (text: string) => void) {
    validate(filters, limit);
    const userId = client.userId();
    if (!userId || !channelIds.length) throw new Error("Sign in and select at least one conversation.");
    const found: Candidate[] = [];
    const seen = new Set<string>();
    const errors: string[] = [];
    let scanned = 0;
    // A fixed upper bound excludes messages sent after preview starts.
    const upper = ((BigInt(Date.now()) - 1420070400000n) << 22n).toString();
    for (const [index, channelId] of [...new Set(channelIds)].entries()) {
        let before = upper;
        try {
            while (true) {
                check(signal);
                if (client.userId() !== userId) throw new Error("Account changed. Start a new preview.");
                progress(`Scanning conversation ${index + 1}/${channelIds.length} · ${scanned} messages read · ${found.length} matches`);
                const result = await request(client, "get", `/channels/${channelId}/messages`, signal,
                    { limit: 100, before }, progress);
                const page: Message[] = result.body;
                if (!Array.isArray(page)) throw new Error("Discord returned an unexpected history response.");
                if (!page.length) break;
                let oldest = BigInt(before);
                for (const message of page) {
                    if (!/^\d+$/.test(message.id)) throw new Error("Invalid message ID in history.");
                    const id = BigInt(message.id);
                    if (id < oldest) oldest = id;
                    if (message.channel_id !== channelId || id >= BigInt(before) || seen.has(message.id)) continue;
                    seen.add(message.id);
                    scanned++;
                    if (matches(message, userId, filters)) found.push({ ...message, fingerprint: fingerprint(message) });
                    if (found.length >= limit) return { found, errors, scanned, capped: true, userId };
                }
                if (oldest >= BigInt(before)) throw new Error("History pagination stopped advancing.");
                before = oldest.toString();
                if (filters.after && Number(oldest >> 22n) + 1420070400000 < Date.parse(filters.after)) break;
                await wait(1200, signal);
            }
        } catch (error) {
            check(signal);
            if (client.userId() !== userId) throw new Error("Account changed. Start a new preview.");
            if (statusOf(error) === 401) throw new Error("Your Discord session expired.");
            errors.push(`${channelId}: ${describeError(error)}`);
        }
    }
    return { found, errors, scanned, capped: false, userId };
}

export async function purge(client: Client, candidates: Candidate[], channelIds: string[], userId: string,
    filters: Filters, signal: AbortSignal, gate: () => Promise<void>,
    progress: (done: number, skipped: number, total: number, text: string) => void,
    removed: (id: string) => void) {
    let done = 0;
    let skipped = 0;
    const scope = new Set(channelIds);
    const processed = new Set<string>();
    for (const [index, item] of candidates.entries()) {
        await gate();
        check(signal);
        if (client.userId() !== userId) throw new Error("Account changed. Deletion stopped.");
        if (!scope.has(item.channel_id) || !matches(item, userId, filters) || processed.has(item.id)) {
            throw new Error("Preview scope validation failed. Start a new preview.");
        }
        processed.add(item.id);
        let step = "recheck";
        try {
            progress(done, skipped, candidates.length, `Rechecking message ${index + 1}/${candidates.length}…`);
            const response = await request(client, "get", `/channels/${item.channel_id}/messages`, signal,
                { around: item.id, limit: 1 }, text => progress(done, skipped, candidates.length, text));
            if (!Array.isArray(response.body)) throw new Error("Discord returned an unexpected message-history response.");
            const current: Message | undefined = response.body.find((m: Message) => m.id === item.id && m.channel_id === item.channel_id);
            if (!current || fingerprint(current) !== item.fingerprint || !matches(current, userId, filters)) {
                skipped++;
                progress(done, skipped, candidates.length, "Skipped a message missing or changed since preview.");
                continue;
            }
            await wait(1200, signal);
            await gate();
            check(signal);
            if (client.userId() !== userId) throw new Error("Account changed. Deletion stopped.");
            step = "delete";
            progress(done, skipped, candidates.length, `Deleting message ${index + 1}/${candidates.length}…`);
            await request(client, "del", `/channels/${item.channel_id}/messages/${item.id}`, signal,
                undefined, text => progress(done, skipped, candidates.length, text), gate);
            done++;
            removed(item.id);
            client.deleted(item.channel_id, item.id);
        } catch (error) {
            check(signal);
            if (statusOf(error) === 404) {
                skipped++;
                removed(item.id);
            } else {
                progress(done, skipped, candidates.length, `Could not ${step} message ${index + 1}.`);
                throw new Error(`Could not ${step} message ${index + 1}/${candidates.length}: ${describeError(error)}`);
            }
        }
        progress(done, skipped, candidates.length, "Deleting reviewed messages…");
        await wait(1500, signal);
    }
    return { done, skipped };
}
