// node --test tools/test/*.test.mjs: every tool's CLI runs the same when it is started through a symlinked path, as on macOS
// where TMPDIR is under /var, a link to /private/var. Node gives import.meta.url as the real path but leaves argv[1] as typed,
// so a plain `import.meta.url === pathToFileURL(argv[1])` check skipped the CLI there and exited 0 having done nothing.
// [automapal-orcie-fe-3]
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import assert from "node:assert/strict";

const repo = resolve(import.meta.dirname, "..", "..");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "orcie-cli-path-")));
after(() => rmSync(scratch, { recursive: true, force: true }));
const real = join(scratch, "real");
cpSync(join(repo, "tools"), join(real, "tools"), { recursive: true, filter: (p) => !p.includes("node_modules") });
const link = join(scratch, "link");
symlinkSync(real, link, "dir");

// No SDK, keys or gh here, so each tool stops early with its own message; the point is only that it runs at all.
const env = { PATH: process.env.PATH ?? "", ORCIE_DIR: join(scratch, "no-orcie"), GH: join(scratch, "no-gh") };
const run = (root, tool) => spawnSync(process.execPath, [join(root, "tools", tool)], { encoding: "utf8", timeout: 60_000, env });

for (const tool of ["build-index.mjs", "sign-index.mjs", "countersign.mjs", "release.mjs"]) {
  test(`${tool} through a symlinked path runs its CLI, the same as through the real path`, () => {
    const direct = run(real, tool);
    assert.ok(direct.status !== 0 || direct.stdout || direct.stderr, `${tool} printed nothing through its real path`);
    const linked = run(link, tool);
    assert.deepEqual({ status: linked.status, stdout: linked.stdout, stderr: linked.stderr },
      { status: direct.status, stdout: direct.stdout, stderr: direct.stderr });
  });
}
