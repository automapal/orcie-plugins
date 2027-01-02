// google-chat [automapal-orcie-frontend]: a Google Chat app as an Orcie chat channel (docs/design/d1662-chat-channels.md in the
// Orcie repo, §3 and the §14 addendum). The owner binds a Chat space to an agent; people in the space talk to the agent, and its
// answers go back to the same thread. Spaces, text and files (#1794): direct messages, cards, slash commands and Drive files are
// left out.
//
//   1. The owner makes a Chat app (HTTP endpoint, audience "project number") and, in Orcie, starts a binding: it shows a pairing
//      code and a hook URL, and asks for the project number (CHAT_AUD) and the app's service account key (CHAT_KEY). The owner
//      puts the hook URL in the app's settings, adds the app to a space, and sends "@App orcie-XXXXXXXX" there.
//   2. Google posts each event to the binding's `events` hook with "Authorization: Bearer <JWT>". Orcie checks the JWT itself
//      (`hook.verify` scheme jwt-rs256: Google's keys from the manifest's jwksUrl, iss, and aud = this binding's CHAT_AUD), so the
//      plugin holds no key and no verifier. The pairing code goes to `channel.pair`; later messages go to `channel.deliver`.
//   3. The agent's answer arrives as `channel.reply`. The plugin asks Orcie for a Chat API token (`oauth.token`: Orcie signs in
//      with CHAT_KEY, which the plugin never sees) and posts the text into the Google thread the message came from.
//   4. Files (d1794 §2-§6): a file someone uploads into the space is delivered as `files[]`, keyed by the attachment's name, and
//      fetched only when Orcie asks with `channel.file_get` (attachments.get, then the media download into Orcie's `saveTo` slot).
//      A binding in shared mode fetches it through `cloud.call` instead (step 6).
//      The agent's files arrive with `channel.reply`: each is uploaded (attachments.upload, from Orcie's `fileRef`), then one
//      message with the text and every uploaded file goes into the thread. In shared mode the upload is a `cloud.call` with
//      `upload.fileRef` (Q164, orcie#2087).
//   5. When the owner revokes the binding, `channel.unbound` arrives and the plugin forgets the space.
//   6. Shared mode (d2038 §6 [automapal-orcie-be]): the install form's `mode` setting picks the owner's own Chat app (steps 1-3)
//      or the Orcie app. A reply for a binding in the Orcie-app mode (`msg.mode === "cloud"` on channel.reply) keeps the same
//      guards and message body but goes through `cloud.call`, which the cloud makes with the shared app; the plugin then holds no
//      token at all. In own mode a binding without its own CHAT_KEY uses the install form's BOT_KEY. A file from a shared-mode
//      space (`mode: "cloud"` on channel.file_get, Q165 [automapal-orcie-be-3]) is the media download alone, `cloud.call` with
//      `media: true` and `saveTo`: the resource name comes from the event the plugin delivered, kept in kv, as core has no
//      binding to scope a cloud.call to inside file_get other than the slot's own.
//
// Tenant: the JWT's `aud`, i.e. the Cloud project number. The plugin only decodes it, after Orcie has verified the token, so two
// Chat apps in one space are two bindings, not a clash.
"use strict";
const { createHash } = require("node:crypto");
const { definePlugin, PluginError, findPairingCode } = require("./sdk.js");

const API = "https://chat.googleapis.com/v1";
const UPLOAD_API = "https://chat.googleapis.com/upload/v1";
const CHANNEL = "spaces";
const SCOPE = "https://www.googleapis.com/auth/chat.bot";
// Vendor ids Orcie takes: printable ASCII, at most 128 characters (d1662 §3.2).
const VENDOR_ID = /^[\x21-\x7e]{1,128}$/;
const SPACE_NAME = /^spaces\/[A-Za-z0-9_-]{1,100}$/;
// An attachment's name, which is the file's key in Orcie: spaces/S/messages/M/attachments/A. Message ids may hold dots (Google's
// own are "abc.def"), so ".." is refused on its own. Keys Orcie takes are at most 512 printable ASCII characters (d1794 §2).
const ATTACHMENT_NAME = /^spaces\/[A-Za-z0-9_-]{1,100}\/messages\/[A-Za-z0-9._-]{1,200}\/attachments\/[A-Za-z0-9._-]{1,200}$/;
const isAttachmentName = (v) => typeof v === "string" && v.length <= 512 && ATTACHMENT_NAME.test(v) && !v.includes("..");
// Files per message Orcie takes (FILE_LIMITS.attachmentsPerMessage).
const MAX_FILES = 10;

const spaceKey = (bindingRef) => `space:${bindingRef}`;
// Google thread name -> the message that started it, so a reply in that thread joins the same Orcie thread.
const rootKey = (bindingRef, gthread) => `root:${bindingRef}:${gthread}`;
// Orcie thread -> Google thread name, so the agent's answer goes back to the same Google thread.
const gthreadKey = (bindingRef, threadRef) => `gthread:${bindingRef}:${threadRef}`;
// Q165 [automapal-orcie-be-3]: a delivered file's key -> its media resource name, for a shared-mode file_get. An attachment name
// is up to 512 characters and a kv key at most 256 bytes, so the key is a hash. Deleted once the file is saved.
const mediaKey = (bindingRef, key) => `media:${createHash("sha256").update(`${bindingRef}\n${key}`).digest("hex").slice(0, 40)}`;
// The resource names the cloud puts in a `media/` path (its allow list), with no "." or ".." segment.
const RESOURCE = /^[A-Za-z0-9_.=+\/-]{1,512}$/;
const isResource = (v) => typeof v === "string" && RESOURCE.test(v) && !v.split("/").some((part) => part === "" || part === "." || part === "..");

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
  const annotations = Array.isArray(m.annotations) ? m.annotations : [];
  const mention = annotations.some((a) => a?.type === "USER_MENTION" && a.userMention?.user?.type === "BOT");
  const files = filesOf(m);
  // Orcie gets key, name and type; the resource name stays with the plugin (mediaKey).
  return { space: s, message: m, user, text: textOf(m, annotations), mention, files: files.map(({ resourceName, ...f }) => f), media: files };
}

/**
 * The text for Orcie (d1662 §15.3): the whole message with only the app's own mention taken off, i.e. the "@App" that starts it,
 * and the spaces after it. The rest goes as typed, so `@App @Ann hi` arrives as `@Ann hi` and `Ann, hi` as `Ann, hi`, and core
 * picks who wakes. Other people's and apps' mentions stay as their display text. argumentText is not used, as Google strips
 * every app's mention from it, not only this app's.
 */
function textOf(m, annotations) {
  const text = typeof m.text === "string" ? m.text : "";
  const lead = text.length - text.trimStart().length;
  const own = annotations.find((a) => a?.type === "USER_MENTION" && a.userMention?.user?.type === "BOT" && a.startIndex === lead);
  if (own === undefined || !Number.isInteger(own.length) || own.length < 1 || text[lead] !== "@") return text;
  return text.slice(lead + own.length).trimStart();
}

/** The files people uploaded into a message, as Orcie's files[]. Drive files have no media to download and are left out. */
function filesOf(m) {
  const out = [];
  for (const a of Array.isArray(m.attachment) ? m.attachment : []) {
    if (out.length === MAX_FILES) break;
    if (a === null || typeof a !== "object" || a.source === "DRIVE_FILE") continue;
    if (!isAttachmentName(a.name) || !a.name.startsWith(`${m.name}/attachments/`) || !str(a.attachmentDataRef?.resourceName)) continue;
    out.push({
      key: a.name,
      resourceName: a.attachmentDataRef.resourceName,
      name: str(a.contentName) ? a.contentName.slice(0, 255) : "attachment",
      ...(str(a.contentType) && a.contentType.length <= 255 ? { contentType: a.contentType } : {}),
    });
  }
  return out;
}

/** Google's answer as an error code: 404 not_found, 429 rate_limited, anything else not 2xx vendor_error; undefined for 2xx. */
function failure(res, notFound = "vendor_error") {
  if (res.status >= 200 && res.status <= 299) return undefined;
  return res.status === 404 ? notFound : res.status === 429 ? "rate_limited" : "vendor_error";
}

function json(res) {
  try { return JSON.parse(res.body); } catch { return undefined; }
}

/**
 * channel.file_get (the SDK's onFileGet): the file under `key` into Orcie's `saveRef` slot. The key must be an attachment of the
 * binding's own space; Orcie hands out only keys it was given, so anything else is refused before Google is asked.
 */
async function fileGet({ bindingRef, key, saveRef, mode }, orcie) {
  if (typeof bindingRef !== "string" || typeof saveRef !== "string" || !isAttachmentName(key)) throw new PluginError("bad_key");
  const space = await orcie.kv.get(spaceKey(bindingRef));
  if (typeof space !== "string" || !key.startsWith(`${space}/messages/`)) throw new PluginError("bad_key");
  if (mode === "cloud") await cloudFileGet(bindingRef, key, saveRef, orcie);
  else await ownFileGet(key, saveRef, orcie);
  await orcie.kv.delete(mediaKey(bindingRef, key));
}

/** Own mode: attachments.get with the app's token, then the media download into the slot. */
async function ownFileGet(key, saveRef, orcie) {
  const authorization = await bearer(orcie);
  // attachments.get gives the media resource name; the media download is the only call that takes it.
  const meta = await orcie.fetch({ url: `${API}/${key}`, method: "GET", headers: { authorization } });
  const metaFailed = failure(meta, "not_found");
  if (metaFailed !== undefined) throw new PluginError(metaFailed, { message: `attachments.get answered ${meta.status}` });
  const rn = json(meta)?.attachmentDataRef?.resourceName;
  if (!str(rn) || rn.split("/").some((part) => part === "." || part === "..")) throw new PluginError("vendor_error", { message: "no media resource name" });
  try {
    await orcie.channel.saveFile(saveRef, { url: `${API}/media/${encodeURIComponent(rn).replace(/%2F/g, "/")}?alt=media`, headers: { authorization } });
  } catch (err) {
    // saveFile throws fetch_failed with Google's status; the host's own refusals (save_used, too_large...) go back as they are.
    const status = err instanceof PluginError && err.code === "fetch_failed" ? err.data.status : undefined;
    if (typeof status !== "number") throw err;
    throw new PluginError(failure({ status }, "not_found"), { message: `media download answered ${status}` });
  }
}

/**
 * Shared mode (Q165 [automapal-orcie-be-3]): `cloud.call {GET media/<resource name>, media: true, saveTo}`, which core writes into
 * the slot and answers `{status, headers, size}`. attachments.get can't go through cloud.call here (core scopes it to the slot's
 * binding only for saveTo), so the resource name is the one the event gave. The path is the name as Google gave it: the cloud
 * adds alt=media and does the escaping.
 */
async function cloudFileGet(bindingRef, key, saveRef, orcie) {
  if (typeof orcie.cloud?.call !== "function") throw new PluginError("vendor_error", { message: "this Orcie has no cloud.call" });
  const rn = await orcie.kv.get(mediaKey(bindingRef, key));
  // Never delivered by this plugin, or a kv put that failed: there is nothing to download.
  if (rn === null || rn === undefined) throw new PluginError("not_found", { message: "no media resource name for this key" });
  if (!isResource(rn)) throw new PluginError("vendor_error", { message: "no media resource name" });
  const res = await orcie.cloud.call({ method: "GET", path: `media/${rn}`, media: true, saveTo: saveRef });
  if (res !== null && typeof res === "object" && "error" in res) {
    // The slot's own refusals go back as they are; rate_limited is worth a retry; anything else is the cloud's.
    const code = res.error?.code;
    throw new PluginError(["save_used", "too_large", "revoked", "rate_limited"].includes(code) ? code : "vendor_error", { message: `cloud.call refused: ${code}` });
  }
  const failed = failure({ status: res?.status }, "not_found");
  if (failed !== undefined) throw new PluginError(failed, { message: `media download answered ${res?.status}` });
}

/** One of the agent's files, uploaded into the space: Google's attachmentDataRef for messages.create. Throws PluginError. */
async function upload(group, file, send, orcie) {
  const res = await send.upload(group, file, orcie);
  const failed = failure(res);
  if (failed !== undefined) throw new PluginError(failed, { message: `attachments.upload answered ${res.status}` });
  const ref = json(res)?.attachmentDataRef;
  if (ref === null || typeof ref !== "object") throw new PluginError("vendor_error", { message: "no attachmentDataRef" });
  return ref;
}

/**
 * The Chat API's Authorization value, from Orcie: the plugin never holds CHAT_KEY. A binding with no key of its own (paired after
 * the owner filled the install form, d2038 §6.2) uses the install's BOT_KEY; one that has CHAT_KEY asks for nothing else.
 */
async function bearer(orcie) {
  try {
    try {
      return await orcie.oauth.bearer({ slot: "CHAT_KEY", scope: SCOPE });
    } catch (err) {
      if (!(err instanceof PluginError) || err.code !== "no_secret") throw err;
      return await orcie.oauth.bearer({ slot: "BOT_KEY", scope: SCOPE });
    }
  } catch (err) {
    if (err instanceof PluginError) {
      // rate_limited is worth a retry; anything else (no_secret, token_refused, bad_key...) is the key or Google's token endpoint.
      throw new PluginError(err.code === "rate_limited" ? "rate_limited" : "vendor_error", { message: `no Chat API token: ${err.code}` });
    }
    throw err;
  }
}

/**
 * The reply's transport (d2038 §6.1): the one thing that differs between the modes. Both take a call as Google's API names it
 * (method, a path under the space, a query) and answer `{status, body}`, so the guards and the message around them are shared.
 * Own mode is the §14 path as before: Orcie's token for the app's key, and `fetch`.
 */
async function ownTransport(orcie) {
  const authorization = await bearer(orcie);
  return {
    call: ({ method, path, query, body }) => orcie.fetch({
      url: `${API}/${path}${query !== undefined ? `?${new URLSearchParams(query)}` : ""}`,
      method,
      headers: { authorization, ...(body !== undefined ? { "content-type": "application/json; charset=utf-8" } : {}) },
      ...(body !== undefined ? { body } : {}),
    }),
    upload: (group, file) => orcie.fetch({
      url: `${UPLOAD_API}/${group}/attachments:upload?uploadType=multipart`,
      method: "POST",
      headers: { authorization },
      multipart: [{ name: "metadata", value: JSON.stringify({ filename: file.name }) }, orcie.channel.filePart("file", file)],
    }),
  };
}

/**
 * Shared mode: `cloud.call {method, path, query?, body?}` (orcie#2072). Core signs it and pins the binding's space; the cloud
 * checks the path against its allow list and makes the call with the shared app. A refusal (`{error:{code}}`) is rate_limited or
 * vendor_error to Orcie, like Google's own answers.
 *
 * Q164 (orcie#2087) [automapal-orcie-be-4]: an agent's file goes up as `cloud.call {POST <space>/attachments:upload, body:
 * {filename}, upload: {content_type, fileRef}}`. Core reads the reply's fileRef itself (the plugin never holds the bytes) and the
 * cloud sends the body as the upload's metadata. A file's own refusal (too_large, revoked, rate_limited) is kept for Orcie.
 */
const UPLOAD_CODES = ["rate_limited", "too_large", "revoked"];
/** A content type as the cloud takes it (`type/subtype`, no parameters), else application/octet-stream. */
function bareType(ct) {
  const t = typeof ct === "string" ? ct.split(";")[0].trim() : "";
  return /^[\w.+-]+\/[\w.+-]+$/.test(t) && t.length <= 200 ? t : "application/octet-stream";
}
function cloudTransport(orcie) {
  const cloud = typeof orcie.cloud?.call === "function" ? orcie.cloud : undefined;
  const call = async (req, kept = ["rate_limited"]) => {
    if (cloud === undefined) throw new PluginError("vendor_error", { message: "this Orcie has no cloud.call" });
    const res = await cloud.call(req);
    if (res !== null && typeof res === "object" && "error" in res) {
      const code = res.error?.code;
      throw new PluginError(kept.includes(code) ? code : "vendor_error", { message: `cloud.call refused: ${code}` });
    }
    return res;
  };
  return {
    call: ({ method, path, query, body }) => call({ method, path, ...(query !== undefined ? { query } : {}), ...(body !== undefined ? { body } : {}) }),
    upload: (group, file) => call({
      method: "POST", path: `${group}/attachments:upload`, body: JSON.stringify({ filename: file.name }),
      upload: { content_type: bareType(file.contentType), fileRef: file.fileRef },
    }, UPLOAD_CODES),
  };
}

const transport = (mode, orcie) => (mode === "cloud" ? cloudTransport(orcie) : ownTransport(orcie));

const plugin = definePlugin({
  hooks: {
    async events(req, orcie) {
      // A channel's hook is reached only through a binding's own URL, so these are always set; a direct call is a 404 in Orcie.
      if (req.bindingRef === undefined || req.requestId === undefined) return { status: 404 };
      const check = await orcie.hook.verifyJwt({ requestId: req.requestId, header: "authorization", prefix: "Bearer ", slot: "CHAT_AUD" });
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
      // Q165: each file's resource name, for a shared-mode file_get. Kept before delivering, as Orcie may ask for the file before
      // deliver answers. One that can't be kept (kv_full) is only logged: that file is then not_found in shared mode, and own mode
      // asks Google for the name anyway.
      for (const f of e.media) {
        if (!isResource(f.resourceName)) continue; // one the cloud would refuse: not_found in shared mode
        try {
          await orcie.kv.put(mediaKey(req.bindingRef, f.key), f.resourceName);
        } catch (err) {
          if (!(err instanceof PluginError)) throw err;
          await orcie.log("warn", `media name not kept: ${err.code}`);
        }
      }
      let res;
      try {
        res = await orcie.channel.deliver({
          channel: CHANNEL, tenant, group: space.name, event: message.name, message: message.name,
          ...(root !== null ? { thread: root } : {}),
          sender: { id: user.name, name: str(user.displayName) ? user.displayName : user.name }, text: e.text, mention: e.mention,
          requestId: req.requestId, files: e.files,
        });
      } catch (err) {
        // A refusal (revoked, sender_blocked, too_long, empty...) is final: the same event won't do better on a retry.
        if (err instanceof PluginError) {
          for (const f of e.media) await orcie.kv.delete(mediaKey(req.bindingRef, f.key));
          await orcie.log("info", `delivery refused: ${err.code}`);
          return ack;
        }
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
        const send = await transport(msg.mode, orcie);
        // The agent's files go up one by one; one that fails is reported on its own and the rest still go (d1794 §4). The results
        // go back to Orcie as onReply's `files`, one per file in msg.files order.
        const attachment = [];
        const results = [];
        for (const file of msg.files) {
          try {
            attachment.push({ attachmentDataRef: await upload(msg.group, file, send, orcie) });
            results.push({ ok: true });
          } catch (err) {
            if (!(err instanceof PluginError)) throw err;
            results.push({ error: err.code });
          }
        }
        const done = { files: results };
        // Only files, and none went up: there is nothing to post. Each file's error goes back to Orcie.
        if (msg.files.length > 0 && attachment.length === 0 && msg.text.trim() === "") return done;
        // messageId makes a retried reply one message: Google answers 409 for an id it already has. Orcie's key is the post's seq,
        // which repeats across threads, so the id hashes it with the binding and thread ("client-" + 56 hex, Google's 63 maximum).
        const messageId = `client-${createHash("sha256").update(`${msg.bindingRef}\n${msg.threadRef}\n${msg.key}`).digest("hex").slice(0, 56)}`;
        const res = await send.call({
          method: "POST",
          path: `${msg.group}/messages`,
          query: { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD", messageId },
          body: JSON.stringify({
            ...(msg.text !== "" ? { text: msg.text } : {}),
            ...(gthread !== null ? { thread: { name: gthread } } : {}),
            ...(attachment.length > 0 ? { attachment } : {}),
          }),
        });
        if (res.status === 409) return done; // already posted
        if (res.status === 429) throw new PluginError("rate_limited", { message: "Google Chat is rate limiting the app" });
        if (res.status < 200 || res.status > 299) throw new PluginError("vendor_error", { message: `Google Chat answered ${res.status}` });
        return done;
      },
      onFileGet: fileGet,
      async onUnbound({ bindingRef }, orcie) {
        // kv has no list call, so the root:/gthread:/media: keys of this binding stay; they name Google ids only, nothing secret.
        await orcie.kv.delete(spaceKey(bindingRef));
      },
    },
  },
});

module.exports = plugin;
// For the tests: the shared-mode reply transport and file download on their own, against a fake cloud.call.
module.exports.cloudTransport = cloudTransport;
module.exports.cloudFileGet = cloudFileGet;
if (require.main === module) plugin.serve();
