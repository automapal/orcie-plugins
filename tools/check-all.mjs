// Packs every plugins/<name>/ folder into dist/<id>-<version>.orcieplugin and checks it with @orcie/plugin-sdk, the same
// check Orcie runs at install. Then runs `npm test` in each folder that has a package.json with a test script.
//
//   node tools/check-all.mjs            # every folder
//   node tools/check-all.mjs hello-notify
//
// The SDK isn't on npm yet, so this loads it from an Orcie checkout: ORCIE_DIR (default ../orcie), built with
//   npm ci && npm run build -w @orcie/contract -w @orcie/plugin-sdk
// [automapal-orcie-be]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const orcieDir = resolve(process.env.ORCIE_DIR ?? join(root, "..", "orcie"));
const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
if (!existsSync(sdkEntry)) {
  console.error(`can't find the plugin SDK at ${sdkEntry}.\nSet ORCIE_DIR to an Orcie checkout and build it: npm ci && npm run build -w @orcie/contract -w @orcie/plugin-sdk`);
  process.exit(2);
}
const { checkPackage } = await import(pathToFileURL(sdkEntry).href);

// Files a plugin folder may have that don't go in the package.
const DEV_ONLY = [/^README(\..+)?\.md$/, /^try\.mjs$/, /^test\//, /^node_modules\//, /^package(-lock)?\.json$/, /\.orcieplugin$/, /\.sig$/];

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
const wanted = process.argv.slice(2);
const folders = readdirSync(pluginsDir).filter((n) => statSync(join(pluginsDir, n)).isDirectory()).sort();
for (const w of wanted) if (!folders.includes(w)) { console.error(`no folder plugins/${w}`); process.exit(2); }

const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });
const ids = new Map();
let failed = 0;
for (const folder of wanted.length ? wanted : folders) {
  const dir = join(pluginsDir, folder);
  const fail = (msg) => { console.error(`FAIL plugins/${folder}: ${msg}`); failed++; };
  if (!existsSync(join(dir, "orcie-plugin.json"))) { fail("no orcie-plugin.json"); continue; }
  const files = listFiles(dir).filter((f) => !DEV_ONLY.some((re) => re.test(f)));
  const out = join(dist, `${folder}.orcieplugin`);
  // A fixed order, owner and time, so the same folder always gives the same bytes (and the same digest).
  execFileSync("tar", ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "--mtime=@0", "--format=ustar", "-I", "gzip -n", "-cf", out, "-C", dir, "--", ...files]);
  const r = checkPackage(readFileSync(out));
  if (!r.ok) {
    fail(`refused: ${r.code}${r.problems ? "" : ` ${r.detail ?? ""}`}`);
    for (const p of r.problems ?? []) console.error(`  ${p.path}: ${p.message}`);
    continue;
  }
  const { id, version } = r.manifest;
  if (ids.has(id)) { fail(`id "${id}" is also used by plugins/${ids.get(id)}`); continue; }
  ids.set(id, folder);
  console.log(`ok   plugins/${folder}: ${id} ${version}, ${r.files.length} files (${files.join(", ")}), sha256 ${r.digest.slice(0, 12)}`);

  const pkgPath = join(dir, "package.json");
  if (existsSync(pkgPath) && JSON.parse(readFileSync(pkgPath, "utf8")).scripts?.test) {
    try {
      execFileSync("npm", ["test", "--silent"], { cwd: dir, stdio: "inherit", env: { ...process.env, ORCIE_DIR: orcieDir } });
      console.log(`ok   plugins/${folder}: npm test`);
    } catch { fail("npm test failed"); }
  }
}
if (failed) { console.error(`${failed} problem(s)`); process.exit(1); }
