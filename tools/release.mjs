// The merge side of the store (automapal/orcie#1538 §4.3, docs/design/plugin-store.md §2): publishes what main now signs.
// .github/workflows/release.yml runs it on every push to main, after `check-all --base`. [automapal-orcie-frontend]
//
//   GH_REPO=automapal/orcie-plugins GH_TOKEN=… ORCIE_INDEX_KEY=… ORCIE_INDEX_KID=index-2027 node tools/release.mjs [--now <ISO time>]
//
// 1. Version releases. For each plugins/<folder>/releases/<version>.sig, the release <id>-v<version> holds <id>-<version>.orcieplugin
//    and <id>-<version>.sig (§2.1 names, the URLs build-index lists).
//    - No release yet, and it is the manifest's version: it is created from dist/<folder>.orcieplugin and the .sig.
//    - No release yet, and an older version: a FAIL, since its bytes aren't here (a release is never rebuilt from other bytes).
//    - A release: its package must have the bytes the index lists, and its .sig asset is replaced only when the .sig changed (a
//      counter-signature from tools/countersign.mjs); the package asset is never uploaded again.
// 2. The index. The `store` release's index.json is the previous index, so build-index's seq goes up by one; the new one is signed
//    with tools/sign-index.mjs and index.json and index.json.sig replace the store assets. With no ORCIE_INDEX_KEY secret (the owner
//    hasn't made the key yet, §9 choice 2) signing is skipped with a note and the store release is left as it is.
// Everything is checked, and the index built, before anything is uploaded; the version releases go up before the index that names
// them. The gh CLI does the uploads (GH overrides its path, as the tests do).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { listed, writeIndex } from "./build-index.mjs";
import { KID, readKey, signIndex } from "./sign-index.mjs";

const STORE = "store";
const SKIP = "note skipping index signing: the ORCIE_INDEX_KEY secret isn't set, so the store release keeps its index (plugin-store.md §9, choice 2)";

// The real path of argv[1]: import.meta.url is always the real path, so through a symlinked path (macOS's /var is /private/var)
// a plain compare never matches and the CLI would exit 0 having done nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const usage = (msg) => { console.error(msg); process.exit(2); };
  const fail = (msg) => { console.error(`FAIL ${msg}`); process.exit(1); };
  let now = new Date();
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--now" || args[i + 1] === undefined) usage("usage: node tools/release.mjs [--now <ISO time>]");
    now = new Date(args[++i]);
    if (Number.isNaN(now.getTime())) usage("--now must be an ISO time");
  }

  // The key first, so a bad secret stops the run before anything is published.
  let privateKey;
  try { privateKey = readKey(process.env, "ORCIE_INDEX_KEY", "index key"); } catch (e) { usage(e.message); }
  const kid = process.env.ORCIE_INDEX_KID || undefined;
  if (privateKey && (kid === undefined || !KID.test(kid))) usage("ORCIE_INDEX_KID must be set to the key's kid (1 to 64 of A-Z a-z 0-9 _ -)");

  const orcieDir = resolve(process.env.ORCIE_DIR ?? join(root, "..", "orcie"));
  const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
  if (!existsSync(sdkEntry)) usage(`can't find the plugin SDK at ${sdkEntry}. See tools/check-all.mjs.`);
  const sdk = await import(pathToFileURL(sdkEntry).href);

  const dist = join(root, "dist");
  const work = join(dist, "release");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const ghBin = process.env.GH || "gh";
  const gh = (...a) => {
    const r = spawnSync(ghBin, a, { encoding: "utf8", timeout: 300_000 });
    return { ok: r.status === 0, out: r.stdout ?? "", err: (r.stderr || r.error?.message || `exit ${r.status}`).trim() };
  };
  const ghOrFail = (...a) => { const r = gh(...a); if (!r.ok) fail(`gh ${a.slice(0, 3).join(" ")}: ${r.err}`); return r; };
  /** The release's asset names, or undefined when there is no such release. */
  const view = (tag) => {
    const r = gh("release", "view", tag, "--json", "tagName,assets");
    if (r.ok) { try { return JSON.parse(r.out).assets.map((a) => a.name); } catch { fail(`gh release view ${tag}: unreadable output`); } }
    if (/not found/i.test(r.err)) return undefined;
    fail(`gh release view ${tag}: ${r.err}`);
  };
  const download = (tag, name) => {
    const to = mkdtempSync(join(work, "dl-"));
    ghOrFail("release", "download", tag, "-p", name, "-D", to);
    return readFileSync(join(to, name));
  };
  const target = process.env.GITHUB_SHA ? ["--target", process.env.GITHUB_SHA] : [];

  // 1. Plan the version releases.
  const pluginsDir = join(root, "plugins");
  const folders = readdirSync(pluginsDir).filter((n) => statSync(join(pluginsDir, n)).isDirectory()).sort();
  const plan = [];
  for (const folder of folders) {
    const dir = join(pluginsDir, folder);
    const releases = join(dir, "releases");
    if (!existsSync(releases)) continue;
    const m = JSON.parse(readFileSync(join(dir, "orcie-plugin.json"), "utf8"));
    for (const f of readdirSync(releases).filter((n) => n.endsWith(".sig")).sort()) {
      const version = f.slice(0, -".sig".length);
      const tag = `${m.id}-v${version}`;
      const pkgName = `${m.id}-${version}.orcieplugin`;
      const sigName = `${m.id}-${version}.sig`;
      const sig = readFileSync(join(releases, f));
      const assets = view(tag);
      const stage = join(work, tag);
      mkdirSync(stage, { recursive: true });
      writeFileSync(join(stage, sigName), sig);
      if (assets === undefined) {
        if (version !== m.version) fail(`plugins/${folder}: releases/${f} has no release ${tag} and isn't the current version, so there are no bytes to publish`);
        const pkg = join(dist, `${folder}.orcieplugin`);
        if (!existsSync(pkg)) fail(`no dist/${folder}.orcieplugin: run node tools/check-all.mjs first`);
        copyFileSync(pkg, join(stage, pkgName));
        plan.push({ tag, create: [join(stage, pkgName), join(stage, sigName)], says: `created with ${pkgName} and ${sigName}` });
        continue;
      }
      if (!assets.includes(pkgName)) fail(`release ${tag} has no ${pkgName}`);
      if (version === m.version && !download(tag, pkgName).equals(readFileSync(join(dist, `${folder}.orcieplugin`)))) {
        fail(`plugins/${folder}: release ${tag} has other bytes than dist/${folder}.orcieplugin; a published version is never changed, so raise the version`);
      }
      const same = assets.includes(sigName) && download(tag, sigName).equals(sig);
      plan.push(same ? { tag, says: "unchanged" } : { tag, upload: [join(stage, sigName)], says: `${sigName} replaced` });
    }
  }

  // 2. Build the index on top of the published one. build-index checks every listed .sig against the bytes it lists.
  const storeAssets = view(STORE);
  let previous;
  if (storeAssets !== undefined) {
    if (!storeAssets.includes("index.json")) fail(`release ${STORE} has no index.json, so the next seq is unknown`);
    try { previous = JSON.parse(download(STORE, "index.json").toString("utf8")); } catch (e) { fail(`release ${STORE}'s index.json isn't JSON: ${e.message}`); }
  }
  const { index, problems, notes } = writeIndex({ root, folders, sdk, previous, now });
  for (const n of notes) console.log(`note ${n}`);
  for (const p of problems) console.error(`FAIL ${p}`);
  if (problems.length) process.exit(1);
  const indexPath = join(dist, "index.json");
  let sigPath;
  if (privateKey) {
    sigPath = `${indexPath}.sig`;
    writeFileSync(sigPath, `${JSON.stringify(signIndex({ indexBytes: readFileSync(indexPath), kid, privateKey }))}\n`);
  }

  // 3. Publish: versions first, then the index that names them.
  for (const p of plan) {
    if (p.create) ghOrFail("release", "create", p.tag, ...target, "--title", p.tag, "--notes", `${p.tag}: signed package and .sig (plugin-store.md §2.1).`, ...p.create);
    if (p.upload) ghOrFail("release", "upload", p.tag, "--clobber", ...p.upload);
    console.log(`ok   release ${p.tag}: ${p.says}`);
  }
  if (!privateKey) { console.log(SKIP); process.exit(0); }
  if (storeAssets === undefined) {
    ghOrFail("release", "create", STORE, ...target, "--title", "Plugin store index", "--notes", "The signed plugin store index (plugin-store.md §2.2, §2.3). Replaced on every merge.", indexPath, sigPath);
    console.log(`ok   release ${STORE}: created with index.json seq ${index.seq} and index.json.sig (${listed(index)})`);
  } else {
    ghOrFail("release", "upload", STORE, "--clobber", indexPath, sigPath);
    console.log(`ok   release ${STORE}: index.json seq ${index.seq} and index.json.sig replaced`);
    console.log(`note listed: ${listed(index)}`);
  }
}
