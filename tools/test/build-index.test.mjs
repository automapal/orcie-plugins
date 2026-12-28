// node --test tools/test/*.test.mjs: tools/build-index.mjs, the store's dist/index.json (plugin-store.md §2.2). Needs the plugin
// SDK, found the way check-all finds it (ORCIE_DIR, default ../orcie). [automapal-orcie-fe-3]
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, describe } from "../build-index.mjs";

const repo = resolve(import.meta.dirname, "..", "..");
const orcieDir = resolve(process.env.ORCIE_DIR ?? join(repo, "..", "orcie"));
const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
assert.ok(existsSync(sdkEntry), `these tests need the plugin SDK at ${sdkEntry}: set ORCIE_DIR (see tools/check-all.mjs)`);
const sdk = await import(pathToFileURL(sdkEntry).href);
const { encodeSignatureFile, signPackage, ed25519Raw } = sdk;

const scratch = mkdtempSync(join(tmpdir(), "orcie-index-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const folders = readdirSync(join(repo, "plugins")).sort();
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const { NODE_TEST_CONTEXT, ...parentEnv } = process.env; // not a node:test child: check-all runs its own tests
const env = { ...parentEnv, ORCIE_DIR: orcieDir };
const T0 = new Date("2026-12-27T08:00:00Z");
const T1 = new Date("2027-01-03T08:00:00Z");

const checkAll = (root) => spawnSync(process.execPath, [join(root, "tools", "check-all.mjs")], { encoding: "utf8", timeout: 60_000, env });
const cli = (root, ...args) => spawnSync(process.execPath, [join(root, "tools", "build-index.mjs"), ...args], { encoding: "utf8", timeout: 60_000, env });
/** A copy of the repo's tools and plugins, packed and indexed by check-all. */
function packedCopy(name, edit = () => {}) {
  const root = join(scratch, name);
  for (const d of ["tools", "plugins"]) cpSync(join(repo, d), join(root, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  edit(root);
  return { root, r: checkAll(root), index: () => JSON.parse(readFileSync(join(root, "dist", "index.json"), "utf8")) };
}
const manifestPath = (root, folder) => join(root, "plugins", folder, "orcie-plugin.json");
const manifest = (root, folder) => JSON.parse(readFileSync(manifestPath(root, folder), "utf8"));
/** Changes the version and repacks; check-all fails when the version is one the store refuses. */
function setVersion(root, folder, version, { ok = true } = {}) {
  writeFileSync(manifestPath(root, folder), JSON.stringify({ ...manifest(root, folder), version }, null, 2));
  const r = checkAll(root);
  assert.equal(r.status, ok ? 0 : 1, r.stderr);
}
/** Signs dist/<folder>.orcieplugin the way `orcie plugin publish` will (§4.1): releases/<version>.sig, author.json on first use. */
function sign(root, folder, privateKey, { version = manifest(root, folder).version, bytes } = {}) {
  const dir = join(root, "plugins", folder);
  const { id } = manifest(root, folder);
  bytes ??= readFileSync(join(root, "dist", `${folder}.orcieplugin`));
  mkdirSync(join(dir, "releases"), { recursive: true });
  const sig = signPackage({ id, version, bytes, privateKey });
  writeFileSync(join(dir, "releases", `${version}.sig`), encodeSignatureFile(sig));
  if (!existsSync(join(dir, "author.json"))) writeFileSync(join(dir, "author.json"), `${JSON.stringify({ key: sig.author.key })}\n`);
  return sig;
}
const build = (root, o = {}) => buildIndex({ root, folders, sdk, now: T0, ...o });

test("describe takes the README's first paragraph as plain text, without the other language's link", () => {
  assert.equal(describe("# x\n\nPosts a [notice](https://a.example) to `slack`, **fast**. [简体中文](README.zh-CN.md)\n\n- more"), "Posts a notice to slack, fast.");
  assert.equal(describe("# x\n\n把通知发到 `webhook`。[English](README.md)\n"), "把通知发到 webhook。");
  assert.equal(describe("# x\r\n\r\nOne\r\nline.\r\n"), "One line.");
  assert.equal(describe("# x\n\n- only a list"), undefined);
  assert.equal(describe("# x\n"), undefined);
});

test("check-all writes a §2.2 index that lists no unsigned package, and notes each one", () => {
  const { root, r, index } = packedCopy("all");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok {3}dist\/index\.json: seq 1, no signed versions yet$/m);
  for (const folder of folders) assert.match(r.stdout, new RegExp(`^note plugins/${folder}: \\S+ 1\\.0\\.0 is unsigned`, "m"));
  const idx = index();
  assert.deepEqual(Object.keys(idx), ["v", "seq", "generatedAt", "expiresAt", "plugins"]);
  assert.deepEqual({ v: idx.v, seq: idx.seq, plugins: idx.plugins }, { v: 1, seq: 1, plugins: [] });
  assert.equal(Date.parse(idx.expiresAt) - Date.parse(idx.generatedAt), 14 * 86_400_000);
  // Every folder's summary is checked even unsigned: no README problem today.
  assert.deepEqual(build(root).problems, []);
});

test("a signed version is listed in the §2.2 shape, from the package check-all checked", () => {
  const { root } = packedCopy("signed");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const sig = sign(root, "webhook-notify", privateKey);
  const bytes = readFileSync(join(root, "dist", "webhook-notify.orcieplugin"));
  const { index, problems, notes } = build(root);
  assert.deepEqual(problems, []);
  assert.equal(notes.length, folders.length - 1, notes.join("\n")); // every other folder is unsigned [automapal-orcie-be-3]
  assert.deepEqual(index, {
    v: 1, seq: 1, generatedAt: "2026-12-27T08:00:00Z", expiresAt: "2027-01-10T08:00:00Z",
    plugins: [{
      id: "webhook",
      name: "Webhook",
      author: "Orcie",
      summary: {
        en: 'A notification channel (webhook, channel "Webhook") that POSTs each notice as JSON to a URL the workspace owner sets.',
        "zh-CN": "一个通知渠道（webhook，渠道名“Webhook”）：把每条通知以 JSON 形式 POST 到工作区所有者设置的 URL。可用于把 Orcie 的通知发到你自己的服务、聊天工具的 incoming webhook 或自动化工具。",
      },
      categories: ["notify"],
      source: "https://github.com/automapal/orcie-plugins/tree/main/plugins/webhook-notify",
      authorKey: ed25519Raw(publicKey),
      versions: [{
        version: "1.0.0",
        orcieApi: "^1",
        url: "https://github.com/automapal/orcie-plugins/releases/download/webhook-v1.0.0/webhook-1.0.0.orcieplugin",
        sha256: sha256(bytes),
        size: bytes.length,
        sig,
        grants: { net: [], secrets: [{ name: "WEBHOOK_URL", url: true }], ports: ["notify"], people: [] },
        publishedAt: "2026-12-27T08:00:00Z",
      }],
    }],
  });
  // A plugin with no zh-CN README has only `en`.
  sign(root, "hello-notify", privateKey);
  assert.deepEqual(Object.keys(build(root).index.plugins.find((p) => p.id === "hello").summary), ["en"]);

  // The CLI writes the same thing, the same bytes each time for the same input; --base-url moves the URLs to a mirror.
  const r = cli(root, "--now", T0.toISOString());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok {3}dist\/index\.json: seq 1, hello 1\.0\.0, webhook 1\.0\.0$/m);
  const first = readFileSync(join(root, "dist", "index.json"), "utf8");
  assert.equal(cli(root, "--now", T0.toISOString()).status, 0);
  assert.equal(readFileSync(join(root, "dist", "index.json"), "utf8"), first);
  assert.equal(cli(root, "--now", T0.toISOString(), "--base-url", "https://plugins.example/dl/").status, 0);
  assert.equal(JSON.parse(readFileSync(join(root, "dist", "index.json"), "utf8")).plugins[0].versions[0].url, "https://plugins.example/dl/hello-v1.0.0/hello-1.0.0.orcieplugin");
  assert.equal(cli(root, "--base-url", "http://plugins.example/").status, 2);
  assert.equal(cli(root, "--now", "soon").status, 2);
});

test("with --previous: seq goes up, old versions keep their entry newest-first, and removing a .sig pulls a version", () => {
  const { root } = packedCopy("history");
  const { privateKey } = generateKeyPairSync("ed25519");
  sign(root, "webhook-notify", privateKey);
  const v1 = build(root).index;
  const old = v1.plugins[0].versions[0];

  setVersion(root, "webhook-notify", "1.1.0");
  sign(root, "webhook-notify", privateKey);
  const v2 = build(root, { previous: v1, now: T1 });
  assert.deepEqual(v2.problems, []);
  assert.equal(v2.index.seq, 2);
  assert.deepEqual(v2.index.plugins[0].versions.map((v) => [v.version, v.publishedAt]), [["1.1.0", "2027-01-03T08:00:00Z"], ["1.0.0", "2026-12-27T08:00:00Z"]]);
  assert.deepEqual(v2.index.plugins[0].versions[1], old);
  // The same CLI run, from a file.
  writeFileSync(join(scratch, "prev.json"), JSON.stringify(v1));
  const r = cli(root, "--previous", join(scratch, "prev.json"), "--now", T1.toISOString());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /seq 2, webhook 1\.1\.0 1\.0\.0$/m);

  // Rebuilding an unchanged repo keeps the publishedAt it had.
  assert.equal(build(root, { previous: v2.index, now: new Date("2027-01-10T08:00:00Z") }).index.plugins[0].versions[0].publishedAt, "2027-01-03T08:00:00Z");

  rmSync(join(root, "plugins", "webhook-notify", "releases", "1.0.0.sig"));
  const v3 = build(root, { previous: v2.index, now: T1 });
  assert.deepEqual(v3.problems, []);
  assert.deepEqual(v3.index.plugins[0].versions.map((v) => v.version), ["1.1.0"]);
  assert.match(v3.notes.join("\n"), /webhook 1\.0\.0 has no releases\/1\.0\.0\.sig any more, so it is pulled/);
});

test("each §2.2 and §4.2 rule refuses the whole index", () => {
  const { root } = packedCopy("rules");
  const a = generateKeyPairSync("ed25519");
  const b = generateKeyPairSync("ed25519");
  const failsWith = (re, o) => { const { problems } = build(root, o); assert.match(problems.join("\n"), re); };
  sign(root, "webhook-notify", a.privateKey);
  const v1 = build(root).index;
  const bytes = readFileSync(join(root, "dist", "webhook-notify.orcieplugin"));

  // A .sig for other bytes, as at install.
  sign(root, "webhook-notify", a.privateKey, { bytes: Buffer.concat([bytes, Buffer.from([0])]) });
  failsWith(/^plugins\/webhook-notify: releases\/1\.0\.0\.sig doesn't sign dist\/webhook-notify\.orcieplugin: author_signature_invalid/m);
  // Another key than author.json's.
  sign(root, "webhook-notify", b.privateKey);
  failsWith(/every releases\/\*\.sig must be signed by the key in author\.json/);
  // No author.json.
  rmSync(join(root, "plugins", "webhook-notify", "author.json"));
  failsWith(/author\.json with the author's public key/);
  sign(root, "webhook-notify", a.privateKey);
  assert.deepEqual(build(root).problems, []);
  // author.json changed under a published id.
  writeFileSync(join(root, "plugins", "webhook-notify", "author.json"), JSON.stringify({ key: ed25519Raw(b.publicKey) }));
  sign(root, "webhook-notify", b.privateKey);
  failsWith(/author\.json's key differs from the published authorKey/, { previous: v1 });
  writeFileSync(join(root, "plugins", "webhook-notify", "author.json"), JSON.stringify({ key: ed25519Raw(a.publicKey) }));
  sign(root, "webhook-notify", a.privateKey);

  // A published version whose bytes changed.
  failsWith(/version 1\.0\.0 is published with other bytes/, { previous: { ...v1, plugins: [{ ...v1.plugins[0], versions: [{ ...v1.plugins[0].versions[0], sha256: "0".repeat(64) }] }] } });
  // A .sig for a version nobody has the bytes of.
  sign(root, "webhook-notify", a.privateKey, { version: "0.9.0" });
  failsWith(/releases\/0\.9\.0\.sig is for neither the current version/, { previous: v1 });
  rmSync(join(root, "plugins", "webhook-notify", "releases", "0.9.0.sig"));

  // Going backwards inside a major, or a new major below a published version.
  const published = (vs) => ({ ...v1, plugins: [{ ...v1.plugins[0], versions: vs.map((version) => ({ ...v1.plugins[0].versions[0], version, sha256: "1".repeat(64) })) }] });
  failsWith(/version 1\.0\.0 must be higher than the published 1\.2\.0/, { previous: published(["1.2.0"]) });
  failsWith(/version 1\.0\.0 must be higher than the published 2\.0\.0/, { previous: published(["2.0.0", "0.9.0"]) }); // a new major 1 below 2.0.0
  // A .sig for an older version, which check-all (no previous index) can't check, is a note there; with --previous it is checked.
  setVersion(root, "webhook-notify", "1.0.1");
  sign(root, "webhook-notify", a.privateKey);
  assert.match(build(root).notes.join("\n"), /releases\/1\.0\.0\.sig is for an older version; it is checked against the published index on merge/);
  failsWith(/releases\/1\.0\.0\.sig doesn't sign the published 1\.0\.0/, { previous: published(["2.0.0", "1.0.0"]) });
  rmSync(join(root, "plugins", "webhook-notify", "releases", "1.0.0.sig"));
  assert.deepEqual(build(root, { previous: published(["2.0.0", "1.0.0"]) }).problems, []); // a 1.x fix after 2.0.0 is allowed
  rmSync(join(root, "plugins", "webhook-notify", "releases", "1.0.1.sig"));

  // A prerelease.
  setVersion(root, "webhook-notify", "1.1.0-beta.1", { ok: false });
  failsWith(/version 1\.1\.0-beta\.1 isn't a release version/);
  setVersion(root, "webhook-notify", "1.0.0");

  // A summary over 200 characters, checked even for an unsigned plugin.
  writeFileSync(join(root, "plugins", "hello-notify", "README.md"), `# hello-notify\n\n${"word ".repeat(41)}\n`);
  failsWith(/^plugins\/hello-notify: README\.md's first paragraph is 204 characters; summary\.en takes 200/m);
  // check-all fails too, and writes no index.
  rmSync(join(root, "dist", "index.json"), { force: true });
  const r = checkAll(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /FAIL plugins\/hello-notify: README\.md's first paragraph is 204 characters/);
  assert.equal(existsSync(join(root, "dist", "index.json")), false);
  // A refused package is never listed.
  writeFileSync(join(root, "dist", "webhook-notify.orcieplugin"), bytes.subarray(0, 100));
  failsWith(/^plugins\/webhook-notify: refused: /m);
  // A broken previous index.
  failsWith(/the previous index isn't a v1 index/, { previous: { v: 2, seq: 1, plugins: [] } });
});
