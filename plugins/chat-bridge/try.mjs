// A stand-in for Orcie, so you can run the plugin on your own machine: node try.mjs [automapal-orcie-be-3]
// It starts main.js and plays the host's side of docs/design/plugin-host.md §4: it sends one vendor event to the `events` hook,
// answers the plugin's fetch with a made-up message, takes the post into the room, then has an agent call send_reply in that
// thread. Nothing leaves your machine: the stand-in answers every fetch itself.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const plugin = spawn(process.execPath, [fileURLToPath(new URL("main.js", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
const send = (msg) => plugin.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const timer = setTimeout(() => { console.error("no answer within 10 s"); plugin.kill(); process.exit(1); }, 10_000);
const kv = new Map();
let thread;

// What the owner approved: here, everything the manifest asks for.
const manifest = JSON.parse(readFileSync(new URL("orcie-plugin.json", import.meta.url), "utf8"));
const grants = { ports: manifest.ports, net: manifest.net, secrets: manifest.secrets.map((s) => s.name), people: [] };
const listed = (r) => (r.port === "tools" ? manifest.tools.some((t) => t.name === r.name)
  : (manifest.ports[r.port] ?? []).some((e) => (r.port === "hooks" ? e.path === r.path : e.id === r.id)));
const event = Buffer.from(JSON.stringify({ type: "message", message_id: "m1" })).toString("base64");
const vendorMessage = { id: "m1", chat: { id: "c1", name: "Acme support" }, from: { name: "Ana" }, text: "Hi, my order hasn't arrived." };

/** What Orcie answers each call the plugin makes. */
function answer(method, p) {
  switch (method) {
    case "kv.get": return { value: kv.get(p.key) ?? null };
    case "kv.put": kv.set(p.key, p.value); return { ok: true };
    case "kv.delete": kv.delete(p.key); return { ok: true };
    case "messages.post": thread = p.thread ?? "th_example"; return { thread, seq: 1 };
    // Orcie would fill in {{secret:CHAT_TOKEN}}, check the host against net, and send it.
    case "fetch": return p.method === "GET"
      ? { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(vendorMessage) }
      : { status: 201, headers: {}, body: "{}" };
    default: return { ok: true };
  }
}

send({ id: 1, method: "initialize", params: { api: "1.0.0", pluginId: "chat-bridge", grants } });
createInterface({ input: plugin.stdout }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method) {
    if (!msg.method.startsWith("kv.")) console.log(`plugin -> orcie: ${msg.method} ${JSON.stringify(msg.params)}`);
    if (msg.method === "register" && !listed(msg.params)) {
      // Orcie refuses a port the manifest doesn't list (plugin-host.md §4).
      console.error(`register ${JSON.stringify(msg.params)} refused: not_granted`);
      send({ id: msg.id, error: { code: -32000, message: "not_granted", data: { code: "not_granted" } } });
      process.exitCode = 1;
      return;
    }
    send({ id: msg.id, result: answer(msg.method, msg.params) });
    if (msg.method === "ready") send({ id: 2, method: "hook.request", params: { path: "events", headers: { "content-type": "application/json" }, body: event } });
    return;
  }
  console.log(`plugin answered call ${msg.id}: ${JSON.stringify(msg.result ?? msg.error)}`);
  if (msg.id === 2) {
    send({ id: 3, method: "tool.call", params: { name: "send_reply", input: { text: "Sorry about that, looking now." }, call: { agent: "ag_example", thread } } });
  } else if (msg.id === 3) {
    clearTimeout(timer);
    plugin.kill();
    if (msg.result?.text !== "Sent to Acme support.") process.exitCode = 1;
  }
});
