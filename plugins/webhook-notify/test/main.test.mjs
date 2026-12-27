// webhook-notify against a stand-in for Orcie's plugin host (plugin-host.md §4–§6). Run: npm test [automapal-orcie-be]
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Starts main.js and plays the host. `onFetch(params)` answers each `fetch` call: an object is the result, an Error with a
 * `code` is a host refusal. Resolves once the plugin has registered and said ready.
 */
async function start(onFetch = () => ({ status: 204, headers: {}, body: "" })) {
  const proc = spawn(process.execPath, [here("../main.js")], { stdio: ["pipe", "pipe", "pipe"] });
  const calls = [];
  const answers = new Map();
  let next = 1;
  let stderr = "";
  proc.stderr.on("data", (c) => { stderr += c; });
  const write = (m) => proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  let readyResolve;
  const ready = new Promise((r) => { readyResolve = r; });
  createInterface({ input: proc.stdout }).on("line", async (line) => {
    const m = JSON.parse(line);
    assert.equal(m.jsonrpc, "2.0");
    if (m.method === undefined) { answers.get(m.id)?.(m); return; }
    calls.push({ method: m.method, params: m.params });
    if (m.method === "fetch") {
      try { write({ id: m.id, result: await onFetch(m.params) }); } catch (e) {
        write({ id: m.id, error: { code: -32000, message: e.code, data: { code: e.code } } });
      }
      return;
    }
    write({ id: m.id, result: { ok: true } });
    if (m.method === "ready") readyResolve();
  });
  const rpc = (method, params) => {
    const id = next++;
    return new Promise((r) => { answers.set(id, r); write({ id, method, params }); });
  };
  const init = await rpc("initialize", { api: "1.0.0", pluginId: "webhook", grants: { ports: { notify: [{ id: "webhook", label: "Webhook" }] }, net: [], secrets: [] } });
  assert.deepEqual(init.result, {});
  await ready;
  const notify = (notice, id = "webhook") => rpc("notify.send", { id, personRef: "pr_0123456789abcdef", notice });
  const fetches = () => calls.filter((c) => c.method === "fetch").map((c) => c.params);
  return { calls, rpc, notify, fetches, bodies: () => fetches().map((f) => JSON.parse(f.body)), stderr: () => stderr, stop: () => proc.kill() };
}
const codeOf = (answer) => answer.error?.data?.code;
const refusal = (code) => Object.assign(new Error(code), { code });

test("the manifest asks for one owner-set URL slot and no net hosts", () => {
  const m = JSON.parse(readFileSync(here("../orcie-plugin.json"), "utf8"));
  assert.equal(m.id, "webhook");
  assert.deepEqual(m.net, []);
  assert.deepEqual(m.secrets, [{ name: "WEBHOOK_URL", label: "Webhook URL", url: true }]);
  assert.equal(m.secrets[0].hosts, undefined, "a url slot never lists hosts (§2)");
  assert.deepEqual(m.ports, { notify: [{ id: "webhook", label: "Webhook" }] });
  assert.equal(m.people, undefined);
});

test("registers the webhook notify port, then ready", async () => {
  const p = await start();
  try {
    assert.deepEqual(p.calls.map((c) => c.method), ["register", "ready"]);
    assert.deepEqual(p.calls[0].params, { port: "notify", id: "webhook", label: "Webhook" });
  } finally { p.stop(); }
});

test("notify.send POSTs {title, text} as JSON to the whole-URL slot", async () => {
  const p = await start();
  try {
    const a = await p.notify({ title: "Ana needs your answer", text: "Request #7 is waiting in Needs you." });
    assert.deepEqual(a.result, { ok: true });
    const [f, ...rest] = p.fetches();
    assert.equal(rest.length, 0);
    assert.deepEqual(f, {
      url: "{{secret:WEBHOOK_URL}}", method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Ana needs your answer", text: "Request #7 is waiting in Needs you." }),
    });
  } finally { p.stop(); }
});

test("the placeholder is only ever the whole URL, and personRef never leaves the plugin", async () => {
  const p = await start();
  try {
    await p.notify({ title: "{{secret:WEBHOOK_URL}}", text: "hi" });
    const f = p.fetches()[0];
    // Text that looks like a placeholder is sent as text; the host refuses a URL slot in a body anyway (§6).
    assert.equal(JSON.stringify(f.headers).includes("{{secret:"), false);
    assert.equal(f.url, "{{secret:WEBHOOK_URL}}");
    await p.notify({ title: "Hi", text: "there" });
    assert.equal(JSON.stringify(p.fetches()[1]).includes("pr_0123456789abcdef"), false);
  } finally { p.stop(); }
});

test("the title becomes one line, the text keeps its line breaks, and both are trimmed", async () => {
  const p = await start();
  try {
    await p.notify({ title: "  A & B\nline two ", text: "\n first\nsecond <b>  " });
    assert.deepEqual(p.bodies()[0], { title: "A & B line two", text: "first\nsecond <b>" });
  } finally { p.stop(); }
});

test("a long notice is cut with an ellipsis, never through a surrogate pair", async () => {
  const p = await start();
  try {
    await p.notify({ title: "t".repeat(2000), text: `${"x".repeat(19_998)}😀😀` });
    const { title, text } = p.bodies()[0];
    assert.equal(title.length, 500);
    assert.ok(title.endsWith("…"));
    assert.ok(text.length <= 20_000, `length ${text.length}`);
    assert.equal(text, `${"x".repeat(19_998)}…`);
  } finally { p.stop(); }
});

test("title only, text only, missing fields, and an empty notice", async () => {
  const p = await start();
  try {
    await p.notify({ title: "Only a title", text: "" });
    await p.notify({ title: "", text: "Only text" });
    await p.notify({ text: 42 });
    assert.deepEqual(p.bodies(), [{ title: "Only a title", text: "" }, { title: "", text: "Only text" }, { title: "", text: "42" }]);
    assert.equal(codeOf(await p.notify({ title: " ", text: "\n" })), "empty_notice");
    assert.equal(codeOf(await p.notify(undefined)), "empty_notice");
    assert.equal(p.fetches().length, 3);
  } finally { p.stop(); }
});

test("the receiver's error answers become fixed codes, never its own text", async () => {
  const cases = [[301, "webhook_redirected"], [307, "webhook_redirected"], [400, "webhook_rejected"], [401, "webhook_unauthorized"],
    [403, "webhook_unauthorized"], [404, "webhook_gone"], [410, "webhook_gone"], [413, "webhook_too_large"], [422, "webhook_rejected"],
    [429, "webhook_rate_limited"], [500, "webhook_unavailable"], [503, "webhook_unavailable"], [199, "webhook_failed"]];
  let status = 200;
  const p = await start(() => ({ status, headers: {}, body: "bad token for receiver.example/hook/SECRET" }));
  try {
    for (const [s, code] of cases) {
      status = s;
      const a = await p.notify({ title: "t", text: "x" });
      assert.equal(codeOf(a), code, `status ${s}`);
      assert.equal(a.error.message, code);
      assert.equal(JSON.stringify(a).includes("receiver.example"), false);
    }
    for (status of [200, 201, 202, 204]) assert.deepEqual((await p.notify({ title: "t", text: "x" })).result, { ok: true });
  } finally { p.stop(); }
});

test("the host's own fetch refusals pass through as their code", async () => {
  let code = "secret_unset";
  const p = await start(() => { throw refusal(code); });
  try {
    for (code of ["secret_unset", "host_not_granted", "rate_limited", "timeout", "forbidden_address"]) {
      assert.equal(codeOf(await p.notify({ title: "t", text: "x" })), code);
    }
    code = "Not A Code!";
    assert.equal(codeOf(await p.notify({ title: "t", text: "x" })), "fetch_failed");
  } finally { p.stop(); }
});

test("a malformed fetch answer is fetch_failed", async () => {
  const p = await start(() => ({ headers: {} }));
  try { assert.equal(codeOf(await p.notify({ title: "t", text: "x" })), "fetch_failed"); } finally { p.stop(); }
});

test("refuses another port id and unknown methods; person.forget is ok", async () => {
  const p = await start();
  try {
    assert.equal(codeOf(await p.notify({ title: "t", text: "x" }, "notes")), "unknown_port");
    assert.equal(codeOf(await p.rpc("signin.begin", { id: "x" })), "unknown_method");
    assert.deepEqual((await p.rpc("person.forget", { personRef: "pr_0123456789abcdef" })).result, { ok: true });
    assert.equal(p.fetches().length, 0);
    assert.equal(p.stderr(), "");
  } finally { p.stop(); }
});
