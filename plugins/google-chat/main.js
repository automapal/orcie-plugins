// google-chat [automapal-orcie-frontend]: a Google Chat app as an Orcie chat channel (docs/design/d1662-chat-channels.md in the
// Orcie repo, §3 and the §14 addendum). The owner binds a Chat space to an agent; people in the space talk to the agent, and its
// answers go back to the same thread. Spaces and text only: direct messages, cards, slash commands and attachments are left out.
//
//   1. The owner makes a Chat app (HTTP endpoint, audience "project number") and, in Orcie, starts a binding: it shows a pairing
//      code and a hook URL, and asks for the project number (CHAT_AUD) and the app's service account key (CHAT_KEY). The owner
//      puts the hook URL in the app's settings, adds the app to a space, and sends "@App orcie-XXXXXXXX" there.
//   2. Google posts each event to the binding's `events` hook with "Authorization: Bearer <JWT>". Orcie checks the JWT itself
//      (`hook.verify` scheme jwt-rs256: Google's keys from the manifest's jwksUrl, iss, and aud = this binding's CHAT_AUD), so the
//      plugin holds no key and no verifier. The pairing code goes to `channel.pair`; later messages go to `channel.deliver`.
//   3. The agent's answer arrives as `channel.reply`. The plugin asks Orcie for a Chat API token (`oauth.token`: Orcie signs in
//      with CHAT_KEY, which the plugin never sees) and posts the text into the Google thread the message came from.
//   4. When the owner revokes the binding, `channel.unbound` arrives and the plugin forgets the space.
//
// Tenant: the JWT's `aud`, i.e. the Cloud project number. The plugin only decodes it, after Orcie has verified the token, so two
// Chat apps in one space are two bindings, not a clash.
"use strict";
const { createHash } = require("node:crypto");
const { definePlugin, PluginError, findPairingCode } = require("./sdk.js");

const API = "https://chat.googleapis.com/v1";
const CHANNEL = "spaces";
const SCOPE = "https://www.googleapis.com/auth/chat.bot";
const JWT = { type: "jwt-rs256", header: "authorization", prefix: "Bearer " };
// Vendor ids Orcie takes: printable ASCII, at most 128 characters (d1662 §3.2).
const VENDOR_ID = /^[\x21-\x7e]{1,128}$/;
const SPACE_NAME = /^spaces\/[A-Za-z0-9_-]{1,100}$/;

const spaceKey = (bindingRef) => `space:${bindingRef}`;
// Google thread name -> the message that started it, so a reply in that thread joins the same Orcie thread.
const rootKey = (bindingRef, gthread) => `root:${bindingRef}:${gthread}`;
// Orcie thread -> Google thread name, so the agent's answer goes back to the same Google thread.
const gthreadKey = (bindingRef, threadRef) => `gthread:${bindingRef}:${threadRef}`;

const str = (v) => typeof v === "string" && v !== "";
const id = (v) => typeof v === "string" && VENDOR_ID.test(v);

/** The `aud` of a JWT Orcie has already verified; decoded only, never trusted before that. */
function audOf(authorization) {
  const parts = typeof authorization === "string" ? authorization.replace(/^Bearer /, "").split(".") : [];
  if (parts.length !== 3) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const aud = Array.isArray(claims.aud) ? claims.aud[0] : claims.aud;
    return id(aud) ? aud : undefined;
  } catch {
    return undefined;
  }
}

/** A space, not a direct message: SPACE and GROUP_CHAT, or the older type ROOM. */
const isSpace = (s) => s.singleUserBotDm !== true && (s.spaceType !== undefined ? s.spaceType === "SPACE" || s.spaceType === "GROUP_CHAT" : s.type === "ROOM");

/** A text message posted in a space, or null for anything else (added to or removed from a space, card clicks, DMs...). */
function readEvent(body) {
  let e;
  try { e = JSON.parse(body); } catch { return null; }
  if (e === null || typeof e !== "object" || e.type !== "MESSAGE") return null;
  const s = e.space;
  const m = e.message;
  if (s === null || typeof s !== "object" || !id(s.name) || !SPACE_NAME.test(s.name) || !isSpace(s)) return null;
  if (m === null || typeof m !== "object" || !id(m.name) || !id(m.thread?.name)) return null;
  const user = e.user ?? m.sender;
  if (!id(user?.name) || user.type === "BOT") return null;
  // argumentText is the text without the "@App" mention; text is the whole message.
  const text = typeof m.argumentText === "string" && m.argumentText.trim() !== "" ? m.argumentText.trim() : typeof m.text === "string" ? m.text : "";
  const mention = (m.annotations ?? []).some((a) => a?.type === "USER_MENTION" && a.userMention?.user?.type === "BOT");
  return { space: s, message: m, user, text, mention };
}

/** The Chat API's Authorization value, from Orcie: the plugin never holds CHAT_KEY. */
async function bearer(orcie) {
  // orcie.oauth.bearer is the SDK helper orcie#1795 slice (c) adds; until then, the raw call.
  if (typeof orcie.oauth?.bearer === "function") return orcie.oauth.bearer({ slot: "CHAT_KEY", scope: SCOPE });
  let res;
  try {
    res = await orcie.oauth.token({ slot: "CHAT_KEY", scope: SCOPE });
  } catch (err) {
    if (err instanceof PluginError) {
      // rate_limited is worth a retry; anything else (no_secret, token_refused, bad_key...) is the key or Google's token endpoint.
      throw new PluginError(err.code === "rate_limited" ? "rate_limited" : "vendor_error", { message: `no Chat API token: ${err.code}` });
    }
    throw err;
  }
  if (!str(res?.accessToken)) throw new PluginError("vendor_error", { message: "no Chat API token" });
  return `Bearer ${res.accessToken}`;
}

const plugin = definePlugin({
  hooks: {
    async events(req, orcie) {
      // A channel's hook is reached only through a binding's own URL, so these are always set; a direct call is a 404 in Orcie.
      if (req.bindingRef === undefined || req.requestId === undefined) return { status: 404 };
      const check = await orcie.hook.verify({ requestId: req.requestId, scheme: JWT, slot: "CHAT_AUD" });
      if (!check.ok) return { status: 401 };
      const tenant = audOf(req.headers.authorization);
      if (tenant === undefined) return { status: 401 };
      // Google reads a JSON body as a synchronous reply; {} is none. The answer comes later through the Chat API.
      const ack = { status: 200, body: "{}" };
      const e = readEvent(req.body);
      if (e === null) return ack;
      const { space, message, user } = e;
      const groupLabel = str(space.displayName) ? { groupLabel: space.displayName.slice(0, 80) } : {};
      const code = findPairingCode(e.text);
      if (code !== undefined) {
        try {
          await orcie.channel.pair({ channel: CHANNEL, code, tenant, group: space.name, ...groupLabel });
        } catch (err) {
          // bad_code, group_bound, pair_locked: Orcie shows the owner why. Answer 200 so Google doesn't send it again.
          if (err instanceof PluginError) { await orcie.log("info", `pairing refused: ${err.code}`); return ack; }
          throw err;
        }
        return ack;
      }
      const gthread = message.thread.name;
      // A message in an existing Google thread joins the Orcie thread its first message started; one Orcie hasn't seen starts one.
      const root = message.threadReply === true ? await orcie.kv.get(rootKey(req.bindingRef, gthread)) : null;
      let res;
      try {
        res = await orcie.channel.deliver({
          channel: CHANNEL, tenant, group: space.name, event: message.name, message: message.name,
          ...(root !== null ? { thread: root } : {}),
          sender: { id: user.name, name: str(user.displayName) ? user.displayName : user.name }, text: e.text, mention: e.mention,
          requestId: req.requestId,
        });
      } catch (err) {
        // A refusal (revoked, sender_blocked, too_long, empty...) is final: the same event won't do better on a retry.
        if (err instanceof PluginError) { await orcie.log("info", `delivery refused: ${err.code}`); return ack; }
        throw err;
      }
      if (root === null) await orcie.kv.put(rootKey(req.bindingRef, gthread), message.name);
      if (res.duplicate !== true) await orcie.kv.put(gthreadKey(req.bindingRef, res.thread), gthread);
      return ack;
    },
  },
  channels: {
    [CHANNEL]: {
      async onPair(binding, orcie) {
        await orcie.kv.put(spaceKey(binding.bindingRef), binding.group);
      },
      async onReply(msg, orcie) {
        if (!SPACE_NAME.test(msg.group)) throw new PluginError("vendor_error", { message: "not a Google Chat space" });
        const gthread = await orcie.kv.get(gthreadKey(msg.bindingRef, msg.threadRef));
        const authorization = await bearer(orcie);
        // messageId makes a retried reply one message: Google answers 409 for an id it already has. Orcie's key is the post's seq,
        // which repeats across threads, so the id hashes it with the binding and thread ("client-" + 56 hex, Google's 63 maximum).
        const messageId = `client-${createHash("sha256").update(`${msg.bindingRef}\n${msg.threadRef}\n${msg.key}`).digest("hex").slice(0, 56)}`;
        const query = `messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD&messageId=${messageId}`;
        const res = await orcie.fetch({
          url: `${API}/${msg.group}/messages?${query}`,
          method: "POST",
          headers: { authorization, "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify({ text: msg.text, ...(gthread !== null ? { thread: { name: gthread } } : {}) }),
        });
        if (res.status === 409) return; // already posted
        if (res.status === 429) throw new PluginError("rate_limited", { message: "Google Chat is rate limiting the app" });
        if (res.status < 200 || res.status > 299) throw new PluginError("vendor_error", { message: `Google Chat answered ${res.status}` });
      },
      async onUnbound({ bindingRef }, orcie) {
        // kv has no list call, so the root:/gthread: keys of this binding stay; they name Google ids only, nothing secret.
        await orcie.kv.delete(spaceKey(bindingRef));
      },
    },
  },
});

module.exports = plugin;
if (require.main === module) plugin.serve();
