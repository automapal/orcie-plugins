// slack-notify against a stand-in for Orcie's plugin host (plugin-host.md §4–§6). Run: npm test [automapal-orcie-be-4]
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
async function start(onFetch = () => ({ status: 200, headers: {}, body: "ok" })) {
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
  const init = await rpc("initialize", { api: "1.0.0", pluginId: "slack", grants: { ports: { notify: [{ id: "slack", label: "Slack" }] }, net: [], secrets: [] } });
  assert.deepEqual(init.result, {});
  await ready;
  const notify = (notice, id = "slack") => rpc("notify.send", { id, personRef: "pr_0123456789abcdef", notice });
  return { proc, calls, rpc, notify, fetches: () => calls.filter((c) => c.method === "fetch").map((c) => c.params), stderr: () => stderr, stop: () => proc.kill() };
}
const codeOf = (answer) => answer.error?.data?.code;
const refusal = (code) => Object.assign(new Error(code), { code });

test("the manifest asks for one owner-set URL slot and no net hosts", () => {
  const m = JSON.parse(readFileSync(here("../orcie-plugin.json"), "utf8"));
  assert.deepEqual(m.net, []);
  assert.deepEqual(m.secrets, [{ name: "SLACK_WEBHOOK_URL", label: "Slack incoming webhook URL", url: true }]);
  assert.equal(m.secrets[0].hosts, undefined, "a url slot never lists hosts (§2)");
  assert.deepEqual(m.ports, { notify: [{ id: "slack", label: "Slack" }] });
  assert.equal(m.people, undefined);
});

test("registers the slack notify port, then ready", async () => {
  const p = await start();
  try {
    assert.deepEqual(p.calls.map((c) => c.method), ["register", "ready"]);
    assert.deepEqual(p.calls[0].params, { port: "notify", id: "slack", label: "Slack" });
  } finally { p.stop(); }
});

test("notify.send posts the notice to the whole-URL slot as Slack JSON", async () => {
  const p = await start();
  try {
    const a = await p.notify({ title: "Ana needs your answer", text: "Request #7 is waiting in Needs you." });
    assert.deepEqual(a.result, { ok: true });
    const [f, ...rest] = p.fetches();
    assert.equal(rest.length, 0);
    assert.deepEqual(f, {
      url: "{{secret:SLACK_WEBHOOK_URL}}", method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "*Ana needs your answer*\nRequest #7 is waiting in Needs you." }),
    });
  } finally { p.stop(); }
});

test("the placeholder is only ever the whole URL, and personRef never leaves the plugin", async () => {
  const p = await start();
  try {
    await p.notify({ title: "{{secret:SLACK_WEBHOOK_URL}}", text: "pr_0123456789abcdef" });
    const f = p.fetches()[0];
    // Text that looks like a placeholder is sent as text; the host refuses a URL slot in a body anyway (§6).
    assert.equal(JSON.stringify(f.headers).includes("{{secret:"), false);
    assert.equal(f.url, "{{secret:SLACK_WEBHOOK_URL}}");
    await p.notify({ title: "Hi", text: "there" });
    assert.equal(JSON.stringify(p.fetches()[1]).includes("pr_0123456789abcdef"), false);
  } finally { p.stop(); }
});

test("escapes Slack's control characters so a notice can't ping @channel or hide a link", async () => {
  const p = await start();
  try {
    await p.notify({ title: "A & B\nline two", text: "<!channel> <https://evil.example|click> 1 < 2" });
    assert.equal(JSON.parse(p.fetches()[0].body).text, "*A &amp; B line two*\n&lt;!channel&gt; &lt;https://evil.example|click&gt; 1 &lt; 2");
  } finally { p.stop(); }
});

test("a * in the title doesn't end the bold early; one in the text is left as typed", async () => {
  const p = await start();
  try {
    await p.notify({ title: "Deploy *prod* failed*", text: "see *logs*" });
    assert.equal(JSON.parse(p.fetches()[0].body).text, "*Deploy \u2217prod\u2217 failed\u2217*\nsee *logs*");
  } finally { p.stop(); }
});

test("a long notice is cut under Slack's limit without half an escape", async () => {
  const p = await start();
  try {
    await p.notify({ title: "T", text: "&".repeat(5000) });
    const text = JSON.parse(p.fetches()[0].body).text;
    assert.ok(text.length <= 3000, `length ${text.length}`);
    assert.match(text, /(&amp;)+…$/);
  } finally { p.stop(); }
});

test("title only, text only, and an empty notice", async () => {
  const p = await start();
  try {
    await p.notify({ title: "Only a title", text: "" });
    await p.notify({ title: "", text: "Only text" });
    assert.deepEqual(p.fetches().map((f) => JSON.parse(f.body).text), ["*Only a title*", "Only text"]);
    assert.equal(codeOf(await p.notify({ title: " ", text: "" })), "empty_notice");
    assert.equal(p.fetches().length, 2);
  } finally { p.stop(); }
});

test("Slack's error answers become fixed codes, never Slack's own text", async () => {
  const cases = [[302, "slack_redirected"], [400, "slack_bad_message"], [403, "slack_webhook_gone"], [404, "slack_webhook_gone"],
    [410, "slack_webhook_gone"], [429, "slack_rate_limited"], [500, "slack_unavailable"], [503, "slack_unavailable"], [418, "slack_failed"]];
  let status = 200;
  const p = await start(() => ({ status, headers: {}, body: "invalid_token: hooks.slack.com/services/T000/B000/XXXX" }));
  try {
    for (const [s, code] of cases) {
      status = s;
      const a = await p.notify({ title: "t", text: "x" });
      assert.equal(codeOf(a), code, `status ${s}`);
      assert.equal(a.error.message, code);
      assert.equal(JSON.stringify(a).includes("hooks.slack.com"), false);
    }
    status = 204;
    assert.deepEqual((await p.notify({ title: "t", text: "x" })).result, { ok: true });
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
    assert.equal(codeOf(await p.notify({ title: "t", text: "x" }, "other")), "unknown_port");
    assert.equal(codeOf(await p.rpc("signin.begin", { id: "x" })), "unknown_method");
    assert.deepEqual((await p.rpc("person.forget", { personRef: "pr_0123456789abcdef" })).result, { ok: true });
    assert.equal(p.fetches().length, 0);
    assert.equal(p.stderr(), "");
  } finally { p.stop(); }
});
