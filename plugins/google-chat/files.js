// files.js [automapal-orcie-frontend]: the file parts of the channel protocol (#1794, docs/design/d1794-channel-files.md in the
// Orcie repo, §2-§6) on top of the SDK copy in sdk.js, which predates them. Everything that knows the SDK lacks them is here, so
// when the SDK's own file helpers land this module goes and main.js calls those instead:
//
//   - `deliver(orcie, p)`: channel.deliver with `files[]`. The SDK refuses blank text before sending; a message with only files
//     goes out with a one-off marker as its text, which the connection below turns back into "" on the way to Orcie.
//   - `channel.file_get`: the SDK doesn't know the method, so the connection answers it with the plugin's `fileGet(params, host)`.
//     `host` has the calls fileGet needs (fetch, log, kv.get, oauth.bearer), sent with their own request ids.
//   - `channel.reply` with `files[]`: the SDK passes the reply on without them. The connection keeps them for `replyFiles(msg)`,
//     where onReply reads them and records one result per file, and adds those results to the `{ok: true}` that goes back.
"use strict";
const { randomUUID } = require("node:crypto");
const { createInterface } = require("node:readline");
const { PluginError } = require("./sdk.js");

const CODE = /^[a-z0-9_]{1,32}$/;
const FILES_ONLY = `orcie-files-only:${randomUUID()}`;
const record = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const replyKey = (p) => `${p.bindingRef}\n${p.threadRef}\n${p.key}`;
// channel.reply files waiting for onReply, by binding, thread and key.
const pending = new Map();

/** channel.deliver with files[]: `p.files` may be empty or missing, and the text blank when there are files. */
function deliver(orcie, p) {
  const files = Array.isArray(p.files) && p.files.length > 0 ? p.files : undefined;
  const { files: _drop, ...rest } = p;
  if (files === undefined) return orcie.channel.deliver(rest);
  return orcie.channel.deliver({ ...rest, text: typeof p.text === "string" && p.text.trim() === "" ? FILES_ONLY : p.text, files });
}

/** The files of the channel.reply onReply is handling, or undefined: `{files, results}`; set `results[i]` for each file. */
function replyFiles(msg) {
  const k = replyKey(msg);
  const entry = pending.get(k);
  pending.delete(k);
  return entry;
}

/** The plugin with the file parts added: `fileGet(params, host)` answers channel.file_get with {ok: true} or throws PluginError. */
function withFiles(plugin, { fileGet }) {
  function connect(link) {
    let nextId = 1;
    const waiting = new Map(); // our request id -> {resolve, reject}
    const replies = new Map(); // Orcie's channel.reply request id -> pending entry
    const raw = (msg) => link.send({ jsonrpc: "2.0", ...msg });
    function call(method, params) {
      const id = `files-${nextId++}`;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        raw({ id, method, params });
      });
    }
    const host = {
      fetch: (req) => call("fetch", req),
      log: async (level, text) => { await call("log", { level, text }); },
      kv: { get: async (key) => (await call("kv.get", { key })).value },
      oauth: {
        async bearer(p) {
          const r = await call("oauth.token", p);
          if (record(r) && "error" in r) throw new PluginError(r.error?.code ?? "error");
          return `Bearer ${r.accessToken}`;
        },
      },
    };
    const end = plugin.connect({
      send(msg) {
        if (msg.method === "channel.deliver" && msg.params?.text === FILES_ONLY) {
          msg = { ...msg, params: { ...msg.params, text: "" } };
        } else if (msg.method === undefined && replies.has(msg.id)) {
          const s = replies.get(msg.id);
          replies.delete(msg.id);
          if (pending.get(s.key) === s) pending.delete(s.key); // onReply never ran (unknown binding...)
          if (msg.result?.ok === true) msg = { ...msg, result: { ...msg.result, files: s.files.map((_, i) => s.results[i] ?? { error: "vendor_error" }) } };
        }
        link.send(msg);
      },
    });
    async function answerFileGet(msg) {
      let result;
      try {
        result = await fileGet(record(msg.params) ? msg.params : {}, host);
      } catch (e) {
        if (e instanceof PluginError && CODE.test(e.code)) result = { error: { code: e.code } };
        else {
          await host.log("error", `channel.file_get failed: ${e instanceof Error ? e.message : String(e)}`).catch(() => {});
          result = { error: { code: "error" } };
        }
      }
      if (msg.id !== undefined) raw({ id: msg.id, result });
    }
    return {
      receive(msg) {
        if (!record(msg)) return;
        if (msg.method === undefined && typeof msg.id === "string" && waiting.has(msg.id)) {
          const w = waiting.get(msg.id);
          waiting.delete(msg.id);
          if (record(msg.error)) {
            const data = record(msg.error.data) ? msg.error.data : {};
            w.reject(new PluginError(typeof data.code === "string" ? data.code : String(msg.error.message ?? "error"), data));
          } else w.resolve(msg.result);
          return;
        }
        if (msg.method === "channel.file_get") { void answerFileGet(msg); return; }
        if (msg.method === "channel.reply" && Array.isArray(msg.params?.files) && msg.params.files.length > 0) {
          const entry = { key: replyKey(msg.params), files: msg.params.files, results: [] };
          pending.set(entry.key, entry);
          if (msg.id !== undefined) replies.set(msg.id, entry);
        }
        end.receive(msg);
      },
    };
  }
  return {
    definition: plugin.definition,
    connect,
    serve({ input = process.stdin, output = process.stdout } = {}) {
      const end = connect({ send: (msg) => { output.write(`${JSON.stringify(msg)}\n`); } });
      createInterface({ input }).on("line", (line) => {
        if (line.trim() === "") return;
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        end.receive(msg);
      });
    },
  };
}

module.exports = { withFiles, deliver, replyFiles };
