// node --test tools/test/*.test.mjs: the merge side of plugin-store.md §4.3. tools/sign-index.mjs (index.json.sig, §2.3),
// tools/countersign.mjs (Orcie's counter-signature on a .sig), tools/release.mjs and .github/workflows/release.yml (the releases and the
// `store` assets on merge). Every key here is a throwaway made by the test. Needs the plugin SDK, found the way check-all finds it
// (ORCIE_DIR, default ../orcie). [automapal-orcie-frontend]
import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import assert from "node:assert/strict";

const repo = resolve(import.meta.dirname, "..", "..");
const orcieDir = resolve(process.env.ORCIE_DIR ?? join(repo, "..", "orcie"));
const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
assert.ok(existsSync(sdkEntry), `these tests need the plugin SDK at ${sdkEntry}: set ORCIE_DIR (see tools/check-all.mjs)`);
const sdk = await import(pathToFileURL(sdkEntry).href);
const { encodeSignatureFile, signPackage, parseSignatureFile, verifyPackageSignatures, ed25519Raw } = sdk;

const scratch = mkdtempSync(join(tmpdir(), "orcie-merge-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const { NODE_TEST_CONTEXT, ORCIE_INDEX_KEY, ORCIE_INDEX_KEY_FILE, ORCIE_INDEX_KID, ORCIE_COUNTERSIGN_KEY, ORCIE_COUNTERSIGN_KEY_FILE, ORCIE_COUNTERSIGN_KID, ...parentEnv } = process.env;
const baseEnv = { ...parentEnv, ORCIE_DIR: orcieDir };
const run = (root, tool, args = [], env = {}) =>
  spawnSync(process.execPath, [join(root, "tools", tool), ...args], { encoding: "utf8", timeout: 60_000, env: { ...baseEnv, ...env } });
const pem = (privateKey) => privateKey.export({ format: "pem", type: "pkcs8" });

/** A copy of the repo's tools and plugins, packed by check-all. */
function packedCopy(name) {
  const root = join(scratch, name);
  for (const d of ["tools", "plugins"]) cpSync(join(repo, d), join(root, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  const r = run(root, "check-all.mjs");
  assert.equal(r.status, 0, r.stderr);
  return root;
}
const manifest = (root, folder) => JSON.parse(readFileSync(join(root, "plugins", folder, "orcie-plugin.json"), "utf8"));
/** Signs dist/<folder>.orcieplugin as `orcie plugin publish` will (§4.1). */
function sign(root, folder, privateKey, { version = manifest(root, folder).version, bytes } = {}) {
  const dir = join(root, "plugins", folder);
  bytes ??= readFileSync(join(root, "dist", `${folder}.orcieplugin`));
  mkdirSync(join(dir, "releases"), { recursive: true });
  const sig = signPackage({ id: manifest(root, folder).id, version, bytes, privateKey });
  writeFileSync(join(dir, "releases", `${version}.sig`), encodeSignatureFile(sig));
  if (!existsSync(join(dir, "author.json"))) writeFileSync(join(dir, "author.json"), `${JSON.stringify({ key: sig.author.key })}\n`);
  return sig;
}

/** The server's check of index.json.sig, as validateIndex does it (automapal/orcie#1574, plugin-store.md §2.3). */
function serverAccepts(indexBytes, sigBytes, publicKey) {
  const s = JSON.parse(Buffer.from(sigBytes).toString("utf8"));
  const j = JSON.parse(Buffer.from(indexBytes).toString("utf8"));
  if (Object.keys(s).sort().join() !== "kid,sig,v" || s.v !== 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(s.kid)) return false;
  const raw = Buffer.from(s.sig, "base64url");
  if (raw.length !== 64 || raw.toString("base64url") !== s.sig) return false;
  return verify(null, Buffer.from(`orcie-plugin-index/v1\n${j.seq}\n${sha256(indexBytes)}`), publicKey, raw);
}

test("sign-index signs dist/index.json in the §2.3 form the server verifies, with the key from the environment or a file", async () => {
  const { signIndex, indexMessage } = await import("../sign-index.mjs");
  assert.equal(indexMessage(7, "ab".repeat(32)), `orcie-plugin-index/v1\n7\n${"ab".repeat(32)}`);
  const root = packedCopy("sign-index");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const indexPath = join(root, "dist", "index.json");
  const sigPath = `${indexPath}.sig`;

  const r = run(root, "sign-index.mjs", ["--kid", "index-2026"], { ORCIE_INDEX_KEY: pem(privateKey) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `ok   dist/index.json.sig: seq 1, kid index-2026, public key ${ed25519Raw(publicKey)}\n`);
  const sigBytes = readFileSync(sigPath);
  assert.match(sigBytes.toString(), /^\{"v":1,"kid":"index-2026","sig":"[A-Za-z0-9_-]{86}"\}\n$/);
  assert.ok(serverAccepts(readFileSync(indexPath), sigBytes, publicKey));
  // The signed line holds the seq: the same bytes under another seq don't verify, nor do other bytes.
  const s = JSON.parse(sigBytes);
  assert.ok(!verify(null, Buffer.from(indexMessage(2, sha256(readFileSync(indexPath)))), publicKey, Buffer.from(s.sig, "base64url")));
  assert.ok(!serverAccepts(Buffer.concat([readFileSync(indexPath), Buffer.from(" ")]), sigBytes, publicKey));
  // The same signature from a function call, and from a key file with the kid in the environment (Ed25519 signs deterministically).
  assert.deepEqual(signIndex({ indexBytes: readFileSync(indexPath), kid: "index-2026", privateKey }), s);
  const keyFile = join(scratch, "index-key.pem");
  writeFileSync(keyFile, pem(privateKey), { mode: 0o600 });
  rmSync(sigPath);
  assert.equal(run(root, "sign-index.mjs", [], { ORCIE_INDEX_KEY_FILE: keyFile, ORCIE_INDEX_KID: "index-2026" }).status, 0);
  assert.deepEqual(readFileSync(sigPath), sigBytes);
  // --index signs another file, next to which the .sig goes.
  writeFileSync(join(scratch, "other.json"), `${JSON.stringify({ v: 1, seq: 9, generatedAt: "x", expiresAt: "y", plugins: [] })}\n`);
  assert.equal(run(root, "sign-index.mjs", ["--index", join(scratch, "other.json"), "--kid", "k"], { ORCIE_INDEX_KEY: pem(privateKey) }).status, 0);
  assert.ok(serverAccepts(readFileSync(join(scratch, "other.json")), readFileSync(join(scratch, "other.json.sig")), publicKey));
});

test("sign-index never takes the key from argv, and refuses a missing, doubled or wrong key, a bad kid or a bad index", () => {
  const root = packedCopy("sign-index-refuses");
  const { privateKey } = generateKeyPairSync("ed25519");
  const key = pem(privateKey);
  const keyFile = join(scratch, "refuse-key.pem");
  writeFileSync(keyFile, key);
  const fails = (args, env, re, status = 2) => {
    const r = run(root, "sign-index.mjs", args, env);
    assert.equal(r.status, status, r.stdout + r.stderr);
    assert.match(r.stderr, re);
    assert.ok(!existsSync(join(root, "dist", "index.json.sig")), "nothing is written on a refusal");
  };
  const argvOnly = /the index key is read only from ORCIE_INDEX_KEY or ORCIE_INDEX_KEY_FILE, never from the command line/;
  fails(["--kid", "k", "--key", key], {}, argvOnly);
  fails(["--kid", "k", "--key-file", keyFile], {}, argvOnly);
  fails(["--kid", "k", key], { ORCIE_INDEX_KEY: key }, argvOnly); // a PEM pasted as an argument, even with the env set
  fails(["--kid", "k"], {}, /no index key: set ORCIE_INDEX_KEY \(the PEM text\) or ORCIE_INDEX_KEY_FILE \(a path to it\)/);
  fails(["--kid", "k"], { ORCIE_INDEX_KEY: key, ORCIE_INDEX_KEY_FILE: keyFile }, /set ORCIE_INDEX_KEY or ORCIE_INDEX_KEY_FILE, not both/);
  fails(["--kid", "k"], { ORCIE_INDEX_KEY_FILE: join(scratch, "missing.pem") }, /can't read ORCIE_INDEX_KEY_FILE/);
  fails(["--kid", "k"], { ORCIE_INDEX_KEY: "not a key" }, /ORCIE_INDEX_KEY isn't a PEM Ed25519 private key/);
  fails(["--kid", "k"], { ORCIE_INDEX_KEY: pem(generateKeyPairSync("x25519").privateKey) }, /ORCIE_INDEX_KEY isn't a PEM Ed25519 private key/);
  fails(["--kid", "k"], { ORCIE_INDEX_KEY: privateKey.export({ format: "pem", type: "pkcs8" }).toString().replace("PRIVATE", "PUBLIC") }, /isn't a PEM Ed25519 private key/);
  fails([], { ORCIE_INDEX_KEY: key }, /no kid: pass --kid or set ORCIE_INDEX_KID/);
  fails(["--kid", "bad kid"], { ORCIE_INDEX_KEY: key }, /the kid must be 1 to 64 of A-Z a-z 0-9 _ -/);
  fails(["--kid", "k", "--seq", "3"], { ORCIE_INDEX_KEY: key }, /unknown argument --seq/);
  writeFileSync(join(scratch, "bad.json"), JSON.stringify({ v: 1, seq: -1 }));
  const r = run(root, "sign-index.mjs", ["--index", join(scratch, "bad.json"), "--kid", "k"], { ORCIE_INDEX_KEY: key });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /bad\.json has no seq \(a whole number, 0 or more\)/);
  assert.ok(!existsSync(join(scratch, "bad.json.sig")));
});

test("countersign adds orcie to releases/<v>.sig; the author part, the package bytes and the digest stay the same", () => {
  const root = packedCopy("countersign");
  const author = generateKeyPairSync("ed25519");
  const orcie = generateKeyPairSync("ed25519");
  const sigPath = join(root, "plugins", "webhook-notify", "releases", "1.0.0.sig");
  const pkgPath = join(root, "dist", "webhook-notify.orcieplugin");
  const before = sign(root, "webhook-notify", author.privateKey);
  const bytes = readFileSync(pkgPath);
  const env = { ORCIE_COUNTERSIGN_KEY: pem(orcie.privateKey) };

  const r = run(root, "countersign.mjs", ["webhook-notify", "--kid", "orcie-2027"], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `ok   plugins/webhook-notify/releases/1.0.0.sig: webhook 1.0.0 counter-signed by orcie-2027, sha256 ${sha256(bytes)}\n`);
  const after = parseSignatureFile(readFileSync(sigPath));
  assert.deepEqual(after.author, before.author);
  assert.deepEqual(Object.keys(after), ["v", "author", "orcie"]);
  assert.equal(after.orcie.kid, "orcie-2027");
  assert.deepEqual(readFileSync(pkgPath), bytes);
  assert.deepEqual(readFileSync(sigPath), Buffer.from(encodeSignatureFile(after)));
  const check = (orcieKeys) => verifyPackageSignatures({ id: "webhook", version: "1.0.0", digest: sha256(bytes), signature: readFileSync(sigPath), orcieKeys });
  assert.deepEqual(check([{ kid: "orcie-2027", key: orcie.publicKey }]), { ok: true, badge: "verified", authorKey: before.author.key, orcieKid: "orcie-2027" });
  assert.equal(check([]).badge, "unverified"); // without the Orcie key it is still the author's valid signature

  // The index lists it with the same sha256 and size, and the counter-signed sig.
  assert.equal(run(root, "build-index.mjs").status, 0);
  const v = JSON.parse(readFileSync(join(root, "dist", "index.json"), "utf8")).plugins[0].versions[0];
  assert.deepEqual([v.sha256, v.size, v.sig], [sha256(bytes), bytes.length, after]);

  // An older version's bytes come from its release asset, with --package; the kid can come from the environment. Signing again with
  // a new key replaces the orcie part.
  const asset = join(scratch, "webhook-1.0.0.orcieplugin");
  cpSync(pkgPath, asset);
  const other = generateKeyPairSync("ed25519");
  const r2 = run(root, "countersign.mjs", ["webhook-notify", "--version", "1.0.0", "--package", asset], { ORCIE_COUNTERSIGN_KEY: pem(other.privateKey), ORCIE_COUNTERSIGN_KID: "orcie-2028" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /^note .*replaces the counter-signature by orcie-2027$/m);
  assert.deepEqual(parseSignatureFile(readFileSync(sigPath)).author, before.author);
  assert.equal(verifyPackageSignatures({ id: "webhook", version: "1.0.0", digest: sha256(bytes), signature: readFileSync(sigPath), orcieKeys: [{ kid: "orcie-2028", key: other.publicKey }] }).badge, "verified");
});

test("countersign refuses a .sig that doesn't sign the package, a version with no bytes, and a key on the command line", () => {
  const root = packedCopy("countersign-refuses");
  const author = generateKeyPairSync("ed25519");
  const orcie = generateKeyPairSync("ed25519");
  const env = { ORCIE_COUNTERSIGN_KEY: pem(orcie.privateKey), ORCIE_COUNTERSIGN_KID: "orcie-2027" };
  const sigPath = join(root, "plugins", "webhook-notify", "releases", "1.0.0.sig");
  const fails = (args, e, re, status) => {
    const before = existsSync(sigPath) ? readFileSync(sigPath) : undefined;
    const r = run(root, "countersign.mjs", args, e);
    assert.equal(r.status, status, r.stdout + r.stderr);
    assert.match(r.stderr, re);
    assert.deepEqual(existsSync(sigPath) ? readFileSync(sigPath) : undefined, before, "the .sig is untouched on a refusal");
  };
  fails(["webhook-notify"], env, /plugins\/webhook-notify has no releases\/1\.0\.0\.sig: the author signs first/, 1);
  const bytes = readFileSync(join(root, "dist", "webhook-notify.orcieplugin"));
  sign(root, "webhook-notify", author.privateKey, { bytes: Buffer.concat([bytes, Buffer.from([0])]) });
  fails(["webhook-notify"], env, /releases\/1\.0\.0\.sig doesn't sign dist\/webhook-notify\.orcieplugin: author_signature_invalid/, 1);
  sign(root, "webhook-notify", author.privateKey);
  sign(root, "webhook-notify", author.privateKey, { version: "0.9.0" });
  fails(["webhook-notify", "--version", "0.9.0"], env, /0\.9\.0 isn't the current version, so pass its package with --package <file>/, 2);
  fails(["webhook-notify", "--key", pem(orcie.privateKey)], env, /the Orcie key is read only from ORCIE_COUNTERSIGN_KEY or ORCIE_COUNTERSIGN_KEY_FILE, never from the command line/, 2);
  fails(["webhook-notify"], { ORCIE_COUNTERSIGN_KID: "orcie-2027" }, /no Orcie key: set ORCIE_COUNTERSIGN_KEY/, 2);
  fails(["webhook-notify", "--kid", "no/slash"], env, /the kid must be 1 to 64 of A-Z a-z 0-9 _ -/, 2);
  fails(["nope"], env, /no plugin folder plugins\/nope/, 2);
  fails([], env, /usage: node tools\/countersign\.mjs <folder>/, 2);
});

/** A stand-in for the gh CLI: releases are folders under FAKE_GH, and each call is logged. */
function fakeGh() {
  const dir = mkdtempSync(join(scratch, "gh-"));
  const bin = join(dir, "gh.mjs");
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
const state = join(process.env.FAKE_GH, "releases");
const [cmd, sub, tag, ...rest] = process.argv.slice(2);
appendFileSync(join(process.env.FAKE_GH, "log"), JSON.stringify([cmd, sub, tag, ...rest]) + "\\n");
const at = join(state, tag ?? "");
const files = (args) => { const out = []; for (let i = 0; i < args.length; i++) { if (args[i].startsWith("--")) { if (!["--clobber"].includes(args[i])) i++; } else out.push(args[i]); } return out; };
const opt = (n) => rest[rest.indexOf(n) + 1];
if (cmd !== "release") process.exit(9);
if (sub === "view") {
  if (!existsSync(at)) { console.error("release not found"); process.exit(1); }
  console.log(JSON.stringify({ tagName: tag, assets: readdirSync(at).sort().map((name) => ({ name })) }));
} else if (sub === "create") {
  if (existsSync(at)) { console.error("a release with the same tag name already exists"); process.exit(1); }
  mkdirSync(at, { recursive: true });
  for (const f of files(rest)) copyFileSync(f, join(at, basename(f)));
} else if (sub === "upload") {
  if (!existsSync(at)) { console.error("release not found"); process.exit(1); }
  for (const f of files(rest)) {
    if (existsSync(join(at, basename(f))) && !rest.includes("--clobber")) { console.error("asset already exists"); process.exit(1); }
    copyFileSync(f, join(at, basename(f)));
  }
} else if (sub === "download") {
  const name = opt("-p");
  if (!existsSync(join(at, name))) { console.error("no assets match the file pattern"); process.exit(1); }
  mkdirSync(opt("-D"), { recursive: true });
  copyFileSync(join(at, name), join(opt("-D"), name));
} else process.exit(9);
`);
  chmodSync(bin, 0o755);
  mkdirSync(join(dir, "releases"));
  return {
    env: { GH: bin, FAKE_GH: dir, GITHUB_SHA: "c0ffee" },
    asset: (tag, name) => { const p = join(dir, "releases", tag, name); return existsSync(p) ? readFileSync(p) : undefined; },
    assets: (tag) => (existsSync(join(dir, "releases", tag)) ? readdirSync(join(dir, "releases", tag)).sort() : undefined),
    calls: () => (existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []).filter((c) => c[1] !== "view" && c[1] !== "download"),
    reset: () => rmSync(join(dir, "log"), { force: true }),
  };
}

test("release.mjs makes the <id>-v<version> releases, rebuilds the index with seq + 1, signs it and replaces the store assets", () => {
  const root = packedCopy("release");
  const gh = fakeGh();
  const author = generateKeyPairSync("ed25519");
  const index = generateKeyPairSync("ed25519");
  const orcie = generateKeyPairSync("ed25519");
  const keyEnv = { ...gh.env, ORCIE_INDEX_KEY: pem(index.privateKey), ORCIE_INDEX_KID: "index-2026" };
  const release = (env, ...args) => run(root, "release.mjs", ["--now", "2026-12-27T08:00:00Z", ...args], env);

  // Nothing signed yet: no version release, and a first store release with an empty seq 1 index.
  let r = release(keyEnv);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(gh.assets("store"), ["index.json", "index.json.sig"]);
  assert.ok(serverAccepts(gh.asset("store", "index.json"), gh.asset("store", "index.json.sig"), index.publicKey));
  assert.equal(JSON.parse(gh.asset("store", "index.json")).seq, 1);

  // A signed version: its release has the package and the .sig under the §2.1 names, and the next index has seq 2 and lists it.
  sign(root, "webhook-notify", author.privateKey);
  const bytes = readFileSync(join(root, "dist", "webhook-notify.orcieplugin"));
  gh.reset();
  r = release(keyEnv);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok {3}release webhook-v1\.0\.0: created with webhook-1\.0\.0\.orcieplugin and webhook-1\.0\.0\.sig$/m);
  assert.match(r.stdout, /^ok {3}release store: index\.json seq 2 and index\.json\.sig replaced$/m);
  assert.deepEqual(gh.assets("webhook-v1.0.0"), ["webhook-1.0.0.orcieplugin", "webhook-1.0.0.sig"]);
  assert.deepEqual(gh.asset("webhook-v1.0.0", "webhook-1.0.0.orcieplugin"), bytes);
  assert.deepEqual(gh.asset("webhook-v1.0.0", "webhook-1.0.0.sig"), readFileSync(join(root, "plugins", "webhook-notify", "releases", "1.0.0.sig")));
  const created = gh.calls().find((c) => c[1] === "create");
  assert.deepEqual(created.slice(0, 3), ["release", "create", "webhook-v1.0.0"]);
  assert.equal(created[created.indexOf("--target") + 1], "c0ffee");
  const idx = JSON.parse(gh.asset("store", "index.json"));
  assert.equal(idx.seq, 2);
  const listed = idx.plugins[0].versions[0];
  assert.equal(listed.url, "https://github.com/automapal/orcie-plugins/releases/download/webhook-v1.0.0/webhook-1.0.0.orcieplugin");
  assert.equal(listed.sha256, sha256(bytes));
  assert.ok(serverAccepts(gh.asset("store", "index.json"), gh.asset("store", "index.json.sig"), index.publicKey));
  // The version release comes before the index that points at it.
  assert.deepEqual(gh.calls().map((c) => c[2]), ["webhook-v1.0.0", "store"]);

  // A rerun with nothing changed uploads no version asset, and the index still goes up by one.
  gh.reset();
  assert.equal(release(keyEnv).status, 0);
  assert.deepEqual(gh.calls().map((c) => [c[1], c[2]]), [["upload", "store"]]);
  assert.equal(JSON.parse(gh.asset("store", "index.json")).seq, 3);

  // After a counter-signature only the .sig asset is replaced; the package asset keeps its bytes.
  const cs = run(root, "countersign.mjs", ["webhook-notify", "--kid", "orcie-2027"], { ORCIE_COUNTERSIGN_KEY: pem(orcie.privateKey) });
  assert.equal(cs.status, 0, cs.stderr);
  gh.reset();
  r = release(keyEnv);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ok {3}release webhook-v1\.0\.0: webhook-1\.0\.0\.sig replaced$/m);
  const up = gh.calls().find((c) => c[2] === "webhook-v1.0.0");
  assert.deepEqual([up[1], up.includes("--clobber"), up.filter((a) => a.endsWith(".orcieplugin"))], ["upload", true, []]);
  assert.deepEqual(gh.asset("webhook-v1.0.0", "webhook-1.0.0.orcieplugin"), bytes);
  assert.equal(parseSignatureFile(gh.asset("webhook-v1.0.0", "webhook-1.0.0.sig")).orcie.kid, "orcie-2027");
  const v4 = JSON.parse(gh.asset("store", "index.json"));
  assert.deepEqual([v4.seq, v4.plugins[0].versions[0].sha256, v4.plugins[0].versions[0].sig.orcie.kid], [4, sha256(bytes), "orcie-2027"]);
});

test("release.mjs skips index signing with a clear line when the secret is missing, and leaves the store release alone", () => {
  const root = packedCopy("release-nokey");
  const gh = fakeGh();
  const author = generateKeyPairSync("ed25519");
  sign(root, "webhook-notify", author.privateKey);
  const r = run(root, "release.mjs", [], gh.env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^note skipping index signing: the ORCIE_INDEX_KEY secret isn't set, so the store release keeps its index \(plugin-store\.md §9, choice 2\)$/m);
  // The version release is still made: it is only listed once a signed index names it.
  assert.deepEqual(gh.assets("webhook-v1.0.0"), ["webhook-1.0.0.orcieplugin", "webhook-1.0.0.sig"]);
  assert.equal(gh.assets("store"), undefined);
  assert.deepEqual(gh.calls().map((c) => c[2]), ["webhook-v1.0.0"]);

  // A .sig for a version with no release and no bytes here (it isn't the manifest's version) fails before any index is made.
  sign(root, "webhook-notify", author.privateKey, { version: "0.9.0" });
  const r2 = run(root, "release.mjs", [], gh.env);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /^FAIL plugins\/webhook-notify: releases\/0\.9\.0\.sig has no release webhook-v0\.9\.0 and isn't the current version, so there are no bytes to publish$/m);
  // A gh failure other than "not found" stops the run.
  rmSync(join(root, "plugins", "webhook-notify", "releases", "0.9.0.sig"));
  const r3 = run(root, "release.mjs", [], { ...gh.env, GH: join(scratch, "no-such-gh") });
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /^FAIL gh release view webhook-v1\.0\.0:/m);
});

test(".github/workflows/release.yml runs on merge, checks, then runs release.mjs with the secret only there; actions are pinned", () => {
  const yml = readFileSync(join(repo, ".github", "workflows", "release.yml"), "utf8");
  assert.match(yml, /^# \S.*\[automapal-orcie-frontend\]/);
  assert.match(yml, /^on:\n {2}push:\n {4}branches: \[main\]\n/m);
  assert.doesNotMatch(yml, /pull_request/);
  assert.match(yml, /^permissions:\n {2}contents: write\n/m);
  assert.match(yml, /cancel-in-progress: false/);
  for (const [, ref] of yml.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/, "every action is pinned to a commit sha");
  assert.match(yml, /node tools\/check-all\.mjs --base "\$BASE"/);
  assert.match(yml, /node tools\/release\.mjs\n/);
  // The secret is named once, in the step that signs, never echoed.
  assert.equal([...yml.matchAll(/secrets\./g)].length, 1);
  assert.match(yml, /ORCIE_INDEX_KEY: \$\{\{ secrets\.ORCIE_INDEX_KEY \}\}/);
  assert.match(yml, /ORCIE_INDEX_KID: \$\{\{ vars\.ORCIE_INDEX_KID \}\}/);
  assert.match(yml, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(yml, /echo[^\n]*ORCIE_INDEX_KEY/);
  // No key file is committed anywhere in the repo.
  const tracked = spawnSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" }).stdout.split("\n");
  assert.deepEqual(tracked.filter((f) => /\.(pem|key)$/.test(f)), []);
  for (const f of tracked.filter((f) => f && existsSync(join(repo, f)))) assert.doesNotMatch(readFileSync(join(repo, f), "utf8"), /-----BEGIN [A-Z ]*PRIVATE KEY-----/, f);
});
