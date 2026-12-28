// chat-bridge [automapal-orcie-be-3]: an example of a plugin that brings an outside chat into a room and lets an agent answer it
// (docs/design/plugin-agent-ports.md §0 in the Orcie repo). The chat service is made up: api.chat.example stands for your vendor.
//
//   1. The vendor calls the `events` hook with a message id. The plugin reads that message back from the vendor's API under its
//      token, so a forged hook can't put words in the room, and posts it into the `inbox` entry: one thread per outside chat.
//   2. An agent in that room answers with `send_reply`. `call.reply()` sends it to the chat the thread came from, and only there.
//   3. `find_chat` is a read tool: it looks chats up by name.
//
// It is written with the SDK's definePlugin. sdk.js is a copy of the SDK's runtime, so the package needs nothing installed.
"use strict";
const { definePlugin, PluginError, originKey } = require("./sdk.js");

const API = "https://api.chat.example/v1";
// Orcie fills the token in just before the request leaves; the plugin never sees it (plugin-host.md §5).
const AUTH = { authorization: "Bearer {{secret:CHAT_TOKEN}}" };
const POST_MAX = 8000; // what one messages.post holds (plugin-agent-ports.md §3.2)
const chatKey = (chatId) => `chat:${chatId}`;
const nameKey = (chatId) => `chat-name:${chatId}`;

/** A GET to the vendor's API: its JSON, or null for a 404. Anything else is the vendor's failure. */
async function vendorGet(orcie, path) {
  const res = await orcie.fetch({ url: `${API}${path}`, method: "GET", headers: AUTH });
  if (res.status === 404) return null;
  if (res.status !== 200) throw new PluginError("vendor_error", { message: `the chat service answered ${res.status}` });
  return JSON.parse(res.body);
}

function readEvent(body) {
  try {
    const e = JSON.parse(Buffer.from(body, "base64").toString("utf8"));
    return e !== null && typeof e === "object" && !Array.isArray(e) ? e : null;
  } catch {
    return null;
  }
}

/** Post into the chat's thread, or start one. Orcie forgets a thread when the owner moves the entry; then it starts again. */
async function postFromChat(orcie, msg) {
  const text = `${msg.from.name}: ${msg.text}`.slice(0, POST_MAX);
  const base = { entry: "inbox", text, key: msg.id };
  const thread = await orcie.kv.get(chatKey(msg.chat.id));
  if (thread !== null) {
    try {
      return await orcie.messages.post({ ...base, thread });
    } catch (e) {
      if (!(e instanceof PluginError && e.code === "bad_thread")) throw e;
    }
  }
  // `origin` is the chat: the SDK keeps it for this new thread, so send_reply in it goes back to that chat.
  const res = await orcie.messages.post({ ...base, origin: msg.chat.id });
  await orcie.kv.put(chatKey(msg.chat.id), res.thread);
  await orcie.kv.put(nameKey(msg.chat.id), msg.chat.name);
  return res;
}

const plugin = definePlugin({
  hooks: {
    async events(req, orcie) {
      const e = readEvent(req.body);
      if (e === null || typeof e.type !== "string") return { status: 400 };
      if (e.type !== "message") return { status: 204 };
      if (typeof e.message_id !== "string" || e.message_id === "") return { status: 400 };
      // Only the id is taken from the hook. The text, the chat and the sender come from the vendor.
      const msg = await vendorGet(orcie, `/messages/${encodeURIComponent(e.message_id)}`);
      if (msg === null) return { status: 400 };
      await postFromChat(orcie, msg);
      return { status: 200 };
    },
  },
  messages: ["inbox"],
  tools: {
    send_reply: {
      label: "write",
      description: "Send a reply to the chat this thread came from.",
      inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 4000 } }, required: ["text"] },
      async run({ text }, call) {
        await call.reply(text); // refused with not_origin unless this thread came from a chat
        const chatId = await call.orcie.kv.get(originKey(call.thread));
        const name = chatId === null ? null : await call.orcie.kv.get(nameKey(chatId));
        return `Sent to ${name ?? "the chat"}.`;
      },
    },
    find_chat: {
      label: "read",
      description: "Look up a chat by name.",
      inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
      async run({ q }, call) {
        const r = await vendorGet(call.orcie, `/chats?q=${encodeURIComponent(q)}`);
        const chats = r?.chats ?? [];
        return chats.length === 0 ? `No chat matches ${JSON.stringify(q)}.` : chats.map((c) => `${c.name} (${c.id})`).join("\n");
      },
    },
  },
  // Called by call.reply(): `origin` is the chat id messages.post was given for this thread.
  async reply({ origin, text }, orcie) {
    const res = await orcie.fetch({
      url: `${API}/chats/${encodeURIComponent(origin)}/messages`,
      method: "POST",
      headers: { ...AUTH, "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (res.status < 200 || res.status > 299) throw new PluginError("vendor_error", { message: `the chat service answered ${res.status}` });
  },
});

module.exports = plugin;
if (require.main === module) plugin.serve();
