// node --test tools/test/*.test.mjs: tools/check-all.mjs packs with the SDK's packPlugin and nothing else, so its bytes are
// the ones `orcie plugin pack` gives an author to sign. Needs the plugin SDK (ORCIE_DIR, default ../orcie). [automapal-orcie-be-2]
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

const scratch = mkdtempSync(join(tmpdir(), "orcie-check-all-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const { NODE_TEST_CONTEXT, ...parentEnv } = process.env; // not a node:test child: check-all runs its own tests
const folders = readdirSync(join(repo, "plugins")).sort();

/** A copy of the repo's tools and plugins, so check-all's dist/ lands in scratch. */
function copy(name) {
  const root = join(scratch, name);
  for (const d of ["tools", "plugins"]) cpSync(join(repo, d), join(root, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  return root;
}
const checkAll = (root, orcie, ...args) =>
  spawnSync(process.execPath, [join(root, "tools", "check-all.mjs"), ...args], { encoding: "utf8", timeout: 120_000, env: { ...parentEnv, ORCIE_DIR: orcie } });
/** An Orcie checkout whose SDK is the real one with only the named exports. */
function fakeOrcie(name, exports) {
  const dir = join(scratch, name, "packages", "plugin-sdk", "dist");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.js"), `export { ${exports.join(", ")} } from ${JSON.stringify(pathToFileURL(sdkEntry).href)};\n`);
  return join(scratch, name);
}

test("every dist/<folder>.orcieplugin is byte for byte the SDK's packPlugin of that folder", () => {
  const root = copy("bytes");
  const r = checkAll(root, orcieDir);
  assert.equal(r.status, 0, r.stderr);
  for (const f of folders) {
    const got = readFileSync(join(root, "dist", `${f}.orcieplugin`));
    assert.ok(Buffer.from(sdk.packPlugin(join(root, "plugins", f))).equals(got), `plugins/${f}: check-all's package isn't packPlugin's`);
  }
});

// A second packer here could drift from `orcie plugin pack`, and then CI would refuse a .sig the author made in good faith.
for (const missing of ["packPlugin", "pluginFiles"]) {
  test(`an SDK without ${missing} stops check-all with exit 2, rather than packing some other way`, () => {
    const root = copy(`no-${missing}`);
    const keep = Object.keys(sdk).filter((k) => k !== missing);
    const r = checkAll(root, fakeOrcie(`orcie-no-${missing}`, keep), folders[0]);
    assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /no packPlugin\/pluginFiles/);
    assert.ok(!existsSync(join(root, "dist", `${folders[0]}.orcieplugin`)), "it packed anyway");
  });
}
