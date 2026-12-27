// Builds dist/index.json, the plugin store's list of packages (automapal/orcie#1538), from the packages check-all writes.
// [automapal-orcie-fe-3]
//
//   node tools/check-all.mjs                 # packs and checks every folder, then writes dist/index.json
//   node tools/build-index.mjs [--base-url https://example.com/plugins/]
//
// Each entry comes from the package itself, after the same checkPackage Orcie runs at install, so the index can't list a
// package Orcie would refuse or a manifest the package doesn't hold. The description is the first paragraph of the
// folder's README.md, as plain text: the manifest has no description field (plugin-host.md §2).
//
// `url` is relative to index.json unless --base-url is given. If dist/<name>.orcieplugin.sig exists, the entry also has
// `sig` and the author key it was checked with (plugin-host.md §8). The index makes no "verified" claim: the host checks the
// sha256 and the signatures again at install, and works out the badge itself. The output has no timestamp, so the same
// packages always give the same index.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const INDEX_VERSION = 1;
const DESCRIPTION_MAX = 300;

/** The first paragraph after the README's `# ` title, with Markdown links, code and emphasis made plain. */
export function describe(readme) {
  const paras = readme.replace(/\r\n/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const first = paras.find((p) => !p.startsWith("#"));
  if (!first || /^([-*+]|\d+\.|```|\||>)/.test(first)) return undefined;
  const text = first
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // [text](url) -> text
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .replace(/\s*简体中文\s*$/, "") // the language link at the end of the first line
    .trim();
  return text || undefined;
}

/** The ports as the store shows them: notify and signin by id and label, hooks by path. */
const portsOf = (ports) => Object.fromEntries(
  ["signin", "notify", "hooks"].filter((k) => ports[k]?.length).map((k) => [k, ports[k].map((e) => (k === "hooks" ? { path: e.path } : { id: e.id, label: e.label }))]),
);

/**
 * Reads dist/<folder>.orcieplugin for each folder and returns `{ index, problems }`. `checkPackage` is the SDK's.
 * A folder with a problem is left out of the index and named in `problems`.
 */
export function buildIndex({ root, folders, checkPackage, baseUrl = "" }) {
  const dist = join(root, "dist");
  const problems = [];
  const plugins = [];
  for (const folder of folders) {
    const fail = (msg) => problems.push(`plugins/${folder}: ${msg}`);
    const file = `${folder}.orcieplugin`;
    if (!existsSync(join(dist, file))) { fail(`no dist/${file}: run node tools/check-all.mjs first`); continue; }
    const bytes = readFileSync(join(dist, file));
    const sigPath = join(dist, `${file}.sig`);
    const signature = existsSync(sigPath) ? readFileSync(sigPath) : undefined;
    const r = checkPackage(bytes, signature ? { signature } : {});
    if (!r.ok) { fail(`refused: ${r.code} ${r.detail ?? ""}`.trim()); continue; }
    const readmePath = join(root, "plugins", folder, "README.md");
    const description = existsSync(readmePath) ? describe(readFileSync(readmePath, "utf8")) : undefined;
    if (!description) { fail("README.md needs a first paragraph under its title: it is the store's description"); continue; }
    if (description.length > DESCRIPTION_MAX) { fail(`README.md's first paragraph is ${description.length} characters; the store's description takes ${DESCRIPTION_MAX}`); continue; }
    const m = r.manifest;
    plugins.push({
      id: m.id,
      name: m.name,
      version: m.version,
      description,
      author: m.author,
      orcieApi: m.orcieApi,
      ports: portsOf(m.ports),
      url: `${baseUrl}${file}`,
      sha256: r.digest,
      size: bytes.length,
      ...(signature ? { sig: `${baseUrl}${file}.sig`, authorKey: r.authorKey } : {}),
    });
  }
  const ids = plugins.map((p) => p.id);
  for (const id of new Set(ids.filter((id, i) => ids.indexOf(id) !== i))) problems.push(`id "${id}" is in the index twice`);
  plugins.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { index: { v: INDEX_VERSION, plugins }, problems };
}

/** Writes dist/index.json; returns the problems (none means it was written). */
export function writeIndex(o) {
  const { index, problems } = buildIndex(o);
  if (!problems.length) writeFileSync(join(o.root, "dist", "index.json"), `${JSON.stringify(index, null, 2)}\n`);
  return { index, problems };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const root = resolve(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const at = args.indexOf("--base-url");
  const baseUrl = at >= 0 ? args[at + 1] : "";
  if (at >= 0 && !/^https:\/\/[^\s]+\/$/.test(baseUrl ?? "")) { console.error("--base-url must be an https URL ending in /"); process.exit(2); }
  const orcieDir = resolve(process.env.ORCIE_DIR ?? join(root, "..", "orcie"));
  const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
  if (!existsSync(sdkEntry)) { console.error(`can't find the plugin SDK at ${sdkEntry}. See tools/check-all.mjs.`); process.exit(2); }
  const { checkPackage } = await import(pathToFileURL(sdkEntry).href);
  const pluginsDir = join(root, "plugins");
  const folders = readdirSync(pluginsDir).filter((n) => statSync(join(pluginsDir, n)).isDirectory()).sort();
  const { index, problems } = writeIndex({ root, folders, checkPackage, baseUrl });
  for (const p of problems) console.error(`FAIL ${p}`);
  if (problems.length) process.exit(1);
  console.log(`ok   dist/index.json: ${index.plugins.map((p) => `${p.id} ${p.version}`).join(", ")}`);
}
