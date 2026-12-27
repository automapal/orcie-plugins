// A stand-in for Orcie, so you can run the plugin on your own machine in a second: node try.mjs [automapal-orcie-be]
// It starts main.js, plays the host's side of docs/design/plugin-host.md §4, sends one notice and prints what came back.
// Like the host, it reads orcie-plugin.json and refuses a `register` for a port the manifest doesn't list, so a copy
// that renamed the port in one file and not the other fails here first. [automapal-orcie-fe-3]
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const manifest = JSON.parse(readFileSync(new URL("orcie-plugin.json", import.meta.url), "utf8"));
const ports = manifest.ports ?? {};
const granted = ({ port, id, path }) =>
  port === "hooks" ? (ports.hooks ?? []).some((h) => h.path === path) : (ports[port] ?? []).some((e) => e.id === id);
const notifyId = ports.notify?.[0]?.id;

const plugin = spawn(process.execPath, [fileURLToPath(new URL(manifest.entry, import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
const send = (msg) => plugin.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const stop = (code) => { clearTimeout(timer); plugin.kill(); process.exitCode = code; };
const timer = setTimeout(() => { console.error("no answer within 10 s"); stop(1); }, 10_000);

send({ id: 1, method: "initialize", params: { api: "1.0.0", pluginId: manifest.id, grants: {} } });
createInterface({ input: plugin.stdout }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method) {
    console.log(`plugin -> orcie: ${msg.method} ${JSON.stringify(msg.params)}`);
    if (msg.method === "register" && !granted(msg.params ?? {})) {
      send({ id: msg.id, error: { code: -32000, message: "not_granted", data: { code: "not_granted" } } });
      const listed = Object.entries(ports).flatMap(([p, es]) => es.map((e) => `${p} ${e.id ?? e.path}`)).join(", ") || "none";
      console.error(`refused: not_granted. orcie-plugin.json doesn't list this port (it lists: ${listed}), so Orcie would refuse it too.`);
      return stop(1);
    }
    send({ id: msg.id, result: { ok: true } });
    if (msg.method === "ready") {
      if (notifyId === undefined) return stop(0);
      send({ id: 2, method: "notify.send", params: { id: notifyId, personRef: "pr_example_0123456789", notice: { title: "Ana needs your answer", text: "Request #7 is waiting in Needs you." } } });
    }
  } else {
    console.log(`plugin answered call ${msg.id}: ${JSON.stringify(msg.result ?? msg.error)}`);
    if (msg.id === 2) stop(0);
  }
});
