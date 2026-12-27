// The official Slack plugin: a notify channel that posts each notice to a Slack incoming webhook. [automapal-orcie-be-4]
// The owner pastes the webhook URL into the SLACK_WEBHOOK_URL slot, an owner-set URL slot ("url": true, plugin-host.md §2). The
// plugin only ever writes the placeholder `{{secret:SLACK_WEBHOOK_URL}}` as the whole fetch URL (§5, §6): it never sees the URL or its
// host, and Orcie checks the filled-in URL against the host the owner approved. Plain Node 20, no dependencies, no build step.
const { createInterface } = require("node:readline");

const PORT_ID = "slack";
const WEBHOOK = "{{secret:SLACK_WEBHOOK_URL}}";
/** Slack cuts a message's `text` at 40,000 characters; stay well under it. */
const MAX_TEXT = 3000;

// --- The link to Orcie: JSON-RPC 2.0, one JSON message per line on stdin and stdout. ---
let nextId = 1;
const waiting = new Map();
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });
}

/** A refusal Orcie can show: a short code of a-z, 0-9 and _. */
class Refusal extends Error {
  constructor(code) { super(code); this.code = code; }
}
const CODE = /^[a-z0-9_]{1,64}$/;

/** Slack mrkdwn needs only &, < and > escaped; anything else (a stray `<!channel>`, a `<url|label>`) then shows as typed. */
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/**
 * Bold title on the first line, the text under it. Line breaks in the title would break the bold, so they become spaces. mrkdwn has
 * no escape for `*`, and one in the title would end the bold early, so it becomes the look-alike `∗` (U+2217) there.
 */
function slackText(notice) {
  const title = escape(String(notice?.title ?? "").replace(/\s+/g, " ").trim().replace(/\*/g, "\u2217"));
  const text = escape(String(notice?.text ?? "").trim());
  const out = title && text ? `*${title}*\n${text}` : title ? `*${title}*` : text;
  if (out.length <= MAX_TEXT) return out;
  // Don't leave half an escape (`&am`) or half a surrogate pair at the cut.
  return `${out.slice(0, MAX_TEXT - 1).replace(/&[a-z]*$/, "").replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/** Slack's answer, as a refusal code. Its body is never passed on: Orcie shows only the code. */
function refusalFor(status) {
  if (status >= 300 && status < 400) return "slack_redirected";
  if (status === 400) return "slack_bad_message";
  if (status === 403 || status === 404 || status === 410) return "slack_webhook_gone"; // revoked, removed, or the channel archived
  if (status === 429) return "slack_rate_limited";
  if (status >= 500) return "slack_unavailable";
  return "slack_failed";
}

async function post(notice) {
  const text = slackText(notice);
  if (text === "") throw new Refusal("empty_notice");
  let res;
  try {
    res = await call("fetch", { url: WEBHOOK, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  } catch (e) {
    // Orcie's own refusal (no URL set yet, a host not approved, the minute's limit, a timeout): pass its code through.
    throw new Refusal(e instanceof Refusal && CODE.test(e.code) ? e.code : "fetch_failed");
  }
  if (!res || typeof res.status !== "number") throw new Refusal("fetch_failed");
  if (res.status < 200 || res.status >= 300) throw new Refusal(refusalFor(res.status));
}

const methods = {
  async initialize() {
    setImmediate(async () => {
      await call("register", { port: "notify", id: PORT_ID, label: "Slack" });
      await call("ready", {});
    });
    return {};
  },
  // Every notice goes to the one channel the webhook posts to, whoever it is for: personRef isn't used and isn't sent.
  async "notify.send"({ id, notice }) {
    if (id !== PORT_ID) throw new Refusal("unknown_port");
    await post(notice);
    return { ok: true };
  },
  // Nothing is kept per person.
  async "person.forget"() {
    return { ok: true };
  },
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (line.trim() === "") return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === undefined) {
    const w = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) w?.reject(new Refusal(msg.error.data?.code ?? msg.error.message));
    else w?.resolve(msg.result);
    return;
  }
  const method = methods[msg.method];
  try {
    if (!method) throw new Refusal("unknown_method");
    const result = await method(msg.params ?? {});
    if (msg.id !== undefined) send({ id: msg.id, result });
  } catch (e) {
    const code = e instanceof Refusal ? e.code : "error";
    if (!(e instanceof Refusal)) console.error(e);
    if (msg.id !== undefined) send({ id: msg.id, error: { code: -32000, message: code, data: { code } } });
  }
});
