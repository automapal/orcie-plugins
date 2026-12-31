// google-chat files (#1794, docs/design/d1794-channel-files.md in the Orcie repo, §2, §3, §6), against a fake Google: files people
// attach in a bound space are delivered as `files[]` and fetched with `channel.file_get` (attachments.get, then the media download
// into Orcie's `saveTo` slot), and the agent's files go out with `channel.reply files[]` (one upload each, then one message in the
// thread). Run: npm test
//
// The harness plays Orcie's side, as in main.test.mjs. It has no file store: `saveTo`, `multipart` and `fileRef` reach the fake
// Google below as they would leave Orcie, and what core does with the bytes (quarantine, type and size checks) is tested in Orcie.
// [automapal-orcie-frontend]
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const here = resolve(import.meta.dirname, "..");
const orcieDir = resolve(process.env.ORCIE_DIR ?? join(here, "..", "..", "..", "orcie"));
const { pluginHarness, validateManifest, PluginError } = await import(pathToFileURL(join(orcieDir, "packages", "plugin-sdk", "dist", "index.js")).href);
const plugin = createRequire(import.meta.url)("../main.js");
const manifest = JSON.parse(readFileSync(join(here, "orcie-plugin.json"), "utf8"));

const T0 = Date.UTC(2026, 11, 31, 12, 0, 0);
const PROJECT = "123456789012";
const SCOPE = "https://www.googleapis.com/auth/chat.bot";
const appKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
const CHAT_KEY = JSON.stringify({ clientId: "orcie-bot@acme-chat.iam.gserviceaccount.com", privateKey: appKey, keyId: "sa1" });

/** What Google Chat puts on a message for a file someone uploaded into the space. */
const uploaded = (id, contentName, contentType, message = "spaces/AAA/messages/m1") => ({
  name: `${message}/attachments/${id}`, contentName, contentType, source: "UPLOADED_CONTENT",
  attachmentDataRef: { resourceName: `media-${id}` }, downloadUri: `https://chat.google.com/api/get_attachment_url?${id}`,
});
// Google gives a Drive file no attachmentDataRef; the second one in the first test below has one anyway, so `source` is what counts.
const driveFile = { name: "spaces/AAA/messages/m1/attachments/d1", contentName: "Plan", contentType: "application/vnd.google-apps.document", source: "DRIVE_FILE", driveDataRef: { driveFileId: "1abc" } };

/** A made-up Google: Chat events, messages.create, attachments.get, media download and attachments upload. */
function fakeGoogle(jwks) {
  const tokens = new Set();
  const sent = [];
  const downloads = [];
  const uploads = [];
  const ids = new Set();
  const attachments = new Map(); // attachment name -> media resource name
  const answers = { message: 200, media: 200, upload: new Map() }; // upload: filename -> status
  const no = (status) => ({ status, headers: {}, body: "" });
  return {
    sent, downloads, uploads, attachments, answers,
    issue(now) {
      const accessToken = `ya29.${randomBytes(12).toString("base64url")}`;
      tokens.add(accessToken);
      return { accessToken, expiresAt: now + 3600_000 };
    },
    event({ message = {} } = {}) {
      const u = { name: "users/111", displayName: "Ana", type: "HUMAN" };
      const m = { name: "spaces/AAA/messages/m1", text: "hi", sender: u, thread: { name: "spaces/AAA/threads/t1" }, ...message };
      for (const a of m.attachment ?? []) if (a?.attachmentDataRef !== undefined) attachments.set(a.name, a.attachmentDataRef.resourceName);
      const body = JSON.stringify({
        type: "MESSAGE", eventTime: new Date(T0).toISOString(),
        space: { name: "spaces/AAA", type: "ROOM", spaceType: "SPACE", displayName: "Acme support" }, user: u, message: m,
      });
      return { headers: { Authorization: `Bearer ${jwks.sign({ aud: PROJECT })}`, "Content-Type": "application/json" }, body };
    },
    fetch(req) {
      const url = new URL(req.url);
      if (url.host !== "chat.googleapis.com") return no(404);
      if (!tokens.has((req.headers?.authorization ?? "").replace(/^Bearer /, ""))) return no(401);
      let m;
      if (req.method === "GET" && (m = url.pathname.match(/^\/v1\/(spaces\/[^/]+\/messages\/[^/]+\/attachments\/[^/]+)$/)) !== null) {
        const name = decodeURIComponent(m[1]);
        if (!attachments.has(name)) return no(404);
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ name, attachmentDataRef: { resourceName: attachments.get(name) } }) };
      }
      if (req.method === "GET" && (m = url.pathname.match(/^\/v1\/media\/(.+)$/)) !== null) {
        downloads.push({ resourceName: decodeURIComponent(m[1]), alt: url.searchParams.get("alt"), saveTo: req.saveTo, body: req.body });
        if (answers.media !== 200) return no(answers.media);
        return { status: 200, headers: { "content-type": "image/png" }, size: 1234 };
      }
      if (req.method === "POST" && (m = url.pathname.match(/^\/upload\/v1\/(spaces\/[^/]+)\/attachments:upload$/)) !== null) {
        const meta = req.multipart?.find((p) => p.name === "metadata");
        const file = req.multipart?.find((p) => p.name === "file");
        uploads.push({ space: m[1], uploadType: url.searchParams.get("uploadType"), metadata: JSON.parse(meta?.value ?? "null"), fileRef: file?.fileRef, filename: file?.filename, body: req.body, bodyFile: req.bodyFile });
        const status = answers.upload.get(file?.filename) ?? 200;
        if (status !== 200) return no(status);
        const n = uploads.length;
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ attachmentDataRef: { resourceName: `up-${n}`, attachmentUploadToken: `tok-${n}` } }) };
      }
      if (req.method === "POST" && (m = url.pathname.match(/^\/v1\/(spaces\/[^/]+)\/messages$/)) !== null) {
        if (answers.message !== 200) return no(answers.message);
        const messageId = url.searchParams.get("messageId");
        if (ids.has(messageId)) return no(409);
        ids.add(messageId);
        const body = JSON.parse(req.body);
        sent.push({ space: m[1], ...body });
        return { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `${m[1]}/messages/out${sent.length}` }) };
      }
      return no(404);
    },
  };
}

/** A started plugin with space AAA paired. `delivered` is every `channel.deliver` as the plugin sent it, `files[]` included. */
async function started({ fetch } = {}) {
  let google;
  const delivered = [];
  const h = pluginHarness(plugin, {
    pluginId: "google-chat", grants: { ports: manifest.ports, net: manifest.net }, now: () => T0,
    fetch: (req) => (fetch?.(req) ?? google.fetch(req)),
    oauth: () => google.issue(T0),
    // The harness's own deliver predates #1794: it refuses a delivery with no text and drops files[]. Orcie takes both (§3.1).
    answer: (method, p) => {
      if (method !== "channel.deliver") return undefined;
      delivered.push(p);
      return p.text === "" && p.files?.length > 0 ? { seq: 100 + delivered.length, thread: "ct_files" } : undefined;
    },
  });
  google = fakeGoogle(h.jwks);
  await h.start();
  const code = h.pairingCode("spaces", { secrets: { CHAT_AUD: PROJECT, CHAT_KEY } });
  const pending = h.bindings.find((b) => b.code === code);
  await h.channelHook(pending.hookKey, google.event({ message: { name: "spaces/AAA/messages/m0", text: `@Orcie ${code}`, argumentText: ` ${code}` } }));
  const b = h.bindings.find((x) => x.bindingRef === pending.bindingRef);
  assert.equal(b.state, "on");
  delivered.length = 0;
  const send = (ev) => h.channelHook(b.hookKey, ev);
  return { h, google, b, delivered, send };
}

/** Deliver one message in Google thread t1 and give back its Orcie thread, for a reply. */
async function threadOf(t) {
  await t.send(t.google.event());
  return t.h.deliveries.at(-1).thread;
}

const fileRef = (n) => `fr_${n}`;
const outFile = (n, name, contentType = "application/pdf") => ({ fileRef: fileRef(n), name, size: 2048, contentType });

test("the manifest offers files both ways, up to Google Chat's 25 MB, and still talks only to the Chat API", () => {
  assert.deepEqual(manifest.ports.channels[0].files, { in: true, out: true, maxBytes: 26214400 });
  const r = validateManifest(manifest);
  assert.ok(r.ok, JSON.stringify(r.errors ?? r));
  assert.deepEqual(manifest.net, ["chat.googleapis.com"]);
});

test("files people upload are delivered as files[], keyed by the attachment's name; Drive files are left out", async () => {
  const t = await started();
  const res = await t.send(t.google.event({ message: { text: "see these", attachment: [uploaded("a1", "photo.png", "image/png"), driveFile, { ...driveFile, name: "spaces/AAA/messages/m1/attachments/d2", attachmentDataRef: { resourceName: "d2" } }, uploaded("a2", "invoice.pdf", "application/pdf")] } }));
  assert.deepEqual(res, { status: 200, body: "{}" });
  assert.equal(t.delivered.length, 1);
  assert.equal(t.delivered[0].text, "see these");
  assert.deepEqual(t.delivered[0].files, [
    { key: "spaces/AAA/messages/m1/attachments/a1", name: "photo.png", contentType: "image/png" },
    { key: "spaces/AAA/messages/m1/attachments/a2", name: "invoice.pdf", contentType: "application/pdf" },
  ]);
  assert.equal(t.h.deliveries.length, 1);
  assert.equal(t.google.downloads.length, 0, "nothing is downloaded until Orcie asks with channel.file_get");
});

test("a message with only a file is delivered with empty text", async () => {
  const t = await started();
  const res = await t.send(t.google.event({ message: { text: undefined, attachment: [uploaded("a1", "photo.png", "image/png")] } }));
  assert.equal(res.status, 200);
  assert.deepEqual(t.delivered.map((d) => [d.text, d.files.length]), [["", 1]]);
  assert.deepEqual(t.h.logs, []);
  // Orcie's answer still maps its thread back to the Google thread, as for a text message.
  assert.equal(t.h.kv.get(`gthread:${t.b.bindingRef}:ct_files`), "spaces/AAA/threads/t1");
});

test("a message without text or files people uploaded is refused as empty, as before", async () => {
  const t = await started();
  await t.send(t.google.event({ message: { text: "", attachment: [driveFile] } }));
  assert.equal(t.delivered.length, 0, "the SDK refuses it before it reaches Orcie");
  assert.deepEqual(t.h.logs.map((l) => l.text), ["delivery refused: empty"]);
});

test("an attachment whose name is not one of this message's, or has no data, is left out; at most 10 go", async () => {
  const t = await started();
  const odd = [
    { ...uploaded("x1", "a.png", "image/png"), name: "spaces/BBB/messages/m1/attachments/x1" },
    { ...uploaded("x2", "b.png", "image/png"), name: "spaces/AAA/messages/m1/attachments/../../m2/attachments/x2" },
    { ...uploaded("x3", "c.png", "image/png"), name: `spaces/AAA/messages/m1/attachments/${"x".repeat(600)}` },
    { ...uploaded("x4", "d.png", "image/png"), attachmentDataRef: undefined },
    null,
  ];
  const many = Array.from({ length: 12 }, (_, i) => uploaded(`a${i}`, `p${i}.png`, "image/png"));
  await t.send(t.google.event({ message: { text: "files", attachment: [...odd, ...many] } }));
  assert.deepEqual(t.delivered[0].files.map((f) => f.key.split("/").at(-1)), many.slice(0, 10).map((a) => a.name.split("/").at(-1)));
});

test("a file's name and type are passed as Google gives them, with a fallback name", async () => {
  const t = await started();
  await t.send(t.google.event({ message: { attachment: [{ ...uploaded("a1", undefined, undefined) }] } }));
  assert.deepEqual(t.delivered[0].files, [{ key: "spaces/AAA/messages/m1/attachments/a1", name: "attachment" }]);
});

test("channel.file_get reads the attachment, then downloads its media into Orcie's saveTo slot with the app's token", async () => {
  const t = await started();
  await t.send(t.google.event({ message: { attachment: [uploaded("a1", "photo.png", "image/png")] } }));
  const key = t.delivered[0].files[0].key;
  assert.deepEqual(await t.h.call("channel.file_get", { bindingRef: t.b.bindingRef, key, saveRef: "sv_1" }), { ok: true });
  assert.deepEqual(t.google.downloads, [{ resourceName: "media-a1", alt: "media", saveTo: "sv_1", body: undefined }]);
  const [meta, media] = t.h.fetches;
  assert.deepEqual([meta.method, meta.url, meta.saveTo], ["GET", "https://chat.googleapis.com/v1/spaces/AAA/messages/m1/attachments/a1", undefined]);
  assert.deepEqual([media.method, media.url], ["GET", "https://chat.googleapis.com/v1/media/media-a1?alt=media"]);
  assert.match(media.headers.authorization, /^Bearer ya29\./);
  assert.deepEqual(t.h.oauthCalls.at(-1), { slot: "CHAT_KEY", scope: SCOPE });
});

test("a media resource name with slashes and odd characters keeps its slashes and is escaped otherwise", async () => {
  const t = await started();
  await t.send(t.google.event({ message: { attachment: [{ ...uploaded("a1", "p.png", "image/png"), attachmentDataRef: { resourceName: "ab/cd+e=f" } }] } }));
  assert.deepEqual(await t.h.call("channel.file_get", { bindingRef: t.b.bindingRef, key: t.delivered[0].files[0].key, saveRef: "sv_1" }), { ok: true });
  assert.equal(t.h.fetches.at(-1).url, "https://chat.googleapis.com/v1/media/ab/cd%2Be%3Df?alt=media");
});

test("channel.file_get errors come back as codes: Google's 404, 429 and 500, Orcie's own refusals, and a key from another space", async () => {
  const t = await started();
  await t.send(t.google.event({ message: { attachment: [uploaded("a1", "photo.png", "image/png")] } }));
  const get = (key = "spaces/AAA/messages/m1/attachments/a1", saveRef = "sv_1") => t.h.call("channel.file_get", { bindingRef: t.b.bindingRef, key, saveRef });
  assert.deepEqual(await get("spaces/AAA/messages/m1/attachments/gone"), { error: { code: "not_found" } });
  for (const [status, code] of [[404, "not_found"], [429, "rate_limited"], [500, "vendor_error"]]) {
    t.google.answers.media = status;
    assert.deepEqual(await get(), { error: { code } }, String(status));
  }
  t.google.answers.media = 200;
  const before = t.h.fetches.length;
  assert.deepEqual(await get("spaces/BBB/messages/m1/attachments/a1"), { error: { code: "bad_key" } });
  assert.deepEqual(await get("spaces/AAA/messages/m1/attachments/../../../media/x"), { error: { code: "bad_key" } });
  assert.deepEqual(await t.h.call("channel.file_get", { bindingRef: "cb_unknown", key: "spaces/AAA/messages/m1/attachments/a1", saveRef: "sv_1" }), { error: { code: "bad_key" } });
  assert.equal(t.h.fetches.length, before, "a key that isn't this binding's space is never fetched");
});

test("Orcie refusing the saveTo (used, too large, revoked) is passed back as its code", async () => {
  let refuse = null;
  const t = await started({ fetch: (req) => { if (req.saveTo !== undefined && refuse !== null) throw new PluginError(refuse); return undefined; } });
  await t.send(t.google.event({ message: { attachment: [uploaded("a1", "photo.png", "image/png")] } }));
  for (const code of ["save_used", "too_large", "revoked"]) {
    refuse = code;
    assert.deepEqual(await t.h.call("channel.file_get", { bindingRef: t.b.bindingRef, key: "spaces/AAA/messages/m1/attachments/a1", saveRef: "sv_1" }), { error: { code } });
  }
});

test("a reply with files uploads each one, then posts one message with all of them in the thread", async () => {
  const t = await started();
  const threadRef = await threadOf(t);
  const res = await t.h.call("channel.reply", {
    bindingRef: t.b.bindingRef, group: "spaces/AAA", replyTo: "spaces/AAA/messages/m1", threadRef, text: "Here you go.", key: "5",
    files: [outFile(1, "prices.pdf"), outFile(2, "chart.png", "image/png")],
  });
  assert.deepEqual(res, { ok: true, files: [{ ok: true }, { ok: true }] });
  assert.deepEqual(t.google.uploads, [
    { space: "spaces/AAA", uploadType: "multipart", metadata: { filename: "prices.pdf" }, fileRef: "fr_1", filename: "prices.pdf", body: undefined, bodyFile: undefined },
    { space: "spaces/AAA", uploadType: "multipart", metadata: { filename: "chart.png" }, fileRef: "fr_2", filename: "chart.png", body: undefined, bodyFile: undefined },
  ]);
  assert.deepEqual(t.google.sent, [{
    space: "spaces/AAA", text: "Here you go.", thread: { name: "spaces/AAA/threads/t1" },
    attachment: [{ attachmentDataRef: { resourceName: "up-1", attachmentUploadToken: "tok-1" } }, { attachmentDataRef: { resourceName: "up-2", attachmentUploadToken: "tok-2" } }],
  }]);
  assert.ok(t.h.fetches.filter((f) => f.multipart !== undefined).every((f) => /^Bearer ya29\./.test(f.headers.authorization)));
});

test("a file that fails to upload is reported on its own; the text and the other files still go", async () => {
  let refuse = null;
  const t = await started({ fetch: (req) => { if (req.multipart?.some((p) => p.filename === "big.zip") && refuse !== null) throw new PluginError(refuse); return undefined; } });
  const threadRef = await threadOf(t);
  t.google.answers.upload.set("a.pdf", 500).set("b.pdf", 429);
  refuse = "too_large";
  const res = await t.h.call("channel.reply", {
    bindingRef: t.b.bindingRef, group: "spaces/AAA", replyTo: "spaces/AAA/messages/m1", threadRef, text: "Some of them.", key: "6",
    files: [outFile(1, "a.pdf"), outFile(2, "ok.pdf"), outFile(3, "b.pdf"), outFile(4, "big.zip", "application/zip")],
  });
  assert.deepEqual(res, { ok: true, files: [{ error: "vendor_error" }, { ok: true }, { error: "rate_limited" }, { error: "too_large" }] });
  assert.deepEqual(t.google.sent.map((s) => [s.text, s.attachment.length]), [["Some of them.", 1]]);
});

test("a reply with only files posts them without text; if none uploads, nothing is posted", async () => {
  const t = await started();
  const threadRef = await threadOf(t);
  const reply = (key, files) => t.h.call("channel.reply", { bindingRef: t.b.bindingRef, group: "spaces/AAA", replyTo: "spaces/AAA/messages/m1", threadRef, text: "", key, files });
  assert.deepEqual(await reply("7", [outFile(1, "a.pdf")]), { ok: true, files: [{ ok: true }] });
  assert.deepEqual(t.google.sent.map((s) => Object.keys(s).sort()), [["attachment", "space", "thread"]]);
  t.google.answers.upload.set("b.pdf", 500);
  assert.deepEqual(await reply("8", [outFile(2, "b.pdf")]), { ok: true, files: [{ error: "vendor_error" }] });
  assert.equal(t.google.sent.length, 1);
});

test("if the message can't be posted the whole reply fails, and Orcie's retry with the same key posts it once", async () => {
  const t = await started();
  const threadRef = await threadOf(t);
  const again = { bindingRef: t.b.bindingRef, group: "spaces/AAA", replyTo: "spaces/AAA/messages/m1", threadRef, text: "Retry me.", key: "9", files: [outFile(1, "a.pdf")] };
  t.google.answers.message = 500;
  assert.deepEqual(await t.h.call("channel.reply", again), { error: { code: "vendor_error" } });
  t.google.answers.message = 200;
  assert.deepEqual(await t.h.call("channel.reply", again), { ok: true, files: [{ ok: true }] });
  assert.deepEqual(await t.h.call("channel.reply", again), { ok: true, files: [{ ok: true }] });
  assert.equal(t.google.sent.length, 1);
  // Each try uploads again: Google keeps no upload key, and an attachment that is never posted is Google's to clean up.
  assert.equal(t.google.uploads.length, 3);
});

test("a reply without files answers as before, with no files[]", async () => {
  const t = await started();
  const threadRef = await threadOf(t);
  const res = await t.h.call("channel.reply", { bindingRef: t.b.bindingRef, group: "spaces/AAA", replyTo: "spaces/AAA/messages/m1", threadRef, text: "Just text.", key: "10" });
  assert.deepEqual(res, { ok: true });
  assert.deepEqual(t.google.sent, [{ space: "spaces/AAA", text: "Just text.", thread: { name: "spaces/AAA/threads/t1" } }]);
  assert.equal(t.google.uploads.length, 0);
});

test("the plugin's stdio serve() answers channel.file_get too", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  output.on("data", (d) => lines.push(...String(d).split("\n").filter((l) => l !== "")));
  plugin.serve({ input, output });
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "channel.file_get", params: { bindingRef: "cb_1", key: "spaces/AAA/messages/m1/attachments/a1", saveRef: "sv_1" } })}\n`);
  await new Promise((r) => setImmediate(r));
  // Before answering, the plugin asks Orcie which space the binding is in.
  const ask = JSON.parse(lines[0]);
  assert.deepEqual([ask.method, ask.params], ["kv.get", { key: "space:cb_1" }]);
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: ask.id, result: { value: null } })}\n`);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(JSON.parse(lines[1]), { jsonrpc: "2.0", id: 1, result: { error: { code: "bad_key" } } });
  input.end();
});
