import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultFilters, describeError, fingerprint, hasImage, matches, purge, request, scan, validate, wait } from "../engine.ts";

const uid = "123";
const snowflake = (time, sequence = 0) => (((BigInt(Date.parse(time)) - 1420070400000n) << 22n) + BigInt(sequence)).toString();
const message = (overrides = {}) => ({
    id: snowflake("2024-06-15T12:00:00Z"), channel_id: "456", author: { id: uid },
    type: 0, timestamp: "2024-06-15T12:00:00Z", content: "Summer screenshot https://example.com", attachments: [], ...overrides
});
const filters = overrides => ({ ...defaultFilters, ...overrides });
const signal = () => new AbortController().signal;
const candidate = m => ({ ...m, fingerprint: fingerprint(m) });

test("only own ordinary messages and replies match; pinned messages are opt-in", () => {
    assert(matches(message(), uid, filters()));
    assert(matches(message({ type: 19 }), uid, filters()));
    assert(!matches(message({ author: { id: "someone-else" } }), uid, filters()));
    assert(!matches(message({ type: 7 }), uid, filters()));
    assert(!matches(message({ pinned: true }), uid, filters()));
    assert(matches(message({ pinned: true }), uid, filters({ includePinned: true })));
});

test("text, exclusion, case, filename, and dates combine", () => {
    const m = message({ attachments: [{ filename: "Screenshot.PNG", content_type: "image/png" }] });
    assert(matches(m, uid, filters({ contains: "summer", excludes: "winter", filename: ".png", kind: "images", after: "2024-06-15T12:00:00Z", before: "2024-06-16T00:00:00Z" })));
    assert(!matches(m, uid, filters({ contains: "summer", caseSensitive: true })));
    assert(!matches(m, uid, filters({ excludes: "SCREENSHOT" })));
    assert(!matches(m, uid, filters({ filename: ".pdf" })));
    assert(!matches(m, uid, filters({ before: "2024-06-15T12:00:00Z" })));
    assert(!matches(m, uid, filters({ after: "2024-06-16T00:00:00Z" })));
    assert(!matches(message({ timestamp: "invalid" }), uid, filters()));
});

test("image, attachment, link, and text filters distinguish message types", () => {
    assert(hasImage(message({ attachments: [{ filename: "photo.JPEG" }] })));
    assert(hasImage(message({ embeds: [{ type: "gifv" }] })));
    assert(hasImage(message({ embeds: [{ image: { url: "unused" } }] })));
    assert(!hasImage(message({ embeds: [{ thumbnail: { url: "unused" } }] })));
    assert(matches(message({ attachments: [{ filename: "notes.pdf" }] }), uid, filters({ kind: "attachments" })));
    assert(!matches(message({ attachments: [{ filename: "notes.pdf" }] }), uid, filters({ kind: "text" })));
    assert(matches(message(), uid, filters({ kind: "links" })));
    assert(!matches(message({ content: "plain text" }), uid, filters({ kind: "links" })));
});

test("invalid dates and preview limits are rejected", () => {
    for (const limit of [0, 10001, 2.5, NaN]) assert.throws(() => validate(filters(), limit));
    assert.throws(() => validate(filters({ after: "nonsense" }), 100));
    assert.throws(() => validate(filters({ after: "2025-01-01", before: "2024-01-01" }), 100));
});

test("spoiler image filter supports legacy filenames and the current spoiler flag", () => {
    const f = filters({ kind: "spoilerImages" });
    assert(matches(message({ attachments: [{ filename: "SPOILER_photo.png" }] }), uid, f));
    assert(matches(message({ attachments: [{ filename: "photo.png", flags: 8 }] }), uid, f));
    assert(matches(message({ attachments: [{ filename: "photo", content_type: "image/webp", flags: 8 | 32 }] }), uid, f));
    assert(!matches(message({ attachments: [{ filename: "photo.png" }] }), uid, f));
    assert(!matches(message({ attachments: [{ filename: "SPOILER_video.mp4", content_type: "video/mp4", flags: 8 }] }), uid, f));
    assert(!matches(message({ attachments: [{ filename: "SPOILER_notes.pdf", flags: 8 }] }), uid, f));
    assert(!matches(message({ attachments: [{ filename: "photo.png", flags: 16 }] }), uid, f));
    assert(!matches(message({ content: "||https://example.com/photo.png||", embeds: [{ image: {} }] }), uid, f));
});

test("a spoiler flag on a different attachment does not mark a normal image as spoilered", () => {
    assert(!matches(message({ attachments: [{ filename: "normal.png" }, { filename: "SPOILER_notes.pdf", flags: 8 }] }), uid, filters({ kind: "spoilerImages" })));
});

test("unknown message types do not fall back to matching every message", () => {
    assert(!matches(message(), uid, filters({ kind: "unknown" })));
});

test("preview only scans selected channels, pages by oldest ID, and never deletes", async () => {
    const calls = [];
    const first = message();
    const second = message({ id: snowflake("2024-05-01T00:00:00Z"), timestamp: "2024-05-01T00:00:00Z" });
    const pages = [[first, message({ author: { id: "other" }, id: snowflake("2024-06-14T00:00:00Z") })], [second], []];
    const result = await scan({ userId: () => uid, request: async (method, url, query) => {
        calls.push({ method, url, query });
        return { body: pages.shift() };
    }, deleted() { assert.fail("preview must not delete"); } }, ["456"], filters(), 100, signal(), () => {});
    assert.equal(result.found.length, 2);
    assert.equal(result.scanned, 3);
    assert.equal(result.capped, false);
    assert(calls.every(c => c.method === "get" && c.url === "/channels/456/messages"));
    assert.equal(calls[2].query.before, second.id);
});

test("preview cap is explicit and cross-channel results cannot enter scope", async () => {
    const result = await scan({ userId: () => uid, request: async () => ({ body: [message({ channel_id: "999" }), message()] }), deleted() {} },
        ["456", "789"], filters(), 1, signal(), () => {});
    assert.equal(result.found.length, 1);
    assert.equal(result.found[0].channel_id, "456");
    assert.equal(result.capped, true);
});

test("channel errors produce a visibly partial preview", async () => {
    const result = await scan({ userId: () => uid, request: async () => { throw { status: 403 }; }, deleted() {} },
        ["456"], filters(), 100, signal(), () => {});
    assert.equal(result.errors.length, 1);
    assert.equal(result.found.length, 0);
});

test("delete revalidates current content and only deletes unchanged reviewed messages", async () => {
    const m = message();
    const calls = [];
    let notified = false;
    const client = { userId: () => uid, request: async (method, url, query) => {
        calls.push({ method, url, query });
        return method === "get" ? { body: [m] } : { status: 204 };
    }, deleted(channel, id) { assert.equal(channel, m.channel_id); assert.equal(id, m.id); notified = true; } };
    const result = await purge(client, [candidate(m)], ["456"], uid, filters(), signal(), async () => {}, () => {}, () => {});
    assert.equal(result.done, 1);
    assert(notified);
    assert.deepEqual(calls.map(c => c.method), ["get", "del"]);
    assert.equal(calls[0].url, "/channels/456/messages");
    assert.deepEqual(calls[0].query, { around: m.id, limit: 1 });
    assert.equal(calls[1].url, `/channels/456/messages/${m.id}`);
    const edited = await purge({ ...client, request: async method => {
        assert.equal(method, "get");
        return { body: [{ ...m, content: "edited after preview" }] };
    } }, [candidate(m)], ["456"], uid, filters(), signal(), async () => {}, () => {}, () => {});
    assert.deepEqual(edited, { done: 0, skipped: 1 });
});

test("scope mismatch and account changes stop deletion before requests", async () => {
    const client = { userId: () => uid, request: async () => assert.fail("must not request"), deleted() {} };
    await assert.rejects(purge(client, [candidate(message())], ["999"], uid, filters(), signal(), async () => {}, () => {}, () => {}), /scope/);
    await assert.rejects(purge({ ...client, userId: () => "other" }, [candidate(message())], ["456"], uid, filters(), signal(), async () => {}, () => {}, () => {}), /Account changed/);
});

test("stop after revalidation prevents the deletion request", async () => {
    const controller = new AbortController();
    let calls = 0;
    const client = { userId: () => uid, request: async method => {
        calls++;
        assert.equal(method, "get");
        controller.abort();
        return { body: [message()] };
    }, deleted() { assert.fail("must not delete"); } };
    await assert.rejects(purge(client, [candidate(message())], ["456"], uid, filters(), controller.signal, async () => {}, () => {}, () => {}), { name: "AbortError" });
    assert.equal(calls, 1);
});

test("rate limit wait can be stopped without retrying", async () => {
    const controller = new AbortController();
    let calls = 0;
    await assert.rejects(request({ userId: () => uid, request: async () => {
        calls++;
        throw { status: 429, body: { retry_after: 30 } };
    }, deleted() {} }, "del", "/unused", controller.signal, undefined, () => setTimeout(() => controller.abort(), 5)), { name: "AbortError" });
    assert.equal(calls, 1);
});

test("aborted waits reject immediately", async () => {
    const controller = new AbortController();
    controller.abort();
    assert.throws(() => wait(1000, controller.signal), { name: "AbortError" });
});

test("Discord error objects retain HTTP status, API code, and server message", () => {
    assert.equal(describeError({ status: 403, body: { code: 50013, message: "Missing Permissions" }, headers: { Authorization: "must-not-be-shown" } }),
        "HTTP 403 / Discord code 50013: Missing Permissions");
    assert.equal(describeError({ response: { status: 405, body: { message: "Method Not Allowed" } } }), "HTTP 405: Method Not Allowed");
    assert.equal(describeError(new Error("Account changed")), "Account changed");
    assert(!describeError({ headers: { Authorization: "must-not-be-shown" } }).includes("must-not-be-shown"));
});

test("recheck failures report the failed step instead of a generic deletion failure", async () => {
    const client = { userId: () => uid, request: async (method, url, query) => {
        assert.equal(method, "get");
        assert.equal(url, "/channels/456/messages");
        assert.equal(query.around, message().id);
        throw { status: 403, body: { code: 50001, message: "Missing Access" } };
    }, deleted() { assert.fail("must not notify deletion"); } };
    await assert.rejects(purge(client, [candidate(message())], ["456"], uid, filters(), signal(), async () => {}, () => {}, () => {}),
        /Could not recheck message 1\/1: HTTP 403 \/ Discord code 50001: Missing Access/);
});

test("delete failures retain API diagnostics after successful history revalidation", async () => {
    let calls = 0;
    const client = { userId: () => uid, request: async method => {
        calls++;
        if (method === "get") return { body: [message()] };
        throw { status: 403, body: { code: 50013, message: "Missing Permissions" } };
    }, deleted() { assert.fail("must not notify deletion"); } };
    await assert.rejects(purge(client, [candidate(message())], ["456"], uid, filters(), signal(), async () => {}, () => {}, () => {}),
        /Could not delete message 1\/1: HTTP 403 \/ Discord code 50013: Missing Permissions/);
    assert.equal(calls, 2);
});

test("neighbor messages returned around a missing ID cannot be deleted", async () => {
    const client = { userId: () => uid, request: async method => {
        assert.equal(method, "get");
        return { body: [message({ id: "999" })] };
    }, deleted() { assert.fail("must not notify deletion"); } };
    const result = await purge(client, [candidate(message())], ["456"], uid, filters(), signal(), async () => {}, () => {}, () => {});
    assert.deepEqual(result, { done: 0, skipped: 1 });
});

test("attachment URL refreshes do not count as edits, but spoiler and filename edits do", () => {
    const old = message({ attachments: [{ id: "image", filename: "photo.png", content_type: "image/png", flags: 8,
        url: "https://cdn.discordapp.com/image?ex=old", proxy_url: "old" }] });
    const refreshed = message({ attachments: [{ proxy_url: "new", url: "https://cdn.discordapp.com/image?ex=new", flags: 8,
        content_type: "image/png", filename: "photo.png", id: "image" }] });
    assert.equal(fingerprint(old), fingerprint(refreshed));
    assert.notEqual(fingerprint(old), fingerprint(message({ attachments: [{ ...old.attachments[0], flags: 0 }] })));
    assert.notEqual(fingerprint(old), fingerprint(message({ attachments: [{ ...old.attachments[0], filename: "renamed.png" }] })));
    assert.notEqual(fingerprint(old), fingerprint({ ...old, edited_timestamp: "2024-06-16T00:00:00Z" }));
});

