// google-chat against a fake Google: a person in a space sends the pairing code, Google's signed event pairs the space, later
// messages are delivered to Orcie, the agent's answer is posted back into the same Google thread with a token Orcie got for the
// app, and revoking the binding unbinds it. Spaces and text only. Run: npm test
//
// The harness plays Orcie's side; it comes from the SDK in an Orcie checkout (ORCIE_DIR, see tools/check-all.mjs). The plugin runs
// on the SDK copy in sdk.js. Two host calls this plugin needs are not in the harness yet: `hook.verify` scheme jwt-rs256 and
// `oauth.token` (d1662 §14, orcie#1795). `orcieFakes` below plays them the way §14.2 and §14.3 say core does, until #1795 slice (b)
// adds `harness.jwks` and slice (c) the fake token endpoint; then these tests move to those and the fakes go. [automapal-orcie-frontend]
import assert from "node:assert/strict";
import { createPublicKey, createSign, createVerify, generateKeyPairSync, randomBytes } from "node:crypto";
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
const rsa = () => generateKeyPairSync("rsa", { modulusLength: 2048 });

// The app's service account key, as the owner pastes it into CHAT_KEY (§14.1). Its private half must never reach the plugin.
const appKey = rsa();
const APP_PEM = appKey.privateKey.export({ type: "pkcs8", format: "pem" });
const CHAT_KEY = JSON.stringify({ clientId: "orcie-bot@acme-chat.iam.gserviceaccount.com", privateKey: APP_PEM, keyId: "sa1" });

/** A made-up Google: Chat's event signer with its key set, the OAuth token endpoint, and the Chat API's messages.create. */
function fakeGoogle() {
  const signer = rsa();
  const stranger = rsa();
  const jwks = { keys: [{ ...signer.publicKey.export({ format: "jwk" }), kid: "g1", alg: "RS256", use: "sig" }] };
  const tokens = new Map(); // access token -> expiry
  const sent = [];
  const ids = new Set();
  let chatAnswer = 200;
  let tokenAnswer = 200;
  let nextThread = 1;
  const sign = (header, claims, key) => {
    const head = `${b64(header)}.${b64(claims)}`;
    return `${head}.${createSign("RSA-SHA256").update(head).sign(key, "base64url")}`;
  };
  return {
    jwks, sent, tokens,
    tokenCalls: 0,
    chatAnswerWith(status) { chatAnswer = status; },
    tokenAnswerWith(status) { tokenAnswer = status; },
    /** A JWT as Google Chat signs it; `claims`, `header` and `key` override for the bad cases. */
    jwt({ claims = {}, header = {}, key = signer.privateKey, at = T0 } = {}) {
      const s = Math.floor(at / 1000);
      return sign({ alg: "RS256", kid: "g1", typ: "JWT", ...header }, { iss: "chat@system.gserviceaccount.com", aud: PROJECT, iat: s, exp: s + 3600, ...claims }, key);
    },
    strangerKey: stranger.privateKey,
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
    /** oauth2.googleapis.com/token: checks the signed assertion like Google does, and hands out an hour's token. */
    token(assertion, now) {
      this.tokenCalls++;
      const [h, c, sig] = assertion.split(".");
      const claims = JSON.parse(Buffer.from(c, "base64url"));
      const ok = createVerify("RSA-SHA256").update(`${h}.${c}`).verify(appKey.publicKey, sig, "base64url");
      const s = Math.floor(now / 1000);
      if (!ok || claims.aud !== manifest.oauth.tokenUrl || claims.scope !== SCOPE || claims.exp <= s) return { status: 400 };
      if (tokenAnswer !== 200) return { status: tokenAnswer };
      const accessToken = `ya29.${randomBytes(12).toString("base64url")}`;
      tokens.set(accessToken, now + 3600_000);
      return { status: 200, body: { access_token: accessToken, expires_in: 3600, token_type: "Bearer" } };
    },
    /** chat.googleapis.com: POST /v1/{space}/messages, under a token from the endpoint above. */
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

/**
 * The two #1795 host calls, played for the harness (see the top of the file). `answer` sees each plugin call first:
 * - `hook.verify` with jwt-rs256 runs the §14.2 checks against the fake key set and the request's binding's audience slot. Only
 *   the harness can mark a requestId verified for `channel.deliver`, so a token that checks out is handed on as a built-in
 *   `token` verify of the `x-harness-jwt` header, which `send()` below sets to the binding's audience. A bad token never gets there.
 * - `oauth.token` runs §14.3: the scope must be declared, the slot must be the binding's key slot, the cache keeps a token while it
 *   has more than 60 s left, and otherwise it signs an assertion with CHAT_KEY and posts it to the fake token endpoint.
 */
function orcieFakes(google, clock) {
  let h;
  const verifies = [];
  const oauth = [];
  const cache = new Map();
  const sent = (requestId) => h.toPlugin.find((m) => m.method === "hook.request" && m.params.requestId === requestId)?.params;
  /** The binding the plugin is handling now: the last hook.request or channel.reply the harness sent it (§14.3 scope). */
  const handling = () => h.toPlugin.findLast((m) => m.method === "hook.request" || m.method === "channel.reply")?.params.bindingRef;

  function checkJwt(req, scheme, aud) {
    const fail = (code) => ({ ok: false, code });
    const raw = req.headers[scheme.header.toLowerCase()];
    if (raw === undefined) return fail("no_header");
    if (scheme.prefix !== undefined && !raw.startsWith(scheme.prefix)) return fail("bad_signature");
    const parts = raw.slice(scheme.prefix?.length ?? 0).split(".");
    if (parts.length !== 3 || raw.length > 8192) return fail("bad_signature");
    let head, claims;
    try { head = JSON.parse(Buffer.from(parts[0], "base64url")); claims = JSON.parse(Buffer.from(parts[1], "base64url")); } catch { return fail("bad_signature"); }
    if (head.alg !== "RS256" || typeof head.kid !== "string") return fail("bad_signature");
    const jwk = google.jwks.keys.find((k) => k.kid === head.kid && k.kty === "RSA");
    if (jwk === undefined) return fail("bad_signature");
    const good = createVerify("RSA-SHA256").update(`${parts[0]}.${parts[1]}`).verify(createPublicKey({ key: jwk, format: "jwk" }), parts[2], "base64url");
    if (!good) return fail("bad_signature");
    const s = clock() / 1000;
    const skew = 300;
    if (typeof claims.exp !== "number" || claims.exp < s - skew) return fail("stale");
    if ((claims.nbf !== undefined && !(claims.nbf <= s + skew)) || (claims.iat !== undefined && !(claims.iat <= s + skew))) return fail("stale");
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== entry.jwt.issuer || !auds.includes(aud)) return fail("bad_signature");
    return { ok: true };
  }

  async function verify(p) {
    const req = sent(p.requestId);
    const row = h.bindings.find((b) => b.bindingRef === req?.bindingRef);
    const slot = entry.secrets.find((s) => s.name === p.slot);
    let result;
    if (req === undefined) result = { ok: false, code: "no_request" };
    else if (row === undefined || slot?.audience !== true) result = { ok: false, code: "secret_scope" };
    else if (!row.secrets[p.slot]) result = { ok: false, code: "no_secret" };
    else result = checkJwt(req, p.scheme, row.secrets[p.slot]);
    verifies.push({ requestId: p.requestId, slot: p.slot, result });
    if (!result.ok) return result;
    return h.asPlugin("hook.verify", { requestId: p.requestId, scheme: { type: "token", header: "x-harness-jwt" }, slot: p.slot });
  }

  async function token(p) {
    const refuse = (code) => ({ error: { code } });
    oauth.push(p);
    if (!manifest.oauth.scopes.includes(p.scope)) return refuse("bad_scope");
    const row = h.bindings.find((b) => b.bindingRef === handling());
    if (row === undefined || row.state !== "on" || entry.secrets.find((s) => s.name === p.slot)?.key !== "rs256") return refuse("secret_scope");
    const key = row.secrets[p.slot];
    if (!key) return refuse("no_secret");
    const id = `${row.bindingRef}\n${p.slot}\n${p.scope}`;
    const kept = cache.get(id);
    if (kept !== undefined && kept.expiresAt - clock() > 60_000) return kept;
    const { clientId, privateKey, keyId } = JSON.parse(key);
    const s = Math.floor(clock() / 1000);
    const head = `${b64({ alg: "RS256", typ: "JWT", ...(keyId ? { kid: keyId } : {}) })}.${b64({ iss: clientId, sub: clientId, aud: manifest.oauth.tokenUrl, scope: p.scope, iat: s, exp: s + 300, jti: randomBytes(16).toString("hex") })}`;
    const assertion = `${head}.${createSign("RSA-SHA256").update(head).sign(privateKey, "base64url")}`;
    const res = google.token(assertion, clock());
    if (res.status === 429) return refuse("rate_limited");
    if (res.status !== 200) return refuse("token_refused");
    const out = { accessToken: res.body.access_token, expiresAt: clock() + res.body.expires_in * 1000 };
    cache.set(id, out);
    return out;
  }

  return {
    verifies, oauth,
    attach(harness) { h = harness; },
    answer(method, p) {
      if (method === "hook.verify" && p.scheme?.type === "jwt-rs256") return verify(p);
      if (method === "oauth.token") return token(p).then((r) => { if (r.error) throw Object.assign(new Error(r.error.code), { pluginError: r.error.code }); return r; });
      return undefined;
    },
  };
}

async function started() {
  const google = fakeGoogle();
  let now = T0;
  const clock = () => now;
  const fakes = orcieFakes(google, clock);
  const { PluginError } = await import(pathToFileURL(join(orcieDir, "packages", "plugin-sdk", "dist", "index.js")).href);
  const h = pluginHarness(plugin, {
    pluginId: "google-chat", grants: { ports: manifest.ports, net: manifest.net }, now: clock,
    fetch: (req) => google.fetch(req, now),
    answer: (method, p) => {
      const own = fakes.answer(method, p);
      // A refused oauth.token goes back to the plugin as a PluginError, like any host refusal.
      return own instanceof Promise ? own.catch((e) => { throw e.pluginError ? new PluginError(e.pluginError) : e; }) : own;
    },
  });
  fakes.attach(h);
  await h.start();
  /** Google's hook call on binding `b`'s URL. */
  const send = (b, ev) => h.channelHook(b.hookKey, { ...ev, headers: { ...ev.headers, "x-harness-jwt": b.secrets.CHAT_AUD ?? "" } });
  return { h, google, fakes, send, tick: (ms) => { now += ms; } };
}

/** Start a binding, as the owner would, and pair space AAA by mentioning the app with its code there. */
async function paired(t, { project = PROJECT, space = {} } = {}) {
  const code = t.h.pairingCode("spaces", { secrets: { CHAT_AUD: project, CHAT_KEY } });
  const pending = t.h.bindings.find((b) => b.code === code);
  const auth = `Bearer ${t.google.jwt({ claims: { aud: project } })}`;
  const res = await t.send(pending, t.google.event({
    auth, space,
    message: { name: `${space.name ?? "spaces/AAA"}/messages/m0`, text: `@Orcie ${code}`, argumentText: ` ${code}`, thread: { name: `${space.name ?? "spaces/AAA"}/threads/t0` } },
  }));
  assert.deepEqual(res, { status: 200, body: "{}" });
  const b = t.h.bindings.find((x) => x.bindingRef === pending.bindingRef);
  assert.equal(b.state, "on");
  return b;
}

const mentioned = { annotations: [{ type: "USER_MENTION", userMention: { user: { name: "users/app", type: "BOT" } } }] };

test("the manifest passes the install check", { todo: "orcie#1795: jwt, audience and key slots, and oauth are refused until slices (b) and (c) land" }, () => {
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
  assert.deepEqual(t.fakes.verifies.map((v) => [v.slot, v.result]), [["CHAT_AUD", { ok: true }]]);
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

test("a message in the space is delivered: argumentText, the sender, and whether the app was mentioned", async () => {
  const t = await started();
  const b = await paired(t);
  assert.deepEqual(await t.send(b, t.google.event({ message: { text: "@Orcie where is order 42?", argumentText: " where is order 42?", ...mentioned } })), { status: 200, body: "{}" });
  await t.send(b, t.google.event({ message: { name: "spaces/AAA/messages/m2", text: "and 43", thread: { name: "spaces/AAA/threads/t2" } } }));
  assert.deepEqual(t.h.deliveries.map((d) => [d.tenant, d.group, d.message, d.sender, d.text, d.mention]), [
    [PROJECT, "spaces/AAA", "spaces/AAA/messages/m1", { id: "users/111", name: "Ana" }, "where is order 42?", true],
    [PROJECT, "spaces/AAA", "spaces/AAA/messages/m2", { id: "users/111", name: "Ana" }, "and 43", false],
  ]);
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
  assert.deepEqual(t.fakes.oauth, [{ slot: "CHAT_KEY", scope: SCOPE }, { slot: "CHAT_KEY", scope: SCOPE }]);
  assert.equal(t.google.tokenCalls, 1, "the second reply uses the cached token");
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

test("the service account key never reaches the plugin, and neither does the audience check", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  await t.h.reply(b.bindingRef, { text: "ok" });
  const seen = JSON.stringify(t.h.toPlugin) + JSON.stringify(t.h.fetches);
  assert.ok(!seen.includes("PRIVATE KEY") && !seen.includes(APP_PEM.split("\n")[1]));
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
  const cases = {
    no_header: g.event({ auth: null }),
    not_bearer: g.event({ auth: `Basic ${g.jwt()}` }),
    other_key: g.event({ auth: `Bearer ${g.jwt({ key: g.strangerKey })}` }),
    alg_none: g.event({ auth: `Bearer ${b64({ alg: "none", kid: "g1" })}.${b64({ iss: entry.jwt.issuer, aud: PROJECT, exp: s + 60 })}.` }),
    unknown_kid: g.event({ auth: `Bearer ${g.jwt({ header: { kid: "nope" } })}` }),
    wrong_iss: g.event({ auth: `Bearer ${g.jwt({ claims: { iss: "someone@example.com" } })}` }),
    other_bot: g.event({ auth: `Bearer ${g.jwt({ claims: { aud: OTHER_PROJECT } })}` }),
    expired: g.event({ auth: `Bearer ${g.jwt({ at: T0 - 2 * 3600_000 })}` }),
    future: g.event({ auth: `Bearer ${g.jwt({ claims: { iat: s + 3600, nbf: s + 3600 } })}` }),
  };
  for (const [name, ev] of Object.entries(cases)) assert.equal((await t.send(b, ev)).status, 401, name);
  assert.deepEqual(t.fakes.verifies.slice(1).map((v) => v.result.code), ["no_header", "bad_signature", "bad_signature", "bad_signature", "bad_signature", "bad_signature", "bad_signature", "stale", "stale"]);
  assert.equal(t.h.deliveries.length, 0);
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
  t.google.tokenAnswerWith(500);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { error: { code: "vendor_error" } });
  t.google.tokenAnswerWith(429);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { error: { code: "rate_limited" } });
  t.google.tokenAnswerWith(200);
  t.google.chatAnswerWith(429);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { error: { code: "rate_limited" } });
  t.google.chatAnswerWith(500);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { error: { code: "vendor_error" } });
  t.google.chatAnswerWith(200);
  assert.deepEqual(await t.h.reply(b.bindingRef, { text: "x" }), { ok: true });
  assert.equal(t.google.sent.length, 1);
});

test("an expiring token is renewed: the cache keeps it only while it has more than 60 s left", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  await t.h.reply(b.bindingRef, { text: "one" });
  t.tick(3600_000 - 59_000);
  await t.h.reply(b.bindingRef, { text: "two" });
  assert.equal(t.google.tokenCalls, 2);
  assert.equal(t.google.sent.length, 2);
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

// Keep the helper honest: the fake verify refuses the cases §14.2 lists before it hands anything to the harness.
test("the fake jwt-rs256 verify needs the binding's audience slot", async () => {
  const t = await started();
  const b = await paired(t);
  await t.send(b, t.google.event());
  const requestId = t.h.toPlugin.findLast((m) => m.method === "hook.request").params.requestId;
  assert.deepEqual(await t.h.asPlugin("hook.verify", { requestId, scheme: { type: "jwt-rs256", header: "authorization", prefix: "Bearer " }, slot: "CHAT_KEY" }), { ok: false, code: "secret_scope" });
});
