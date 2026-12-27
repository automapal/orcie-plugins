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
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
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
const { checkPackage } = sdk;

// Files a plugin folder may have that don't go in the package. The store's own files (releases/, author.json) stay out too:
// publish writes them after it signs, so packing them would change the bytes it signed.
const DEV_ONLY = [/^README(\..+)?\.md$/, /^try\.mjs$/, /^test\//, /^node_modules\//, /^package(-lock)?\.json$/, /\.orcieplugin$/, /\.sig$/, /^releases\//, /^author\.json$/];

// Packs files with Node alone, so it runs the same on Linux, macOS and Windows (macOS bsdtar has no --sort=name and
// Windows may have no tar). The bytes match across machines on the same Node (zlib) version. ustar, sorted paths, owner 0, time 0, mode 644 or 755, a pax header for paths over 100 bytes,
// then gzip with no name or time in it.
function packTar(dir, files) {
  const blocks = [];
  const header = (name, size, type, mode) => {
    const h = Buffer.alloc(512);
    const octal = (off, len, n) => h.write(`${n.toString(8).padStart(len - 1, "0")}\0`, off, len, "ascii");
    h.write(name, 0, 100, "utf8");
    octal(100, 8, mode); octal(108, 8, 0); octal(116, 8, 0); octal(124, 12, size); octal(136, 12, 0);
    h.write(type, 156, 1, "ascii");
    h.write("ustar\0" + "00", 257, 8, "ascii");
    h.fill(0x20, 148, 156);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    blocks.push(h);
  };
  const body = (data) => { blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512)); };
  for (const f of [...files].sort()) {
    const data = readFileSync(join(dir, f));
    if (Buffer.byteLength(f) > 100) {
      // A pax record is "<len> path=<f>\n", where <len> counts the whole record, its own digits included.
      const rest = ` path=${f}\n`;
      const restLen = Buffer.byteLength(rest);
      let n = restLen;
      while (n !== restLen + String(n).length) n = restLen + String(n).length;
      const rec = Buffer.from(`${n}${rest}`);
      header("PaxHeader", rec.length, "x", 0o644);
      body(rec);
    }
    header(Buffer.byteLength(f) > 100 ? "long-path" : f, data.length, "0", statSync(join(dir, f)).mode & 0o111 ? 0o755 : 0o644);
    body(data);
  }
  blocks.push(Buffer.alloc(1024));
  const gz = gzipSync(Buffer.concat(blocks), { level: 9 });
  gz[9] = 3; // the gzip "made on" byte: zlib sets it per platform, so pin it to Unix for the same bytes everywhere
  return gz;
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(relative(base, p).split("\\").join("/"));
  }
  return out;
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
  // The SDK's packPlugin when it has one, so CI rebuilds the same bytes `orcie plugin pack` gives an author to sign
  // (plugin-store.md §4.3); else the local packTar and DEV_ONLY. Both fix the order, owner and time, so the same folder
  // always gives the same bytes (and the same digest). [automapal-orcie-be-4]
  const files = sdk.pluginFiles ? sdk.pluginFiles(dir) : listFiles(dir).filter((f) => !DEV_ONLY.some((re) => re.test(f)));
  const out = join(dist, `${folder}.orcieplugin`);
  const bytes = sdk.packPlugin ? Buffer.from(sdk.packPlugin(dir)) : packTar(dir, files);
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
