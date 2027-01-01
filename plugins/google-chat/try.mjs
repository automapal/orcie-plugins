// A stand-in for Orcie, so you can run the plugin on your own machine: node try.mjs [automapal-orcie-frontend]
// It starts main.js and plays the host's side of docs/design/d1662-chat-channels.md §3.3 and §14: someone in a space mentions the
// app with the pairing code, then sends a message, the agent answers in the same thread, and the owner revokes the binding. The
// stand-in says yes to every hook.verify, hands out a made-up token for oauth.token, and answers every fetch itself, so nothing
// leaves your machine.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const plugin = spawn(process.execPath, [fileURLToPath(new URL("main.js", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
const send = (msg) => plugin.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const timer = setTimeout(() => { console.error("no answer within 10 s"); plugin.kill(); process.exit(1); }, 10_000);
const kv = new Map();
const seen = new Set();

// What the owner approved: here, everything the manifest asks for.
const manifest = JSON.parse(readFileSync(new URL("orcie-plugin.json", import.meta.url), "utf8"));
const grants = { ports: manifest.ports, net: manifest.net, secrets: [], people: [] };
const bindingRef = "cb_example";
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
// Google's signed JWT. This one isn't really signed: Orcie checks the signature (hook.verify), the plugin only reads aud.
const jwt = `${b64({ alg: "RS256", kid: "example" })}.${b64({ iss: "chat@system.gserviceaccount.com", aud: "123456789012", exp: 0 })}.c2ln`;
const event = (message) => JSON.stringify({
  type: "MESSAGE",
  space: { name: "spaces/AAA", spaceType: "SPACE", displayName: "Acme support" },
  user: { name: "users/111", displayName: "Ana", type: "HUMAN" },
  // "@Orcie" at the start, as Google marks the app's mention.
  message: { thread: { name: "spaces/AAA/threads/t1" }, annotations: [{ type: "USER_MENTION", startIndex: 0, length: 6, userMention: { user: { name: "users/app", type: "BOT" }, type: "MENTION" } }], ...message },
});
const hook = (id, body) => send({ id, method: "hook.request", params: {
  path: "events", bindingRef, requestId: `rq_${id}`, headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body,
} });

/** What Orcie answers each call the plugin makes. */
function answer(method, p) {
  seen.add(method);
  switch (method) {
    case "kv.get": return { value: kv.get(p.key) ?? null };
    case "kv.put": kv.set(p.key, p.value); return { ok: true };
    case "kv.delete": kv.delete(p.key); return { ok: true };
    case "hook.verify": return { ok: true };
    case "channel.pair": return { bindingRef };
    case "channel.deliver": return { seq: 1, thread: "ct_example" };
    // Orcie would sign in to Google with the binding's CHAT_KEY and hand back the access token.
    case "oauth.token": return { accessToken: "ya29.example", expiresAt: Date.now() + 3600_000 };
    // Orcie would check the host against net and send it to chat.googleapis.com.
    case "fetch": return { status: 200, headers: { "content-type": "application/json" }, body: "{\"name\":\"spaces/AAA/messages/out1\"}" };
    default: return { ok: true };
  }
}

send({ id: 1, method: "initialize", params: { api: "1.0.0", pluginId: "google-chat", grants } });
createInterface({ input: plugin.stdout }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method) {
    if (!msg.method.startsWith("kv.")) console.log(`plugin -> orcie: ${msg.method} ${JSON.stringify(msg.params)}`);
    send({ id: msg.id, result: answer(msg.method, msg.params) });
    if (msg.method === "ready") hook(2, event({ name: "spaces/AAA/messages/m0", text: "@Orcie orcie-7K3M9QXZ", argumentText: " orcie-7K3M9QXZ" }));
    return;
  }
  console.log(`plugin answered call ${msg.id}: ${JSON.stringify(msg.result ?? msg.error)}`);
  if (msg.id === 2) hook(3, event({ name: "spaces/AAA/messages/m1", text: "@Orcie my order hasn't arrived.", argumentText: " my order hasn't arrived." }));
  else if (msg.id === 3) {
    send({ id: 4, method: "channel.reply", params: { bindingRef, group: "spaces/AAA", replyTo: "spaces/AAA/messages/m1", threadRef: "ct_example", text: "Sorry about that, looking now.", key: "1" } });
  } else if (msg.id === 4) send({ id: 5, method: "channel.unbound", params: { bindingRef } });
  else if (msg.id === 5) {
    clearTimeout(timer);
    plugin.kill();
    const want = ["hook.verify", "channel.pair", "channel.deliver", "oauth.token", "fetch"];
    if (want.some((m) => !seen.has(m)) || kv.has(`space:${bindingRef}`)) { console.error("the loop didn't complete"); process.exitCode = 1; }
  }
});
