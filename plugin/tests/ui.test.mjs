import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const slots = [];
let cursor = 0;
let modal;
let requests = 0;
const React = {
    createElement(type, props, ...children) { return { type, props: { ...props, children } }; },
    useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
        return [slots[index], value => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = { current: initial };
        return slots[index];
    },
    useEffect() {}
};
const dm = id => ({ id, type: 1, recipients: [id] });
const guildChannel = (id, type = 0) => ({ id, type, guild_id: "guild", name: `channel-${id}` });
globalThis.__spMock = {
    React,
    AuthenticationStore: { getId: () => "self" },
    ChannelStore: {
        getMutablePrivateChannels: () => ({ 11: dm("11"), 22: dm("22") }),
        getSortedPrivateChannels: () => [dm("11"), dm("22")],
        getChannel: id => ["11", "22"].includes(id) ? dm(id) : undefined,
        getMutableGuildChannelsForGuild: () => ({ 44: guildChannel("44"), 55: guildChannel("55"), 77: guildChannel("77", 4) }),
        getAllThreadsForGuild: () => [guildChannel("66", 11)]
    },
    GuildStore: { getGuilds: () => ({ guild: {} }), getGuild: () => ({ name: "Team server" }) },
    PrivateChannelSortStore: { getPrivateChannelIds: () => ["11", "22"] },
    PermissionsBits: { VIEW_CHANNEL: 1n, READ_MESSAGE_HISTORY: 2n },
    PermissionStore: { can: () => true },
    SelectedChannelStore: { getChannelId: () => "44" },
    UserStore: { getUser: id => ({ username: `friend-${id}` }) },
    FluxDispatcher: { dispatch() {} },
    RestAPI: { get() { requests++; throw new Error("No live requests in UI tests"); }, del() { requests++; throw new Error("No live requests in UI tests"); } },
    Modal() {},
    openModal(render) { modal = render({ transitionState: 1, onClose() {} }); },
    closeModal() {}
};
const bundle = await build({
    entryPoints: [fileURLToPath(new URL("../index.tsx", import.meta.url))], write: false, bundle: true,
    format: "esm", platform: "node", jsxFactory: "React.createElement", jsxFragment: "React.Fragment",
    loader: { ".css": "empty" },
    plugins: [{ name: "discord-mocks", setup(build) {
        build.onResolve({ filter: /^@/ }, args => ({ path: args.path, namespace: "mock" }));
        build.onLoad({ filter: /.*/, namespace: "mock" }, args => ({ contents:
            args.path === "@utils/types" ? "export default x => x;"
                : args.path === "@components/ErrorBoundary" ? "export default { wrap: x => x };"
                    : args.path === "@api/ChatButtons" ? "export const ChatBarButton = () => null;"
                        : `export const { ${Object.keys(globalThis.__spMock).join(", ")} } = globalThis.__spMock;`
        }));
    } }]
});
const plugin = (await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`)).default;
const nodes = function* (node) {
    if (Array.isArray(node)) { for (const child of node) yield* nodes(child); }
    else if (node && typeof node === "object") { yield node; yield* nodes(node.props?.children); }
};
const text = node => typeof node === "string" || typeof node === "number" ? String(node)
    : Array.isArray(node) ? node.map(text).join("") : text(node?.props?.children ?? "");
const button = (tree, name) => [...nodes(tree)].find(n => n.type === "button" && text(n) === name);
const render = () => { cursor = 0; return modal.type(modal.props); };
const conversations = tree => [...nodes(tree)].filter(n => n.type === "label" && n.props.className === "sp-check sp-conversation");
const input = label => [...nodes(label)].find(n => n.type === "input");

test("spoiler preset auto-selects all conversations, and exclusions stay editable", () => {
    button(plugin.settingsAboutComponent(), "Open Selective Purge").props.onClick();
    let tree = render();
    assert.equal(conversations(tree).filter(n => input(n).props.checked).length, 1);
    button(tree, "Target all spoilered images").props.onClick();
    tree = render();
    assert.equal(conversations(tree).length, 5);
    assert(conversations(tree).every(n => input(n).props.checked));
    assert([...nodes(tree)].some(n => n.type === "select" && n.props.value === "spoilerImages"));
    assert([...nodes(tree)].some(n => n.type === "select" && n.props.value === "spoilerImages" && n.props.disabled));
    assert(text(tree).includes("No messages selected for deletion"));
    assert(text(tree).includes("Messages to match: Spoilered image uploads only"));
    assert([...nodes(tree)].some(n => n.type === "input" && n.props.type === "number" && n.props.value === 10000));
    const friend = conversations(tree).find(n => text(n).includes("friend-22"));
    input(friend).props.onChange();
    tree = render();
    assert.equal(conversations(tree).filter(n => input(n).props.checked).length, 4);
    assert.equal(input(conversations(tree).find(n => text(n).includes("friend-22"))).props.checked, false);
    assert.equal(requests, 0);
});

test("spoiler preset builds a preview containing only spoilered image messages", async () => {
    let tree = render();
    button(tree, "Target all spoilered images").props.onClick();
    tree = render();
    const visited = new Set();
    const snowflake = n => (((BigInt(Date.parse("2024-06-15T12:00:00Z")) - 1420070400000n) << 22n) + BigInt(n)).toString();
    globalThis.__spMock.RestAPI.get = async ({ url }) => {
        const channelId = url.split("/")[2];
        if (visited.has(channelId)) return { body: [] };
        visited.add(channelId);
        const common = { channel_id: channelId, author: { id: "self" }, type: 0, timestamp: "2024-06-15T12:00:00Z" };
        return { body: [
            { ...common, id: snowflake(Number(channelId) * 10), content: "Ordinary text must not appear", attachments: [] },
            { ...common, id: snowflake(Number(channelId) * 10 + 1), content: "Ordinary image must not appear", attachments: [{ filename: "normal.png" }] },
            { ...common, id: snowflake(Number(channelId) * 10 + 2), content: "Spoiler image match", attachments: [{ filename: "photo.png", flags: 8 }] }
        ] };
    };
    const controller = new AbortController();
    const nativeSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...args) => nativeSetTimeout(fn, ms === 1200 ? 0 : ms, ...args);
    try {
        button(tree, "Build preview").props.onClick();
        await new Promise((resolve, reject) => {
            const poll = () => {
                const current = render();
                if (text(current).includes("Scan complete.")) resolve();
                else if (controller.signal.aborted) reject(new Error("Preview did not finish"));
                else nativeSetTimeout(poll, 10);
            };
            nativeSetTimeout(() => controller.abort(), 2000).unref();
            poll();
        });
        tree = render();
        const preview = [...nodes(tree)].filter(n => n.type === "label" && n.props.className === "sp-check sp-message");
        assert.equal(preview.length, 5);
        assert(preview.every(n => text(n).includes("Spoiler image match")));
        assert(preview.every(n => input(n).props.checked));
        assert(!text(tree).includes("Ordinary text must not appear"));
        assert(!text(tree).includes("Ordinary image must not appear"));
        assert(text(tree).includes("5 matching messages selected in preview"));
    } finally {
        globalThis.setTimeout = nativeSetTimeout;
    }
});

test("select all restores exclusions, and exclude shown can remove a whole server", () => {
    let tree = render();
    button(tree, "Select all conversations").props.onClick();
    tree = render();
    assert.equal(conversations(tree).filter(n => input(n).props.checked).length, 5);
    const groupSelect = [...nodes(tree)].find(n => n.type === "select" && n.props.children.some(c => Array.isArray(c) && c.some(v => v.props?.value === "Team server")));
    groupSelect.props.onChange({ target: { value: "Team server" } });
    tree = render();
    assert.equal(conversations(tree).length, 3);
    button(tree, "Exclude shown").props.onClick();
    tree = render();
    assert(conversations(tree).every(n => !input(n).props.checked));
    groupSelect.props.onChange({ target: { value: "all" } });
    tree = render();
    assert.equal(conversations(tree).filter(n => input(n).props.checked).length, 2);
    assert.equal(requests, 0);
});

test("DMs are first, the DMs-only view hides servers, and selecting DMs excludes server channels", () => {
    let tree = render();
    assert(text(conversations(tree)[0]).includes("Direct messages"));
    button(tree, "Server channels (3)").props.onClick();
    tree = render();
    assert.equal(conversations(tree).length, 3);
    assert(conversations(tree).every(n => !text(n).includes("Direct messages")));
    button(tree, "DMs only (2)").props.onClick();
    tree = render();
    assert.equal(conversations(tree).length, 2);
    assert(conversations(tree).every(n => text(n).includes("Direct messages")));
    button(tree, "Select all DMs").props.onClick();
    tree = render();
    assert(conversations(tree).every(n => input(n).props.checked));
    assert(text(tree).includes("2 DMs, 0 server channels"));
    assert(text(tree).includes("Messages to match: Spoilered image uploads only"));
    button(tree, "All (5)").props.onClick();
    tree = render();
    assert.equal(conversations(tree).filter(n => input(n).props.checked).length, 2);
    assert(conversations(tree).filter(n => !text(n).includes("Direct messages")).every(n => !input(n).props.checked));
});

test("DM discovery merges the private-channel cache and DM sidebar even if the sorted list is empty", () => {
    const store = globalThis.__spMock.ChannelStore;
    const original = { ...store };
    const originalIds = globalThis.__spMock.PrivateChannelSortStore.getPrivateChannelIds;
    try {
        store.getSortedPrivateChannels = () => [];
        store.getMutablePrivateChannels = () => ({ 11: dm("11"), 22: dm("22") });
        store.getChannel = id => id === "33" ? { id, type: 3, name: "Group DM", recipients: [] } : undefined;
        globalThis.__spMock.PrivateChannelSortStore.getPrivateChannelIds = () => ["11", "33", "unloaded"];
        slots.length = 0;
        button(plugin.settingsAboutComponent(), "Open Selective Purge").props.onClick();
        let tree = render();
        button(tree, "DMs only (3)").props.onClick();
        tree = render();
        assert.equal(conversations(tree).length, 3);
        assert(conversations(tree).some(n => text(n).includes("Group DM")));
        button(tree, "Select all DMs").props.onClick();
        tree = render();
        assert(conversations(tree).every(n => input(n).props.checked));
        assert(text(tree).includes("3 DMs, 0 server channels"));
    } finally {
        Object.assign(store, original);
        globalThis.__spMock.PrivateChannelSortStore.getPrivateChannelIds = originalIds;
    }
});

test("confirmed deletion shows Discord's actual error and which operation failed", async () => {
    const rest = globalThis.__spMock.RestAPI;
    const original = { ...rest };
    const nativeSetTimeout = globalThis.setTimeout;
    const message = { id: "1251495128268800000", channel_id: "44", author: { id: "self" }, type: 0,
        timestamp: "2024-06-15T12:00:00Z", content: "Mock message", attachments: [] };
    let deleteCalls = 0;
    rest.get = async ({ url, query }) => {
        assert.equal(url, "/channels/44/messages");
        if (query.around) assert.equal(query.around, message.id);
        return { body: [message] };
    };
    rest.del = async () => {
        deleteCalls++;
        throw { status: 403, body: { code: 50013, message: "Missing Permissions" } };
    };
    globalThis.setTimeout = (fn, ms, ...args) => nativeSetTimeout(fn, [1200, 1500].includes(ms) ? 0 : ms, ...args);
    const until = async predicate => {
        const deadline = Date.now() + 2000;
        while (!predicate(render())) {
            if (Date.now() > deadline) throw new Error("UI status did not update");
            await new Promise(resolve => nativeSetTimeout(resolve, 5));
        }
    };
    try {
        slots.length = 0;
        button(plugin.settingsAboutComponent(), "Open Selective Purge").props.onClick();
        let tree = render();
        [...nodes(tree)].find(n => n.type === "input" && n.props.type === "number").props.onChange({ target: { valueAsNumber: 1 } });
        tree = render();
        button(tree, "Build preview").props.onClick();
        await until(tree => text(tree).includes("1 matches from 1 messages read."));
        tree = render();
        [...nodes(tree)].find(n => n.type === "input" && n.props["aria-label"] === "Deletion confirmation").props.onChange({ target: { value: "DELETE 1" } });
        tree = render();
        assert.equal(button(tree, "Delete 1 selected messages").props.disabled, false);
        button(tree, "Delete 1 selected messages").props.onClick();
        await until(tree => text(tree).includes("Build a new preview before another deletion."));
        tree = render();
        assert.equal(deleteCalls, 1);
        assert(text(tree).includes("Could not delete message 1/1: HTTP 403 / Discord code 50013: Missing Permissions"));
        assert(text(tree).includes("0 deleted, 0 skipped"));
        assert(button(tree, "Delete 1 selected messages").props.disabled);
    } finally {
        Object.assign(rest, original);
        globalThis.setTimeout = nativeSetTimeout;
    }
});

