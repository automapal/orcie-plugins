// google-chat against a fake Google: a person in a space sends the pairing code, Google's signed event pairs the space, later
// messages are delivered to Orcie, the agent's answer is posted back into the same Google thread with a token Orcie got for the
// app, and revoking the binding unbinds it. Text only; files are in files.test.mjs. Run: npm test
//
// The harness plays Orcie's side; it comes from the SDK in an Orcie checkout (ORCIE_DIR, see tools/check-all.mjs). The plugin runs
// on the SDK copy in sdk.js. Google's event signer is the harness's key set (`h.jwks`, d1662 §14.2), and `oauth.token` is answered
// with tokens the fake Chat API below accepts; signing in with CHAT_KEY and caching the token are core's part (§14.3), tested in
// Orcie. [automapal-orcie-frontend]
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const here = resolve(import.meta.dirname, "..");
const orcieDir = resolve(process.env.ORCIE_DIR ?? join(here, "..", "..", "..", "orcie"));
const { pluginHarness, validateManifest } = await import(pathToFileURL(join(orcieDir, "packages", "plugin-sdk", "dist", "index.js")).href);
const plugin = createRequire(import.meta.url)("../main.js");
const manifest = JSON.parse(readFileSync(join(here, "orcie-plugin.json"), "utf8"));

const T0 = Date.UTC(2026, 11, 29, 12, 0, 0);
const PROJECT = "123456789012";
const OTHER_PROJECT = "999999999999";
const SCOPE = "https://www.googleapis.com/auth/chat.bot";
const entry = manifest.ports.channels[0];
const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

// The app's service account key, as the owner pastes it into CHAT_KEY (§14.1). Only Orcie reads it; the plugin must never see it.
// A throwaway key made at test time, so no key file or PEM is committed (tools/test/merge-side.test.mjs).
const appKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
const CHAT_KEY = JSON.stringify({ clientId: "orcie-bot@acme-chat.iam.gserviceaccount.com", privateKey: appKey, keyId: "sa1" });

/** A made-up Google: the Chat events (signed with the harness's key set) and the Chat API's messages.create. */
function fakeGoogle(jwks) {
  const tokens = new Map(); // access token -> expiry
  const sent = [];
  const ids = new Set();
  let chatAnswer = 200;
  let nextThread = 1;
  return {
    sent,
    chatAnswerWith(status) { chatAnswer = status; },
    /** An access token for the Chat API, as Google's token endpoint hands one to Orcie. */
    issue(now) {
      const accessToken = `ya29.${randomBytes(12).toString("base64url")}`;
      tokens.set(accessToken, now + 3600_000);
      return { accessToken, expiresAt: now + 3600_000 };
    },
    /** A JWT as Google Chat signs it, for project `aud`. */
    jwt(claims = {}, o) { return jwks.sign({ aud: PROJECT, ...claims }, o); },
    /** The hook call Google makes for one event. `message` and `space` merge into a plain text message in space AAA. */
    event({ type = "MESSAGE", message = {}, space = {}, user = {}, auth } = {}) {
      const u = { name: "users/111", displayName: "Ana", type: "HUMAN", ...user };
      const body = JSON.stringify({
        type, eventTime: new Date(T0).toISOString(),
        space: { name: "spaces/AAA", type: "ROOM", spaceType: "SPACE", displayName: "Acme support", ...space },
        user: u,
        message: { name: "spaces/AAA/messages/m1", text: "hi", sender: u, thread: { name: "spaces/AAA/threads/t1" }, ...message },
      });
      const authorization = auth === undefined ? `Bearer ${this.jwt()}` : auth;
      return { headers: { ...(authorization !== null ? { Authorization: authorization } : {}), "Content-Type": "application/json" }, body };
    },
    /** chat.googleapis.com: POST /v1/{space}/messages, under a token Orcie got for the app. */
    fetch(req, now) {
      const url = new URL(req.url);
      const m = url.pathname.match(/^\/v1\/(spaces\/[^/]+)\/messages$/);
      if (url.host !== "chat.googleapis.com" || req.method !== "POST" || m === null) return { status: 404, headers: {}, body: "" };
      const token = (req.headers?.authorization ?? "").replace(/^Bearer /, "");
      if (!(tokens.get(token) > now)) return { status: 401, headers: {}, body: "" };
      if (chatAnswer !== 200) return { status: chatAnswer, headers: {}, body: "" };
      const messageId = url.searchParams.get("messageId");
      if (messageId !== null && ids.has(messageId)) return { status: 409, headers: {}, body: "" };
      if (messageId !== null) ids.add(messageId);
      const body = JSON.parse(req.body);
      const thread = body.thread?.name ?? `${m[1]}/threads/new${nextThread++}`;
      sent.push({ space: m[1], thread, text: body.text, option: url.searchParams.get("messageReplyOption"), messageId });
      return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `${m[1]}/messages/out${sent.length}`, thread: { name: thread } }) };
    },
  };
}

async function started({ slots } = {}) {
  let now = T0;
  const clock = () => now;
  let google;
  let refusal = null; // set to a code to have oauth.token refuse, as core does
  const h = pluginHarness(plugin, {
    pluginId: "google-chat", grants: { ports: manifest.ports, net: manifest.net }, now: clock,
    fetch: (req) => google.fetch(req, now),
    // `slots`: the key slots filled for the install and binding; core answers no_secret for an empty one (plugin-oauth.ts).
    oauth: (p) => (refusal !== null ? { error: { code: refusal } } : slots !== undefined && !slots.includes(p.slot) ? { error: { code: "no_secret" } } : google.issue(now)),
  });
  google = fakeGoogle(h.jwks);
  await h.start();
  /** Google's hook call on binding `b`'s URL. */
  const send = (b, ev) => h.channelHook(b.hookKey, ev);
  return { h, google, send, tokenRefuses(code) { refusal = code; } };
}

/** Start a binding, as the owner would, and pair space AAA by mentioning the app with its code there. */
async function paired(t, { project = PROJECT, space = {} } = {}) {
  const code = t.h.pairingCode("spaces", { secrets: { CHAT_AUD: project, CHAT_KEY } });
  const pending = t.h.bindings.find((b) => b.code === code);
  const auth = `Bearer ${t.google.jwt({ aud: project })}`;
  const res = await t.send(pending, t.google.event({
    auth, space,
    message: { name: `${space.name ?? "spaces/AAA"}/messages/m0`, text: `@Orcie ${code}`, argumentText: ` ${code}`, thread: { name: `${space.name ?? "spaces/AAA"}/threads/t0` } },
  }));
  assert.deepEqual(res, { status: 200, body: "{}" });
  const b = t.h.bindings.find((x) => x.bindingRef === pending.bindingRef);
  assert.equal(b.state, "on");
  return b;
}

/** An annotation as Google sends it for a mention of `name` at `startIndex`, `length` characters long. */
const mentionAt = (startIndex, length, type = "BOT", name = "users/app") =>
  ({ type: "USER_MENTION", startIndex, length, userMention: { user: { name, type }, type: "MENTION" } });
// "@Orcie" at the start of the text.
const mentioned = { annotations: [mentionAt(0, 6)] };

test("the manifest passes the install check", () => {
  const r = validateManifest(manifest);
  assert.ok(r.ok, JSON.stringify(r.errors ?? r));
});

test("the manifest asks for what §14 needs and nothing more", () => {
  assert.deepEqual(entry.jwt, { issuer: "chat@system.gserviceaccount.com", jwksUrl: "https://www.googleapis.com/service_accounts/v1/jwk/chat@system.gserviceaccount.com" });
  assert.deepEqual(entry.secrets.map((s) => [s.name, s.audience === true, s.key ?? null, s.hosts ?? null]), [["CHAT_AUD", true, null, null], ["CHAT_KEY", false, "rs256", null]]);
  assert.deepEqual(manifest.oauth.scopes, [SCOPE]);
  assert.deepEqual(manifest.net, ["chat.googleapis.com"], "core fetches the key set and the token; the plugin only talks to the Chat API");
});

test("it registers the hook and the channel", async () => {
  const { h } = await started();
  assert.deepEqual(h.registered.filter((r) => r.port === "channels"), [{ port: "channels", id: "spaces" }]);
});

test("mentioning the app with the pairing code in a space pairs it, under the project as tenant", async () => {
  const t = await started();
  const b = await paired(t);
  assert.deepEqual([b.tenant, b.group, b.groupLabel], [PROJECT, "spaces/AAA", "Acme support"]);
  assert.deepEqual(t.h.verifies.map((v) => [v.slot, v.result]), [["CHAT_AUD", { ok: true }]]);
  assert.equal(t.h.deliveries.length, 0, "the code is not a message for the agent");
});

test("a wrong pairing code is refused and logged, and Google gets a 200", async () => {
  const t = await started();
  const code = t.h.pairingCode("spaces", { secrets: { CHAT_AUD: PROJECT, CHAT_KEY } });
  const b = t.h.bindings.find((x) => x.code === code);
  const wrong = code.slice(0, -1) + (code.endsWith("A") ? "B" : "A");
  const res = await t.send(b, t.google.event({ message: { text: `@Orcie ${wrong}` } }));
  assert.equal(res.status, 200);
  assert.equal(b.state, "pairing");
  assert.deepEqual(t.h.logs.map((l) => l.text), ["pairing refused: bad_code"]);
});

test("a message in the space is delivered: the text without the app mention, the sender, and whether the app was mentioned", async () => {
  const t = await started();
  const b = await paired(t);
  assert.deepEqual(await t.send(b, t.google.event({ message: { text: "@Orcie where is order 42?", argumentText: " where is order 42?", ...mentioned } })), { status: 200, body: "{}" });
  await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m2", text: "and 43", thread: { name: "spaces/AAA/threads/t2" } } }));
  assert.deepEqual(t.h.deliveries.map((d) => [d.tenant, d.group, d.message, d.sender, d.text, d.mention]), [
    [PROJECT, "spaces/AAA", "spaces/AAA/messages/m1", { id: "users/111", name: "Ana" }, "where is order 42?", true],
    [PROJECT, "spaces/AAA", "spaces/AAA/messages/m2", { id: "users/111", name: "Ana" }, "and 43", false],
  ]);
});

test("only the app's own leading mention is taken off; the rest of the text goes to Orcie as typed (d1662 §15.3)", async () => {
  const t = await started();
  const b = await paired(t);
  const cases = [
    // [text, annotations, delivered text]
    ["@Orcie @Ann hi", [mentionAt(0, 6), mentionAt(7, 4, "HUMAN", "users/222")], "@Ann hi"],
    ["@Orcie Ann, hi", [mentionAt(0, 6)], "Ann, hi"],
    ["  @Orcie   Hello, there  ", [mentionAt(2, 6)], "Hello, there  "],
    ["@Orcie @Ann @Bo hi", [mentionAt(0, 6), mentionAt(7, 4, "HUMAN", "users/222"), mentionAt(12, 3, "HUMAN", "users/333")], "@Ann @Bo hi"],
    ["Ann, hi", [], "Ann, hi"],
    ["@Ann hi", [mentionAt(0, 4, "HUMAN", "users/222")], "@Ann hi"],
    ["ask @Orcie later", [mentionAt(4, 6)], "ask @Orcie later"],
    ["@Ann @Orcie hi", [mentionAt(0, 4, "HUMAN", "users/222"), mentionAt(5, 6)], "@Ann @Orcie hi"],
  ];
  let n = 10;
  for (const [text, annotations] of cases) {
    n += 1;
    await t.send(b, t.google.event({ message: { name: `spaces/AAA/messages/m${n}`, text, annotations, thread: { name: `spaces/AAA/threads/t${n}` } } }));
  }
  assert.deepEqual(t.h.deliveries.map((d) => d.text), cases.map((c) => c[2]));
});

test("a reply in a Google thread joins that thread's Orcie thread; a new message starts a new one", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m1", thread: { name: "spaces/AAA/threads/t1" } } }));
  await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m2", text: "more", thread: { name: "spaces/AAA/threads/t1" }, threadReply: true } }));
  await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m3", text: "other", thread: { name: "spaces/AAA/threads/t3" } } }));
  const [d1, d2, d3] = t.h.deliveries;
  assert.equal(d2.thread, d1.thread);
  assert.notEqual(d3.thread, d1.thread);
});

test("Google sending the same message twice is one delivery", async () => {
  const t = await started();
  const b = await paired(t);
  const ev = t.google.event();
  await t.send(b, ev);
  assert.equal((await t.send(b, ev)).status, 200);
  assert.equal(t.h.deliveries.length, 1);
});

test("the agent's answer goes into the same Google thread, once, with a token Orcie got for the app", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m1", thread: { name: "spaces/AAA/threads/t1" } } }));
  await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m2", text: "more", thread: { name: "spaces/AAA/threads/t1" }, threadReply: true } }));
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "Looking now." }), { ok: true });
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "Found it." }), { ok: true });
  assert.deepEqual(t.google.sent.map((s) => [s.space, s.thread, s.text, s.option]), [
    ["spaces/AAA", "spaces/AAA/threads/t1", "Looking now.", "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD"],
    ["spaces/AAA", "spaces/AAA/threads/t1", "Found it.", "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD"],
  ]);
  assert.ok(t.google.sent.every((s) => /^client-[0-9a-f]{56}$/.test(s.messageId)));
  assert.deepEqual(t.h.oauthCalls, [{ slot: "CHAT_KEY", scope: SCOPE }, { slot: "CHAT_KEY", scope: SCOPE }]);
});

test("a retried reply (same key) is posted once", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  const thread = t.h.deliveries[0].thread;
  const again = { bindingRef: b.bindingRef, group: b.group, replyTo: "spaces/AAA/messages/m1", threadRef: thread, text: "once", key: "7" };
  assert.deepEqual(await t.h.call("channel.reply", again), { ok: true });
  assert.deepEqual(await t.h.call("channel.reply", again), { ok: true });
  assert.equal(t.google.sent.length, 1);
});

test("the same key in two threads, or in two bindings, is two messages with different messageIds", async () => {
  const t = await started();
  const a = await paired(t);
  await t.send(a, t.google.event());
  await t.send(a, t.google.event({ message: { name: "spaces/AAA/messages/m2", thread: { name: "spaces/AAA/threads/t2" } } }));
  const [one, two] = t.h.deliveries.map((d) => d.thread);
  assert.notEqual(one, two);
  // Orcie's key is the post's seq, so each thread's first answer can carry the same one.
  for (const threadRef of [one, two]) {
    assert.deepEqual(await t.h.call("channel.reply", { bindingRef: a.bindingRef, group: a.group, threadRef, text: threadRef, key: "1" }), { ok: true });
  }
  // A second app in the same space, with the same thread ref and key.
  const b = await paired(t, { project: OTHER_PROJECT });
  assert.deepEqual(await t.h.call("channel.reply", { bindingRef: b.bindingRef, group: b.group, threadRef: one, text: "other app", key: "1" }), { ok: true });
  assert.deepEqual(t.google.sent.map((m) => m.text), [one, two, "other app"]);
  assert.deepEqual(t.google.sent.slice(0, 2).map((m) => m.thread), ["spaces/AAA/threads/t1", "spaces/AAA/threads/t2"]);
  assert.equal(new Set(t.google.sent.map((m) => m.messageId)).size, 3);
});

test("the service account key never reaches the plugin, and neither does the audience check", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  await t.h.reply(b.bindingRef, { text: "ok" });
  const seen = JSON.stringify(t.h.toPlugin) + JSON.stringify(t.h.fetches);
  assert.ok(t.google.sent.length === 1 && !seen.includes("PRIVATE KEY") && !seen.includes(appKey.split("\n")[1]) && !seen.includes("sa1"));
});

test("direct messages, other event types and messages from bots are acknowledged and not delivered", async () => {
  const t = await started();
  const b = await paired(t);
  const quiet = [
    t.google.event({ space: { type: "DM", spaceType: "DIRECT_MESSAGE" } }),
    t.google.event({ space: { singleUserBotDm: true } }),
    t.google.event({ type: "ADDED_TO_SPACE" }),
    t.google.event({ type: "CARD_CLICKED" }),
    t.google.event({ user: { type: "BOT" } }),
  ];
  for (const ev of quiet) assert.deepEqual(await t.send(b, ev), { status: 200, body: "{}" });
  assert.equal(t.h.deliveries.length, 0);
  // An older event with only `type: ROOM` is a space.
  await t.send(b, t.google.event({ space: { spaceType: undefined, type: "ROOM" } }));
  assert.equal(t.h.deliveries.length, 1);
});

test("a token Orcie doesn't accept is a 401 and nothing is delivered", async () => {
  const t = await started();
  const b = await paired(t);
  const g = t.google;
  const s = Math.floor(T0 / 1000);
  const good = g.jwt().split(".");
  const cases = {
    no_header: g.event({ auth: null }),
    not_bearer: g.event({ auth: `Basic ${g.jwt()}` }),
    tampered: g.event({ auth: `Bearer ${good[0]}.${b64({ ...JSON.parse(Buffer.from(good[1], "base64url")), aud: OTHER_PROJECT })}.${good[2]}` }),
    alg_none: g.event({ auth: `Bearer ${g.jwt({}, { alg: "none" })}` }),
    alg_hs256: g.event({ auth: `Bearer ${g.jwt({}, { alg: "HS256" })}` }),
    unknown_kid: g.event({ auth: `Bearer ${g.jwt({}, { kid: "nope" })}` }),
    wrong_iss: g.event({ auth: `Bearer ${g.jwt({ iss: "someone@example.com" })}` }),
    other_bot: g.event({ auth: `Bearer ${g.jwt({ aud: OTHER_PROJECT })}` }),
    expired: g.event({ auth: `Bearer ${g.jwt({ iat: s - 7200, exp: s - 3600 })}` }),
    future: g.event({ auth: `Bearer ${g.jwt({ iat: s + 3600, nbf: s + 3600 })}` }),
  };
  for (const [name, ev] of Object.entries(cases)) assert.equal((await t.send(b, ev)).status, 401, name);
  assert.deepEqual(t.h.verifies.slice(1).map((v) => v.result.code), ["no_header", "bad_signature", "bad_signature", "bad_signature", "bad_signature", "bad_signature", "bad_signature", "bad_signature", "stale", "stale"]);
  assert.equal(t.h.deliveries.length, 0);
});

test("after Google rotates its key an old token is a 401, and a new one is delivered; no key set is a 401 too", async () => {
  const t = await started();
  const b = await paired(t);
  const old = t.google.event();
  t.h.jwks.rotate();
  assert.equal((await t.send(b, old)).status, 401);
  t.h.jwks.fail();
  assert.equal((await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m2" } }))).status, 401);
  t.h.jwks.fail(false);
  assert.equal((await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m3" } }))).status, 200);
  assert.deepEqual(t.h.verifies.slice(1).map((v) => v.result.code ?? "ok"), ["bad_signature", "no_keys", "ok"]);
  assert.deepEqual(t.h.deliveries.map((d) => d.message), ["spaces/AAA/messages/m3"]);
});

test("one app's token can't deliver to another app's binding in the same space", async () => {
  const t = await started();
  const a = await paired(t);
  const b = await paired(t, { project: OTHER_PROJECT, space: { name: "spaces/BBB" } });
  assert.equal((await t.send(b, t.google.event({ space: { name: "spaces/BBB" }, message: { name: "spaces/BBB/messages/m1", thread: { name: "spaces/BBB/threads/t1" } } }))).status, 401);
  assert.equal((await t.send(a, t.google.event())).status, 200);
  assert.deepEqual(t.h.deliveries.map((d) => d.bindingRef), [a.bindingRef]);
});

test("a call on the plain hook URL, not a binding's, is a 404", async () => {
  const t = await started();
  assert.deepEqual(await t.h.hook("events", t.google.event()), { status: 404 });
});

test("a blocked sender is refused by Orcie and logged; Google gets a 200", async () => {
  const t = await started();
  const b = await paired(t);
  b.block.push("users/111");
  assert.equal((await t.send(b, t.google.event())).status, 200);
  assert.deepEqual(t.h.logs.map((l) => l.text), ["delivery refused: sender_blocked"]);
});

test("token and Chat API errors come back to Orcie as rate_limited or vendor_error", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  for (const [refused, code] of [["token_refused", "vendor_error"], ["no_secret", "vendor_error"], ["rate_limited", "rate_limited"]]) {
    t.tokenRefuses(refused);
    assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { error: { code } }, refused);
  }
  t.tokenRefuses(null);
  t.google.chatAnswerWith(429);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { error: { code: "rate_limited" } });
  t.google.chatAnswerWith(500);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { error: { code: "vendor_error" } });
  t.google.chatAnswerWith(200);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { ok: true });
  assert.equal(t.google.sent.length, 1);
});

test("revoking the binding unbinds the space; a later reply is dropped and Google's events no longer arrive", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  assert.equal(t.h.kv.get(`space:${b.bindingRef}`), "spaces/AAA");
  assert.deepEqual(await t.h.revoke(b.bindingRef), { ok: true });
  assert.equal(t.h.kv.has(`space:${b.bindingRef}`), false);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "late" }), { dropped: "revoked" });
  assert.deepEqual(await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m9" } })), { status: 404 });
});

// d2038 §6 (Q161) [automapal-orcie-be]: the install form's settings, the channel's cloud, and the reply's transport seam.
const { cloudTransport } = plugin;

test("the install form asks for the mode, and the project number and key only in own mode (d2038 §6.2)", () => {
  assert.equal(entry.cloud, "google");
  assert.deepEqual(manifest.secrets.map((s) => [s.name, s.key ?? null]), [["BOT_KEY", "rs256"]]);
  const [mode, audience, key] = manifest.settings;
  assert.deepEqual([mode.id, mode.type, mode.options.map((o) => [o.value, o.needs ?? null, typeof o.notice === "string"])], ["mode", "choice", [["cloud", "cloud", true], ["own", null, false]]]);
  assert.deepEqual([audience.type, audience.when, key.type, key.slot, key.when], ["audience", { mode: "own" }, "secret", "BOT_KEY", { mode: "own" }]);
  // The cloud option is only good with a channel the cloud serves; without it the install check refuses the manifest.
  const noCloud = structuredClone(manifest);
  delete noCloud.ports.channels[0].cloud;
  assert.equal(validateManifest(noCloud).ok, false);
});

test("own mode is the §14 path as before: a reply with mode own, or none, posts with the binding's CHAT_KEY", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  const threadRef = t.h.deliveries[0].thread;
  for (const [key, mode] of [["1", undefined], ["2", "own"]]) {
    const r = { bindingRef: b.bindingRef, group: b.group, threadRef, text: `reply ${key}`, key, ...(mode !== undefined ? { mode } : {}) };
    assert.deepEqual(await t.h.call("channel.reply", r), { ok: true });
  }
  assert.deepEqual(t.google.sent.map((s) => [s.thread, s.text]), [["spaces/AAA/threads/t1", "reply 1"], ["spaces/AAA/threads/t1", "reply 2"]]);
  assert.deepEqual(t.h.oauthCalls, [{ slot: "CHAT_KEY", scope: SCOPE }, { slot: "CHAT_KEY", scope: SCOPE }]);
});

test("a binding with no CHAT_KEY of its own posts with the install form's BOT_KEY; with neither it's vendor_error", async () => {
  const t = await started({ slots: ["BOT_KEY"] });
  const b = await paired(t);
  await t.send(b, t.google.event());
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "from the form's key" }), { ok: true });
  assert.deepEqual(t.google.sent.map((s) => s.text), ["from the form's key"]);
  assert.deepEqual(t.h.oauthCalls, [{ slot: "CHAT_KEY", scope: SCOPE }, { slot: "BOT_KEY", scope: SCOPE }]);
  const none = await started({ slots: [] });
  const c = await paired(none);
  await none.send(c, none.google.event());
  assert.deepEqual(await none.h.reply(c.bindingRef, { text: "x" }), { error: { code: "vendor_error" } });
  assert.deepEqual(none.h.oauthCalls.map((o) => o.slot), ["CHAT_KEY", "BOT_KEY"]);
  assert.equal(none.google.sent.length, 0);
});

test("cloud.call missing is vendor_error; a reply with mode cloud goes through cloud.call, never Google or a key", async () => {
  await assert.rejects(cloudTransport({}).call({ method: "POST", path: "spaces/AAA/messages" }), (err) => err.code === "vendor_error" && err.data.message === "this Orcie has no cloud.call");
  // [automapal-orcie-be-3] The SDK passes the reply's mode now (orcie#2076). The harness's cloud.call answers not_shared here.
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  const r = { bindingRef: b.bindingRef, group: b.group, threadRef: t.h.deliveries[0].thread, text: "x", key: "1", mode: "cloud" };
  assert.deepEqual(await t.h.call("channel.reply", r), { error: { code: "vendor_error" } });
  assert.deepEqual(t.h.cloudCalls.map((c) => [c.method, c.path]), [["POST", "spaces/AAA/messages"]]);
  assert.deepEqual([t.google.sent.length, t.h.oauthCalls], [0, []]);
});

test("cloud mode makes Google's calls through cloud.call (the path under the space and the query); a file goes up by its fileRef", async () => {
  const calls = [];
  const orcie = { cloud: { call: async (req) => { calls.push(req); return { status: 200, headers: {}, body: "{}" }; } } };
  const send = cloudTransport(orcie);
  assert.equal((await send.call({ method: "POST", path: "spaces/AAA/messages", query: { messageId: "client-1" }, body: "{}" })).status, 200);
  // [automapal-orcie-be-4] Q164: the fileRef, never bytes; a content type with parameters (or none) becomes one the cloud takes.
  await send.upload("spaces/AAA", { name: "a.txt", fileRef: "fr_1", contentType: "text/plain; charset=utf-8" });
  await send.upload("spaces/AAA", { name: "b", fileRef: "fr_2" });
  assert.deepEqual(calls, [
    { method: "POST", path: "spaces/AAA/messages", query: { messageId: "client-1" }, body: "{}" },
    { method: "POST", path: "spaces/AAA/attachments:upload", body: JSON.stringify({ filename: "a.txt" }), upload: { content_type: "text/plain", fileRef: "fr_1" } },
    { method: "POST", path: "spaces/AAA/attachments:upload", body: JSON.stringify({ filename: "b" }), upload: { content_type: "application/octet-stream", fileRef: "fr_2" } },
  ]);
  assert.ok(!JSON.stringify(calls).includes("authorization"), "the cloud holds the shared app's token, not the plugin");
});

test("a cloud.call refusal is rate_limited or vendor_error to Orcie", async () => {
  for (const [code, want] of [["rate_limited", "rate_limited"], ["path_not_allowed", "vendor_error"], ["not_shared", "vendor_error"], [undefined, "vendor_error"]]) {
    const send = cloudTransport({ cloud: { call: async () => ({ error: code !== undefined ? { code } : {} }) } });
    await assert.rejects(send.call({ method: "POST", path: "spaces/AAA/messages" }), (err) => err.code === want && err.data.message === `cloud.call refused: ${code}`, String(code));
  }
});
