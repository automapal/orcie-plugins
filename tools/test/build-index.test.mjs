// node --test tools/test/*.test.mjs: tools/build-index.mjs, the store's dist/index.json. Needs the plugin SDK, found the way
// check-all finds it (ORCIE_DIR, default ../orcie). [automapal-orcie-fe-3]
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const { checkPackage, encodeSignatureFile, signPackage, ed25519Raw } = await import(pathToFileURL(sdkEntry).href);

const scratch = mkdtempSync(join(tmpdir(), "orcie-index-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const folders = readdirSync(join(repo, "plugins")).sort();
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
/** A copy of the repo's tools and plugins, packed and indexed by check-all. */
function packedCopy(name, edit = () => {}) {
  const root = join(scratch, name);
  for (const d of ["tools", "plugins"]) cpSync(join(repo, d), join(root, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  edit(root);
  const r = spawnSync(process.execPath, [join(root, "tools", "check-all.mjs")], { encoding: "utf8", timeout: 60_000, env: { ...process.env, ORCIE_DIR: orcieDir } });
  return { root, r, index: () => JSON.parse(readFileSync(join(root, "dist", "index.json"), "utf8")) };
}

test("describe takes the README's first paragraph as plain text", () => {
  assert.equal(describe("# x\n\nPosts a [notice](https://a.example) to `slack`, **fast**. [简体中文](README.zh-CN.md)\n\n- more"), "Posts a notice to slack, fast.");
  assert.equal(describe("# x\r\n\r\nOne\r\nline.\r\n"), "One line.");
  assert.equal(describe("# x\n\n- only a list"), undefined);
  assert.equal(describe("# x\n"), undefined);
});

test("check-all writes dist/index.json: one entry per plugin, read from the package it checked", () => {
  const { root, r, index } = packedCopy("all");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok {3}dist\/index\.json: /m);
  const idx = index();
  assert.equal(idx.v, 1);
  assert.equal(idx.plugins.length, folders.length);
  assert.deepEqual(idx.plugins.map((p) => p.id), [...idx.plugins.map((p) => p.id)].sort());
  for (const folder of folders) {
    const m = JSON.parse(readFileSync(join(root, "plugins", folder, "orcie-plugin.json"), "utf8"));
    const p = idx.plugins.find((e) => e.id === m.id);
    assert.ok(p, `plugins/${folder} (${m.id}) is in the index`);
    const bytes = readFileSync(join(root, "dist", `${folder}.orcieplugin`));
    assert.deepEqual(
      { name: p.name, version: p.version, author: p.author, orcieApi: p.orcieApi, url: p.url, sha256: p.sha256, size: p.size },
      { name: m.name, version: m.version, author: m.author, orcieApi: m.orcieApi, url: `${folder}.orcieplugin`, sha256: sha256(bytes), size: bytes.length },
    );
    assert.deepEqual(p.ports.notify, m.ports.notify.map(({ id, label }) => ({ id, label })));
    assert.ok(p.description.length > 20 && !/[`[\]*]/.test(p.description), p.description);
    assert.equal(p.sig, undefined);
  }
  // No timestamp: the same packages give the same bytes.
  const again = packedCopy("again");
  assert.equal(readFileSync(join(again.root, "dist", "index.json"), "utf8"), readFileSync(join(root, "dist", "index.json"), "utf8"));
});

test("a package Orcie would refuse, or a plugin with no description, fails and leaves the index out", () => {
  const { root } = packedCopy("ok");
  const dist = join(root, "dist");
  const good = readFileSync(join(dist, "hello-notify.orcieplugin"));
  writeFileSync(join(dist, "hello-notify.orcieplugin"), good.subarray(0, 100));
  rmSync(join(root, "plugins", "slack-notify", "README.md"));
  const { index, problems } = buildIndex({ root, folders, checkPackage });
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems[0], /^plugins\/hello-notify: refused: /);
  assert.match(problems[1], /^plugins\/slack-notify: README\.md needs a first paragraph/);
  assert.deepEqual(index.plugins.map((p) => p.id), ["webhook"]);

  // check-all itself fails when a README loses its first paragraph, and writes no index.
  const bare = packedCopy("bare", (r) => writeFileSync(join(r, "plugins", "webhook-notify", "README.md"), "# webhook-notify\n\n- a list\n"));
  assert.equal(bare.r.status, 1, bare.r.stdout);
  assert.match(bare.r.stderr, /FAIL plugins\/webhook-notify: README\.md needs a first paragraph/);
  assert.equal(existsSync(join(bare.root, "dist", "index.json")), false);
});

test("a signed package lists its .sig and author key, and --base-url makes the URLs absolute", () => {
  const { root } = packedCopy("signed");
  const file = join(root, "dist", "hello-notify.orcieplugin");
  const bytes = readFileSync(file);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(`${file}.sig`, encodeSignatureFile(signPackage({ id: "hello", version: "1.0.0", bytes, privateKey })));
  const r = spawnSync(process.execPath, [join(root, "tools", "build-index.mjs"), "--base-url", "https://plugins.example/v1/"], { encoding: "utf8", env: { ...process.env, ORCIE_DIR: orcieDir } });
  assert.equal(r.status, 0, r.stderr);
  const hello = JSON.parse(readFileSync(join(root, "dist", "index.json"), "utf8")).plugins.find((p) => p.id === "hello");
  assert.equal(hello.url, "https://plugins.example/v1/hello-notify.orcieplugin");
  assert.equal(hello.sig, "https://plugins.example/v1/hello-notify.orcieplugin.sig");
  assert.equal(hello.authorKey, ed25519Raw(publicKey));

  // A .sig for other bytes is refused like at install, so the index never lists it.
  writeFileSync(file, Buffer.concat([bytes.subarray(0, -1), Buffer.from([bytes.at(-1) ^ 1])]));
  const bad = buildIndex({ root, folders, checkPackage });
  assert.match(bad.problems.join("\n"), /^plugins\/hello-notify: refused: /m);

  const noSlash = spawnSync(process.execPath, [join(root, "tools", "build-index.mjs"), "--base-url", "http://plugins.example"], { encoding: "utf8", env: { ...process.env, ORCIE_DIR: orcieDir } });
  assert.equal(noSlash.status, 2);
});
