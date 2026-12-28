// node --test tools/test: runs each plugin's try.mjs, and checks that try.mjs refuses a port the manifest doesn't list,
// as Orcie does, so a copy of hello-notify with a missed rename fails before it reaches a real host. [automapal-orcie-fe-3]
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import assert from "node:assert/strict";

const plugins = resolve(import.meta.dirname, "..", "..", "plugins");
const scratch = mkdtempSync(join(tmpdir(), "orcie-try-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const run = (dir) => spawnSync(process.execPath, [join(dir, "try.mjs")], { encoding: "utf8", timeout: 15_000 });
/** A copy of hello-notify with `edit(file, text)` applied to each of its files. */
function copy(name, edit) {
  const dir = join(scratch, name);
  cpSync(join(plugins, "hello-notify"), dir, { recursive: true });
  for (const f of ["orcie-plugin.json", "main.js", "try.mjs"]) writeFileSync(join(dir, f), edit(f, readFileSync(join(dir, f), "utf8")));
  return dir;
}

for (const folder of readdirSync(plugins).filter((f) => existsSync(join(plugins, f, "try.mjs")))) {
  // A notify plugin's try.mjs sends a notice as call 2. An agent plugin's sends a hook or a tool call: it must not be refused.
  // [automapal-orcie-be-3]
  const notify = JSON.parse(readFileSync(join(plugins, folder, "orcie-plugin.json"), "utf8")).ports?.notify !== undefined;
  test(`plugins/${folder}: node try.mjs gets ${notify ? "its notice" : "its first call"} answered`, () => {
    const r = run(join(plugins, folder));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, notify ? /plugin answered call 2: \{"ok":true\}/ : /plugin answered call 2: \{(?!"code")/);
  });
}

test("a copy that renamed the port in orcie-plugin.json but not in main.js fails with not_granted", () => {
  const dir = copy("half", (f, s) => (f === "orcie-plugin.json" ? s.replace('"id": "hello"', '"id": "ping"').replace('"id": "notes"', '"id": "pings"') : s));
  const r = run(dir);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /refused: not_granted\b.*notify pings/);
  assert.doesNotMatch(r.stdout, /notify\.send|answered call 2/);
});

test("a copy that renamed the README's list, with try.mjs left as it is, runs as the new plugin", () => {
  const dir = copy("ping", (f, s) => (f === "try.mjs" ? s
    : f === "orcie-plugin.json" ? s.replace('"id": "hello"', '"id": "ping"').replace('"id": "notes"', '"id": "pings"')
    : s.replace('id: "notes"', 'id: "pings"').replace('id !== "notes"', 'id !== "pings"')));
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /register \{"port":"notify","id":"pings"/);
  assert.match(r.stdout, /"text":"ping is ready"/);
  assert.match(r.stdout, /plugin answered call 2: \{"ok":true\}/);
});
