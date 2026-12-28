// Signs dist/index.json for the plugin store: writes dist/index.json.sig in the form of docs/design/plugin-store.md §2.3, which an
// Orcie server checks before it uses the index (automapal/orcie#1538 §4.3). [automapal-orcie-frontend]
//
//   ORCIE_INDEX_KEY="$(cat index-key.pem)" node tools/sign-index.mjs --kid index-2027 [--index dist/index.json]
//   ORCIE_INDEX_KEY_FILE=index-key.pem ORCIE_INDEX_KID=index-2027 node tools/sign-index.mjs
//
// The key is a PKCS#8 PEM Ed25519 private key, read only from ORCIE_INDEX_KEY (the PEM text) or ORCIE_INDEX_KEY_FILE (a path to it),
// never from the command line, where it would show in the process list and the shell history. The kid is the name servers list the
// public key under (`--kid` or ORCIE_INDEX_KID). The .sig is {"v":1,"kid":…,"sig":…}, the Ed25519 signature in base64url over
//
//   orcie-plugin-index/v1\n<seq>\n<sha256 hex of the index.json bytes>
//
// so it covers the exact bytes and the seq a server compares with the one it last accepted. tools/release.mjs runs this on merge.
// Making the key and adding it as the ORCIE_INDEX_KEY secret is the owner's step (§9, choice 2).
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const KID = /^[A-Za-z0-9_-]{1,64}$/;
const KID_RULE = "the kid must be 1 to 64 of A-Z a-z 0-9 _ -";
const INDEX_BYTES_MAX = 2 * 1024 * 1024;

/** The line the index signature covers (§2.3; pluginIndexMessage in @orcie/contract). */
export const indexMessage = (seq, sha256hex) => `orcie-plugin-index/v1\n${seq}\n${sha256hex}`;
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const raw = (key) => Buffer.from(createPublicKey(key).export({ format: "jwk" }).x, "base64url").toString("base64url");

/** Signs index.json's bytes. Returns the .sig object; throws if the bytes have no usable seq or the kid is bad. */
export function signIndex({ indexBytes, kid, privateKey }) {
  if (!KID.test(kid ?? "")) throw new Error(KID_RULE);
  const seq = seqOf(indexBytes);
  if (seq === undefined) throw new Error("the index has no seq (a whole number, 0 or more)");
  const msg = Buffer.from(indexMessage(seq, sha256(indexBytes)));
  const sig = sign(null, msg, privateKey);
  if (!verify(null, msg, createPublicKey(privateKey), sig)) throw new Error("the signature doesn't verify with the key's own public half");
  return { v: 1, kid, sig: sig.toString("base64url") };
}

function seqOf(bytes) {
  let j;
  try { j = JSON.parse(Buffer.from(bytes).toString("utf8")); } catch { return undefined; }
  return j && Number.isSafeInteger(j.seq) && j.seq >= 0 ? j.seq : undefined;
}

/**
 * Refuses a key on the command line: a --key-like option, or anything that looks like a PEM. `name` is the env var, e.g.
 * ORCIE_INDEX_KEY; `label` names the key in messages. Returns an error message, or undefined.
 */
export function keyInArgs(args, name, label) {
  const bad = args.some((a) => /^--?(key|key-file|private-key|secret|pem)(=|$)/i.test(a) || /-----BEGIN|PRIVATE KEY/.test(a));
  return bad ? `the ${label} is read only from ${name} or ${name}_FILE, never from the command line` : undefined;
}

/**
 * The private key from `env[name]` (PEM text) or the file at `env[name + "_FILE"]`. An empty variable counts as unset (GitHub Actions
 * sets a missing secret to ""). Returns undefined when neither is set; throws on a doubled, unreadable or wrong key.
 */
export function readKey(env, name, label) {
  const text = env[name] || undefined;
  const file = env[`${name}_FILE`] || undefined;
  if (text !== undefined && file !== undefined) throw new Error(`set ${name} or ${name}_FILE, not both`);
  if (text === undefined && file === undefined) return undefined;
  let pem = text;
  if (file !== undefined) {
    try { pem = readFileSync(file, "utf8"); } catch (e) { throw new Error(`can't read ${name}_FILE ${file}: ${e.code ?? e.message}`); }
  }
  const source = file !== undefined ? `${name}_FILE's file` : name;
  let key;
  try { key = createPrivateKey({ key: pem, format: "pem" }); } catch { key = undefined; }
  if (!key || key.type !== "private" || key.asymmetricKeyType !== "ed25519") throw new Error(`${source} isn't a PEM Ed25519 private key (the ${label})`);
  return key;
}

// The real path of argv[1]: import.meta.url is always the real path, so through a symlinked path (macOS's /var is /private/var)
// a plain compare never matches and the CLI would exit 0 having done nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, "..");
  const args = process.argv.slice(2);
  const usage = (msg) => { console.error(msg); process.exit(2); };
  const inArgs = keyInArgs(args, "ORCIE_INDEX_KEY", "index key");
  if (inArgs) usage(inArgs);
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--index" && args[i] !== "--kid") usage(`unknown argument ${args[i]}. usage: node tools/sign-index.mjs [--kid <kid>] [--index dist/index.json]`);
    if (args[i + 1] === undefined) usage(`${args[i]} needs a value`);
    opts[args[i]] = args[++i];
  }
  const kid = opts["--kid"] ?? (process.env.ORCIE_INDEX_KID || undefined);
  let privateKey;
  try { privateKey = readKey(process.env, "ORCIE_INDEX_KEY", "index key"); } catch (e) { usage(e.message); }
  if (!privateKey) usage("no index key: set ORCIE_INDEX_KEY (the PEM text) or ORCIE_INDEX_KEY_FILE (a path to it)");
  if (kid === undefined) usage("no kid: pass --kid or set ORCIE_INDEX_KID");
  if (!KID.test(kid)) usage(KID_RULE);
  const path = resolve(opts["--index"] ?? join(root, "dist", "index.json"));
  const shown = (p) => { const r = relative(root, p); return r.startsWith("..") || isAbsolute(r) ? p : r; };
  if (!existsSync(path)) usage(`no ${shown(path)}: run node tools/check-all.mjs or tools/build-index.mjs first`);
  const bytes = readFileSync(path);
  if (bytes.length > INDEX_BYTES_MAX) usage(`${shown(path)} is ${bytes.length} bytes; a server takes ${INDEX_BYTES_MAX}`);
  const seq = seqOf(bytes);
  if (seq === undefined) usage(`${shown(path)} has no seq (a whole number, 0 or more)`);
  const sig = signIndex({ indexBytes: bytes, kid, privateKey });
  writeFileSync(`${path}.sig`, `${JSON.stringify(sig)}\n`);
  console.log(`ok   ${shown(path)}.sig: seq ${seq}, kid ${kid}, public key ${raw(privateKey)}`);
}
