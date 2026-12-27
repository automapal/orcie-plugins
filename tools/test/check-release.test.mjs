// node --test tools/test/*.test.mjs: check-all --base, the release checks of plugin-store.md §4.3 (tools/check-release.mjs).
// Needs the plugin SDK, found the way check-all finds it (ORCIE_DIR, default ../orcie). [automapal-orcie-be-4]
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import assert from "node:assert/strict";

const repo = resolve(import.meta.dirname, "..", "..");
const orcieDir = resolve(process.env.ORCIE_DIR ?? join(repo, "..", "orcie"));
const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
assert.ok(existsSync(sdkEntry), `these tests need the plugin SDK at ${sdkEntry}: set ORCIE_DIR (see tools/check-all.mjs)`);
const { signPackage, countersignPackage, encodeSignatureFile, parseSignatureFile } = await import(pathToFileURL(sdkEntry).href);

const scratch = mkdtempSync(join(tmpdir(), "orcie-release-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const { NODE_TEST_CONTEXT, ...parentEnv } = process.env; // not a node:test child: check-all runs the plugin's own tests
const env = { ...parentEnv, ORCIE_DIR: orcieDir };
const FOLDER = "webhook-notify";
const author = generateKeyPairSync("ed25519").privateKey;
const other = generateKeyPairSync("ed25519").privateKey;
const orcie = generateKeyPairSync("ed25519").privateKey;

/** A git repo with a copy of the repo's tools and plugins, committed: the base a change lands on. */
function repoCopy(name) {
  const root = join(scratch, name);
  for (const d of ["tools", "plugins"]) cpSync(join(repo, d), join(root, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  writeFileSync(join(root, ".gitignore"), "dist/\nnode_modules/\n");
  const git = (...a) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  const dir = join(root, "plugins", FOLDER);
  const run = (...a) => spawnSync(process.execPath, [join(root, "tools", "check-all.mjs"), ...a, FOLDER], { encoding: "utf8", timeout: 60_000, env });
  const r = {
    root, dir, git,
    commit: (msg = "change") => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", msg); return git("rev-parse", "HEAD").trim(); },
    manifest: () => JSON.parse(readFileSync(join(dir, "orcie-plugin.json"), "utf8")),
    setManifest: (o) => writeFileSync(join(dir, "orcie-plugin.json"), JSON.stringify({ ...r.manifest(), ...o }, null, 2)),
    /** Packs the folder as it is now and returns the bytes, as `orcie plugin pack` will. */
    pack: () => { const p = run(); assert.equal(p.status, 0, p.stderr); return readFileSync(join(root, "dist", `${FOLDER}.orcieplugin`)); },
    /** releases/<version>.sig for the folder as it is now (or for `bytes`), and author.json on first use, as `orcie plugin publish` will. */
    sign: ({ key = author, version = r.manifest().version, bytes = r.pack() } = {}) => {
      const sig = signPackage({ id: r.manifest().id, version, bytes, privateKey: key });
      mkdirSync(join(dir, "releases"), { recursive: true });
      writeFileSync(join(dir, "releases", `${version}.sig`), encodeSignatureFile(sig));
      if (!existsSync(join(dir, "author.json"))) writeFileSync(join(dir, "author.json"), `${JSON.stringify({ key: sig.author.key })}\n`);
      return sig;
    },
    /** check-all --base <ref> on the folder. */
    check: (base = "main") => run("--base", base),
  };
  r.commit("base");
  return r;
}
const ok = (r) => { assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^ok {3}releases: 1 folder\(s\) against /m); };
const refused = (r, re) => { assert.equal(r.status, 1, r.stdout); assert.match(r.stderr, re); };
const work = (r) => { r.git("checkout", "-q", "-b", `pr-${Math.random().toString(36).slice(2)}`); };

test("a PR that publishes nothing passes; one that signs the rebuilt package publishes it", () => {
  const r = repoCopy("publish");
  work(r);
  ok(r.check());
  r.sign();
  const out = r.check();
  ok(out);
  assert.match(out.stdout, /^note plugins\/webhook-notify: publishes webhook 1\.0\.0$/m);
});

test("a .sig must sign the package rebuilt from the PR's source, not bytes the author built elsewhere", () => {
  const r = repoCopy("other-bytes");
  work(r);
  r.sign({ bytes: Buffer.concat([r.pack(), Buffer.from([0])]) });
  refused(r.check(), /releases\/1\.0\.0\.sig doesn't sign the package rebuilt from this source: author_signature_invalid/);
  // Signed, then the code changed in the same PR: the same refusal.
  r.sign();
  appendFileSync(join(r.dir, "main.js"), "\n// changed after signing\n");
  refused(r.check(), /doesn't sign the package rebuilt from this source/);
});

test("once a version is published, changing the code needs a new version, and the §4.2 version rules hold", () => {
  const r = repoCopy("versions");
  r.sign();
  r.commit("publish 1.0.0");
  work(r);
  appendFileSync(join(r.dir, "main.js"), "\n// a fix\n");
  refused(r.check(), /the source changed, but version 1\.0\.0 is already published with other bytes: change the version/);
  r.setManifest({ version: "1.0.1" });
  ok(r.check()); // a new unsigned version is fine on a PR: it just isn't listed
  r.sign();
  ok(r.check());

  // Only the manifest's version can gain a .sig.
  r.sign({ version: "1.0.2" });
  refused(r.check(), /releases\/1\.0\.2\.sig is new, but the manifest's version is 1\.0\.1: only the version being published can gain a \.sig/);
  rmSync(join(r.dir, "releases", "1.0.2.sig"));
  r.sign({ version: "1.0.1-beta.1" });
  refused(r.check(), /releases\/1\.0\.1-beta\.1\.sig isn't named <version>\.sig for a release version/);
  rmSync(join(r.dir, "releases", "1.0.1-beta.1.sig"));

  // Nothing goes backwards inside a major, and a new major is higher than everything.
  rmSync(join(r.dir, "releases", "1.0.1.sig"));
  r.setManifest({ version: "0.9.0" });
  r.sign();
  refused(r.check(), /version 0\.9\.0 must be higher than the published 1\.0\.0 \(plugin-store\.md §4\.2\)/);
  rmSync(join(r.dir, "releases", "0.9.0.sig"));
  r.setManifest({ version: "2.0.0" });
  r.sign();
  ok(r.check());
  r.commit("publish 2.0.0");
  const base = r.git("rev-parse", "HEAD").trim();
  // A 1.x fix after 2.0.0 is allowed, but it must be higher than every published 1.x.
  r.setManifest({ version: "1.4.1" });
  r.sign();
  ok(r.check(base));
});

test("the author key: every .sig is signed by author.json's key, and that key is pinned once published", () => {
  const r = repoCopy("key");
  work(r);
  r.sign({ key: other });
  writeFileSync(join(r.dir, "author.json"), `${JSON.stringify({ key: parseSignatureFile(encodeSignatureFile(signPackage({ id: "webhook", version: "1.0.0", bytes: Buffer.alloc(1), privateKey: author }))).author.key })}\n`);
  refused(r.check(), /releases\/1\.0\.0\.sig is signed by \S+, not the key in author\.json/);
  rmSync(join(r.dir, "author.json"));
  refused(r.check(), /author\.json with the author's public key \(`key`\) is missing or unreadable/);

  r.sign({ key: author });
  const published = r.commit("publish 1.0.0");
  r.setManifest({ version: "1.1.0" });
  rmSync(join(r.dir, "author.json"));
  const sig = r.sign({ key: other });
  assert.equal(JSON.parse(readFileSync(join(r.dir, "author.json"), "utf8")).key, sig.author.key);
  refused(r.check(published), /author\.json's key changed from \S+: the first publish pins it/);
});

test("a published .sig may only gain Orcie's counter-signature; removing one pulls the version for good", () => {
  const r = repoCopy("countersign");
  const bytes = r.pack();
  const sig = r.sign({ bytes });
  r.commit("publish 1.0.0");
  work(r);
  const counter = countersignPackage({ id: "webhook", version: "1.0.0", bytes, signature: sig, kid: "orcie-2026", privateKey: orcie });
  writeFileSync(join(r.dir, "releases", "1.0.0.sig"), encodeSignatureFile(counter));
  const out = r.check();
  ok(out);
  assert.match(out.stdout, /^note plugins\/webhook-notify: releases\/1\.0\.0\.sig has a new Orcie counter-signature$/m);
  // Swapping the author's own signature isn't a counter-signature.
  const forged = { ...counter, author: { ...counter.author, sig: signPackage({ id: "webhook", version: "1.0.0", bytes: Buffer.alloc(1), privateKey: author }).author.sig } };
  writeFileSync(join(r.dir, "releases", "1.0.0.sig"), encodeSignatureFile(forged));
  refused(r.check(), /releases\/1\.0\.0\.sig changed its author signature/);

  // Pull 1.0.0, then try to bring it back with other code: a pulled version stays used.
  rmSync(join(r.dir, "releases", "1.0.0.sig"));
  const pulled = r.check();
  ok(pulled);
  assert.match(pulled.stdout, /^note plugins\/webhook-notify: releases\/1\.0\.0\.sig is removed, so webhook 1\.0\.0 is pulled$/m);
  const pulledAt = r.commit("pull 1.0.0");
  appendFileSync(join(r.dir, "main.js"), "\n// other code\n");
  r.sign();
  refused(r.check(pulledAt), /version 1\.0\.0 was published before and pulled: publish it as a new version/);
});

test("a published plugin keeps its id, and a bad --base is a clear failure", () => {
  const r = repoCopy("id");
  r.sign();
  r.commit("publish 1.0.0");
  work(r);
  r.setManifest({ id: "webhook-2", version: "1.1.0" });
  refused(r.check(), /the id changed from "webhook" to "webhook-2": a published plugin keeps its id/);
  refused(r.check("no-such-ref"), /can't find the merge base of no-such-ref and HEAD/);
});
