// Adds Orcie's counter-signature to a version's .sig after review (automapal/orcie#1538 §4.3, docs/design/plugin-store.md §2.1).
// [automapal-orcie-frontend]
//
//   ORCIE_COUNTERSIGN_KEY_FILE=orcie-key.pem node tools/countersign.mjs <folder> --kid orcie-2027
//   ORCIE_COUNTERSIGN_KEY="$(cat orcie-key.pem)" ORCIE_COUNTERSIGN_KID=orcie-2027 \
//     node tools/countersign.mjs <folder> --version 1.0.0 --package webhook-1.0.0.orcieplugin
//
// It rewrites plugins/<folder>/releases/<version>.sig with an `orcie` part made by the SDK's countersignPackage; the author part is
// kept as it is and the package isn't touched, so its bytes, sha256 and release asset stay the same. The bytes are
// dist/<folder>.orcieplugin (from check-all) for the manifest's version; an older version's come from its release asset, passed with
// --package. Before signing, the author's signature is checked against those bytes, so Orcie never counter-signs a package the author
// didn't sign; after, the result is checked with the Orcie key and must come out "verified".
//
// The key is a PKCS#8 PEM Ed25519 private key, read only from ORCIE_COUNTERSIGN_KEY or ORCIE_COUNTERSIGN_KEY_FILE, never from the
// command line. Commit the changed .sig in a PR; on merge, tools/release.mjs replaces the release's .sig asset and lists it.
import { createPublicKey } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { KID, keyInArgs, readKey } from "./sign-index.mjs";

const USAGE = "usage: node tools/countersign.mjs <folder> [--version <version>] [--package <file>] [--kid <kid>]";

// The real path of argv[1]: import.meta.url is always the real path, so through a symlinked path (macOS's /var is /private/var)
// a plain compare never matches and the CLI would exit 0 having done nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const usage = (msg) => { console.error(msg); process.exit(2); };
  const fail = (msg) => { console.error(`FAIL ${msg}`); process.exit(1); };
  const inArgs = keyInArgs(args, "ORCIE_COUNTERSIGN_KEY", "Orcie key");
  if (inArgs) usage(inArgs);
  const opts = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("--")) { rest.push(args[i]); continue; }
    if (!["--version", "--package", "--kid"].includes(args[i])) usage(`unknown argument ${args[i]}. ${USAGE}`);
    if (args[i + 1] === undefined) usage(`${args[i]} needs a value`);
    opts[args[i]] = args[++i];
  }
  if (rest.length !== 1) usage(USAGE);
  const folder = rest[0];
  const dir = join(root, "plugins", folder);
  if (folder.includes("/") || folder.startsWith(".") || !existsSync(dir) || !statSync(dir).isDirectory()) usage(`no plugin folder plugins/${folder}`);
  const kid = opts["--kid"] ?? (process.env.ORCIE_COUNTERSIGN_KID || undefined);
  if (kid === undefined) usage("no kid: pass --kid or set ORCIE_COUNTERSIGN_KID");
  if (!KID.test(kid)) usage("the kid must be 1 to 64 of A-Z a-z 0-9 _ -");
  let privateKey;
  try { privateKey = readKey(process.env, "ORCIE_COUNTERSIGN_KEY", "Orcie key"); } catch (e) { usage(e.message); }
  if (!privateKey) usage("no Orcie key: set ORCIE_COUNTERSIGN_KEY (the PEM text) or ORCIE_COUNTERSIGN_KEY_FILE (a path to it)");

  let m;
  try { m = JSON.parse(readFileSync(join(dir, "orcie-plugin.json"), "utf8")); } catch (e) { usage(`can't read plugins/${folder}/orcie-plugin.json: ${e.message}`); }
  const version = opts["--version"] ?? m.version;
  if (opts["--package"] === undefined && version !== m.version) usage(`${version} isn't the current version, so pass its package with --package <file> (its release asset ${m.id}-${version}.orcieplugin)`);
  const pkgPath = opts["--package"] !== undefined ? resolve(opts["--package"]) : join(root, "dist", `${folder}.orcieplugin`);
  const pkgShown = opts["--package"] ?? `dist/${folder}.orcieplugin`;
  if (!existsSync(pkgPath)) usage(`no ${pkgShown}${opts["--package"] === undefined ? ": run node tools/check-all.mjs first" : ""}`);
  const at = `plugins/${folder}/releases/${version}.sig`;
  const sigPath = join(root, at);
  if (!existsSync(sigPath)) fail(`plugins/${folder} has no releases/${version}.sig: the author signs first (orcie plugin publish, §4.1)`);

  const orcieDir = resolve(process.env.ORCIE_DIR ?? join(root, "..", "orcie"));
  const sdkEntry = join(orcieDir, "packages", "plugin-sdk", "dist", "index.js");
  if (!existsSync(sdkEntry)) usage(`can't find the plugin SDK at ${sdkEntry}. See tools/check-all.mjs.`);
  const { countersignPackage, encodeSignatureFile, parseSignatureFile, sha256Hex, verifyPackageSignatures } = await import(pathToFileURL(sdkEntry).href);

  const bytes = readFileSync(pkgPath);
  const digest = sha256Hex(bytes);
  const sigBytes = readFileSync(sigPath);
  const author = verifyPackageSignatures({ id: m.id, version, digest, signature: sigBytes });
  if (!author.ok) fail(`${at} doesn't sign ${pkgShown}: ${author.code}${author.detail ? ` (${author.detail})` : ""}`);
  const before = parseSignatureFile(sigBytes);
  const after = countersignPackage({ id: m.id, version, bytes, signature: before, kid, privateKey });
  const encoded = encodeSignatureFile(after);
  const check = verifyPackageSignatures({ id: m.id, version, digest, signature: encoded, orcieKeys: [{ kid, key: createPublicKey(privateKey) }] });
  if (!check.ok || check.badge !== "verified") fail(`the counter-signed ${at} doesn't verify: ${check.code ?? check.badge}`);
  if (before.orcie) console.log(`note ${at}: replaces the counter-signature by ${before.orcie.kid}`);
  writeFileSync(sigPath, encoded);
  console.log(`ok   ${at}: ${m.id} ${version} counter-signed by ${kid}, sha256 ${digest}`);
}
