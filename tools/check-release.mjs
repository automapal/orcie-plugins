// The release checks orcie-plugins CI runs on a PR or a push (docs/design/plugin-store.md §4.3), against the base the change
// lands on. [automapal-orcie-be-4]
//
//   node tools/check-all.mjs --base origin/main     # what CI runs on a PR (on a push: --base <the commit before>)
//
// check-all packs every folder first, so the bytes checked here are rebuilt from the source in this commit, never bytes an
// author uploaded. Then, for each folder, against the base's plugins/<folder>/ (read with git, from the merge base):
// - A new releases/<version>.sig is allowed only for the manifest's current version. It must verify against the rebuilt
//   package, so the store's bytes are exactly the reviewed source, and an author can't sign one thing and push another.
// - When the current version is already published (its .sig is in the base), the rebuilt package must still match that .sig.
//   So changing a published plugin's code without changing its version fails here.
// - §4.2 version rules for a newly published version: a release version (no prerelease), never published before (a pulled
//   version stays used, as the git history shows), higher than every published version in its major, and a new major
//   higher than every published version.
// - §4.2 author key: every .sig is signed by the key in author.json, and once the base has author.json its key can't change.
//   A published id can't change either.
// - An older .sig may change only in its Orcie counter-signature (§4.3 counter-signing). Removing a .sig pulls that version.
// The orcieApi range check is checkPackage's, which check-all already ran.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/; // strict semver, no prerelease or build part (§4.2)
const triple = (v) => v.split(".").map(Number);
/** < 0 when a is older than b. Both are RELEASE versions. */
const compare = (a, b) => { const x = triple(a), y = triple(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

/** A read-only view of one commit of the repo at `root`. */
function gitAt(root, ref) {
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "buffer", stdio: ["ignore", "pipe", "pipe"] });
  let commit;
  try { commit = git("merge-base", ref, "HEAD").toString().trim(); } catch (e) {
    throw new Error(`can't find the merge base of ${ref} and HEAD: ${(e.stderr?.toString() || e.message).trim()}. CI needs the full history (fetch-depth: 0)`);
  }
  return {
    commit,
    /** A file's bytes, or undefined when the commit doesn't have it. */
    read: (path) => { try { return git("show", `${commit}:${path}`); } catch { return undefined; } },
    /** The file names in a folder, or [] when the commit doesn't have it. */
    list: (path) => git("ls-tree", "--name-only", commit, `${path}/`).toString().split("\n").filter(Boolean).map((p) => p.slice(path.length + 1)),
    /** Every file ever added under a folder, up to this commit. */
    everAdded: (path) => git("log", "--format=", "--name-only", "--diff-filter=A", commit, "--", `${path}/`).toString().split("\n").filter(Boolean),
  };
}

const readJson = (bytes) => { try { return JSON.parse(bytes.toString("utf8")); } catch { return undefined; } };
/** The .sig files of a releases/ folder as a Map of version to bytes; any other file name is a problem. */
function sigMap(names, read, fail) {
  const out = new Map();
  for (const n of names) {
    if (!n.endsWith(".sig")) continue;
    const v = n.slice(0, -4);
    if (!RELEASE.test(v)) { fail(`releases/${n} isn't named <version>.sig for a release version like 1.2.0`); continue; }
    out.set(v, read(n));
  }
  return out;
}

/**
 * `packed` is a Map of folder to `{ bytes, manifest }`, the packages check-all just built and checked. `base` is a git ref.
 * Returns `{ base, problems, notes }`, where `base` is the merge-base commit checked against.
 */
export function checkRelease({ root, base, packed, sdk }) {
  const { checkPackage, parseSignatureFile } = sdk;
  const at = gitAt(root, base);
  const problems = [];
  const notes = [];
  for (const [folder, { bytes, manifest: m }] of packed) {
    const rel = `plugins/${folder}`;
    const fail = (msg) => problems.push(`${rel}: ${msg}`);
    const before = problems.length;
    const relDir = join(root, rel, "releases");
    const head = sigMap(existsSync(relDir) ? readdirSync(relDir) : [], (n) => readFileSync(join(relDir, n)), fail);
    const was = sigMap(at.list(`${rel}/releases`), (n) => at.read(`${rel}/releases/${n}`), () => {});
    const baseId = readJson(at.read(`${rel}/orcie-plugin.json`) ?? Buffer.alloc(0))?.id;
    const baseKey = readJson(at.read(`${rel}/author.json`) ?? Buffer.alloc(0))?.key;
    let key;
    if (existsSync(join(root, rel, "author.json"))) key = readJson(readFileSync(join(root, rel, "author.json")))?.key;

    if (was.size && baseId !== undefined && baseId !== m.id) fail(`the id changed from "${baseId}" to "${m.id}": a published plugin keeps its id`);
    if (typeof baseKey === "string" && key !== baseKey) fail(`author.json's key changed from ${baseKey}: the first publish pins it (plugin-store.md §4.2)`);
    if (head.size && typeof key !== "string") fail("author.json with the author's public key (`key`) is missing or unreadable: the first publish writes it");

    const ever = new Set(at.everAdded(`${rel}/releases`).map((p) => p.slice(`${rel}/releases/`.length)).filter((n) => n.endsWith(".sig")).map((n) => n.slice(0, -4)));
    for (const [v, b] of head) {
      const sig = parseSignatureFile(b);
      if (!sig) { fail(`releases/${v}.sig isn't a v1 signature file`); continue; }
      if (typeof key === "string" && sig.author.key !== key) fail(`releases/${v}.sig is signed by ${sig.author.key}, not the key in author.json`);
      const old = was.get(v);
      if (old) {
        if (old.equals(b)) continue;
        const oldSig = parseSignatureFile(old);
        if (!oldSig || oldSig.author.key !== sig.author.key || oldSig.author.sig !== sig.author.sig) fail(`releases/${v}.sig changed its author signature: a published .sig may only gain or change Orcie's counter-signature`);
        else notes.push(`${rel}: releases/${v}.sig has a new Orcie counter-signature`);
        continue;
      }
      // A .sig that is new in this change.
      if (v !== m.version) { fail(`releases/${v}.sig is new, but the manifest's version is ${m.version}: only the version being published can gain a .sig`); continue; }
      if (ever.has(v)) { fail(`version ${v} was published before and pulled: publish it as a new version`); continue; }
      const published = [...was.keys()];
      const sameMajor = published.filter((p) => triple(p)[0] === triple(v)[0]);
      const higher = (sameMajor.length ? sameMajor : published).find((p) => compare(v, p) <= 0);
      if (higher) { fail(`version ${v} must be higher than the published ${higher}${sameMajor.length ? ` in major ${triple(v)[0]}` : ""} (plugin-store.md §4.2)`); continue; }
      notes.push(`${rel}: publishes ${m.id} ${v}`);
    }
    for (const v of was.keys()) if (!head.has(v)) notes.push(`${rel}: releases/${v}.sig is removed, so ${m.id} ${v} is pulled`);

    // The current version's .sig, new or published, must sign the package rebuilt from this commit's source.
    const cur = head.get(m.version);
    if (cur && problems.length === before) {
      const c = checkPackage(bytes, { signature: cur });
      if (!c.ok) {
        fail(was.has(m.version)
          ? `the source changed, but version ${m.version} is already published with other bytes: change the version (${c.code})`
          : `releases/${m.version}.sig doesn't sign the package rebuilt from this source: ${c.code}`);
      }
    }
  }
  return { base: at.commit, problems, notes };
}
