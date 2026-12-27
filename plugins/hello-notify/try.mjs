// A stand-in for Orcie, so you can run the plugin on your own machine in a second: node try.mjs [automapal-orcie-be]
// It starts main.js, plays the host's side of docs/design/plugin-host.md §4, sends one notice and prints what came back.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// The ids come from the manifest, so a renamed copy needs no edits here.
const manifest = JSON.parse(readFileSync(new URL("orcie-plugin.json", import.meta.url), "utf8"));
const listed = (port, id) => (manifest.ports?.[port] ?? []).some((p) => p.id === id);
const notifyId = manifest.ports?.notify?.[0]?.id;

const plugin = spawn(process.execPath, [fileURLToPath(new URL("main.js", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
const send = (msg) => plugin.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const timer = setTimeout(() => { console.error("no answer within 10 s"); plugin.kill(); process.exit(1); }, 10_000);

send({ id: 1, method: "initialize", params: { api: "1.0.0", pluginId: manifest.id, grants: {} } });
createInterface({ input: plugin.stdout }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method) {
    console.log(`plugin -> orcie: ${msg.method} ${JSON.stringify(msg.params)}`);
    // Like the real host: a port that orcie-plugin.json doesn't list is refused, and the plugin is stopped.
    if (msg.method === "register" && !listed(msg.params?.port, msg.params?.id)) {
      console.error(`refused: main.js registers ${msg.params?.port} "${msg.params?.id}", but orcie-plugin.json's ports don't list it`);
      plugin.kill();
      process.exit(1);
    }
    send({ id: msg.id, result: { ok: true } });
    if (msg.method === "ready") send({ id: 2, method: "notify.send", params: { id: notifyId, personRef: "pr_example_0123456789", notice: { title: "Ana needs your answer", text: "Request #7 is waiting in Needs you." } } });
  } else {
    console.log(`plugin answered call ${msg.id}: ${JSON.stringify(msg.result ?? msg.error)}`);
    if (msg.id === 2) { clearTimeout(timer); plugin.kill(); }
  }
});
