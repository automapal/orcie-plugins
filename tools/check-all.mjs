// Packs every plugins/<name>/ folder into dist/<name>.orcieplugin and checks it with @orcie/plugin-sdk, the same
// check Orcie runs at install. Then runs `npm test` in each folder that has a package.json with a test script.
//
//   node tools/check-all.mjs            # every folder
//   node tools/check-all.mjs hello-notify
//   node tools/check-all.mjs --base origin/main   # CI on a PR: also the release checks against the base (tools/check-release.mjs)
//
// For each folder it also runs `node try.mjs` if there is one. When every folder passes, it writes dist/index.json, the
// store's list (tools/build-index.mjs). Tests for the tools: node --test tools/test/*.test.mjs
//
// The SDK isn't on npm yet, so this loads it from an Orcie checkout: ORCIE_DIR (default ../orcie), built with
//   npm ci && npm run build -w @orcie/contract -w @orcie/plugin-sdk
// [automapal-orcie-be]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { listed, writeIndex } from "./build-index.mjs";
import { checkRelease } from "./check-release.mjs";

const root = resolve(import.meta.dirname, "..");
const orcieDir = resolve(process.env.ORCIE_DIR ?? join(root, "..", "orcie"));
const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
if (!existsSync(sdkEntry)) {
  console.error(`can't find the plugin SDK at ${sdkEntry}.\nSet ORCIE_DIR to an Orcie checkout and build it: npm ci && npm run build -w @orcie/contract -w @orcie/plugin-sdk`);
  process.exit(2);
}
const sdk = await import(pathToFileURL(sdkEntry).href);

// One packer: the SDK's packPlugin, the same code as `orcie plugin pack`, so CI rebuilds exactly the bytes an author
// signed (plugin-store.md §4.3) and the two can't drift. It fixes the order, owner and time, and leaves out the dev-only
// files (README, try.mjs, test/, releases/, author.json...), so the same folder always gives the same bytes. [automapal-orcie-be-2]
const { checkPackage, packPlugin, pluginFiles } = sdk;
if (typeof packPlugin !== "function" || typeof pluginFiles !== "function") {
  console.error(`the plugin SDK at ${sdkEntry} has no packPlugin/pluginFiles: it's older than Orcie's plugin CLI.\nUpdate that Orcie checkout to main and rebuild it: npm ci && npm run build -w @orcie/contract -w @orcie/plugin-sdk`);
  process.exit(2);
}

const pluginsDir = join(root, "plugins");
const args = process.argv.slice(2);
// --base <ref>: the commit a PR or push lands on, for the release checks (plugin-store.md §4.3). [automapal-orcie-be-4]
const baseAt = args.indexOf("--base");
const base = baseAt >= 0 ? args.splice(baseAt, 2)[1] : undefined;
if (baseAt >= 0 && !base) { console.error("--base needs a git ref, like origin/main"); process.exit(2); }
const wanted = args;
const folders = readdirSync(pluginsDir).filter((n) => statSync(join(pluginsDir, n)).isDirectory()).sort();
for (const w of wanted) if (!folders.includes(w)) { console.error(`no folder plugins/${w}`); process.exit(2); }

const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });
// The id each folder's manifest claims, read from every folder even when only some are named, so
// `check-all.mjs <name>` catches a copied id the same way the full CI run does. [automapal-orcie-fe-2]
const idFolders = new Map();
for (const f of folders) {
  let id;
  try { id = JSON.parse(readFileSync(join(pluginsDir, f, "orcie-plugin.json"), "utf8")).id; } catch { continue; }
  if (typeof id === "string") idFolders.set(id, [...(idFolders.get(id) ?? []), f]);
}
let failed = 0;
const packed = new Map(); // folder -> { bytes, manifest }, for the release checks
for (const folder of wanted.length ? wanted : folders) {
  const dir = join(pluginsDir, folder);
  const fail = (msg) => { console.error(`FAIL plugins/${folder}: ${msg}`); failed++; };
  if (!existsSync(join(dir, "orcie-plugin.json"))) { fail("no orcie-plugin.json"); continue; }
  const files = pluginFiles(dir);
  const out = join(dist, `${folder}.orcieplugin`);
  const bytes = Buffer.from(packPlugin(dir));
  writeFileSync(out, bytes);
  const r = checkPackage(bytes);
  if (!r.ok) {
    fail(`refused: ${r.code}${r.problems ? "" : ` ${r.detail ?? ""}`}`);
    for (const p of r.problems ?? []) console.error(`  ${p.path}: ${p.message}`);
    continue;
  }
  const { id, version } = r.manifest;
  packed.set(folder, { bytes, manifest: r.manifest });
  const others = (idFolders.get(id) ?? []).filter((f) => f !== folder);
  if (others.length) { fail(`id "${id}" is also used by ${others.map((f) => `plugins/${f}`).join(", ")}`); continue; }
  console.log(`ok   plugins/${folder}: ${id} ${version}, ${r.files.length} files (${files.join(", ")}), sha256 ${r.digest.slice(0, 12)}`);

  // try.mjs refuses a port the manifest doesn't list, as Orcie does, so a missed rename fails here. [automapal-orcie-fe-3]
  if (existsSync(join(dir, "try.mjs"))) {
    const t = spawnSync(process.execPath, ["try.mjs"], { cwd: dir, encoding: "utf8", timeout: 15_000 });
    if (t.status !== 0) { fail(`node try.mjs failed\n${(t.stderr || t.stdout).trim().replace(/^/gm, "  ")}`); continue; }
    console.log(`ok   plugins/${folder}: node try.mjs`);
  }

  const pkgPath = join(dir, "package.json");
  if (existsSync(pkgPath) && JSON.parse(readFileSync(pkgPath, "utf8")).scripts?.test) {
    try {
      execFileSync("npm", ["test", "--silent"], { cwd: dir, stdio: "inherit", env: { ...process.env, ORCIE_DIR: orcieDir } });
      console.log(`ok   plugins/${folder}: npm test`);
    } catch { fail("npm test failed"); }
  }
}
// The release checks rebuild nothing themselves: they use the packages packed above from this commit's source.
if (base !== undefined) {
  let out;
  try { out = checkRelease({ root, base, packed, sdk }); } catch (e) { console.error(`FAIL ${e.message}`); failed++; }
  if (out) {
    for (const n of out.notes) console.log(`note ${n}`);
    for (const p of out.problems) { console.error(`FAIL ${p}`); failed++; }
    if (!out.problems.length) console.log(`ok   releases: ${packed.size} folder(s) against ${base} (${out.base.slice(0, 12)})`);
  }
}
// The store index, from the packages just checked. Only on a full run, so the index never leaves a folder out. [automapal-orcie-fe-3]
if (!failed && !wanted.length) {
  const { index, problems, notes } = writeIndex({ root, folders, sdk });
  for (const n of notes) console.log(`note ${n}`);
  for (const p of problems) { console.error(`FAIL ${p}`); failed++; }
  if (!problems.length) console.log(`ok   dist/index.json: seq ${index.seq}, ${listed(index)}`);
}
if (failed) { console.error(`${failed} problem(s)`); process.exit(1); }
