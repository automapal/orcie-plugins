// A stand-in for Orcie, so you can run the plugin on your own machine: node try.mjs [automapal-orcie-be]
// It starts main.js, plays the host's side of docs/design/plugin-host.md §4, sends one notice and prints the fetch the plugin
// asked for. Nothing leaves your machine: the stand-in answers the fetch itself with a 204.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const plugin = spawn(process.execPath, [fileURLToPath(new URL("main.js", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
const send = (msg) => plugin.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const timer = setTimeout(() => { console.error("no answer within 10 s"); plugin.kill(); process.exit(1); }, 10_000);

send({ id: 1, method: "initialize", params: { api: "1.0.0", pluginId: "webhook", grants: {} } });
createInterface({ input: plugin.stdout }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method) {
    console.log(`plugin -> orcie: ${msg.method} ${JSON.stringify(msg.params)}`);
    // Orcie would fill in {{secret:WEBHOOK_URL}}, check it against the approved host, and post it.
    send({ id: msg.id, result: msg.method === "fetch" ? { status: 204, headers: {}, body: "" } : { ok: true } });
    if (msg.method === "ready") send({ id: 2, method: "notify.send", params: { id: "webhook", personRef: "pr_example_0123456789", notice: { title: "Ana needs your answer", text: "Request #7 is waiting in Needs you." } } });
  } else {
    console.log(`plugin answered call ${msg.id}: ${JSON.stringify(msg.result ?? msg.error)}`);
    if (msg.id === 2) { clearTimeout(timer); plugin.kill(); }
  }
});
