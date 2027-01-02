// A copy of the Orcie plugin SDK runtime (@orcie/plugin-sdk definePlugin, PluginError, findPairingCode), bundled so the package
// runs with nothing installed. Built from automapal/orcie packages/plugin-sdk/src/runtime.ts (orcie#2076 @f2657d87, on main) with:
//   esbuild packages/plugin-sdk/src/runtime.ts --bundle --platform=node --target=node20 --format=cjs --outfile=sdk.js
// No hand edits. Replace the file with `require("@orcie/plugin-sdk")` once the SDK is published (plugin-host.md §10.1). [automapal-orcie-frontend] [automapal-orcie-be-3]
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// packages/plugin-sdk/src/runtime.ts
var runtime_exports = {};
__export(runtime_exports, {
  PluginError: () => PluginError,
  bindingKey: () => bindingKey,
  definePlugin: () => definePlugin,
  deliverShapeError: () => deliverShapeError,
  findPairingCode: () => findPairingCode,
  originKey: () => originKey
});
module.exports = __toCommonJS(runtime_exports);
var import_node_readline = require("node:readline");

// packages/contract/dist/src/permissions.js
var OWNER_ONLY_PERMISSIONS = [
  "people.view",
  "people.manage",
  "people.signout",
  "vault.use",
  "settings.signin",
  "settings.plugins",
  "settings.billing",
  "audit.view"
];
var LEGACY_KEY = {
  "rooms.read": ["room.read"],
  "rooms.post": ["room.post"],
  "agents.view": ["agent.view"],
  "agents.manage": ["agent.configure", "agent.run", "room.manage", "agent.share"],
  "people.view": ["people.view"],
  "people.manage": ["people.manage"],
  "people.signout": ["people.signout"],
  "vault.use": ["vault.use"],
  "settings.signin": ["settings.signin"],
  "settings.plugins": ["settings.plugins"],
  "settings.billing": ["settings.billing"],
  "audit.view": ["audit.view"]
};
var OWNER_ONLY_VERBS = OWNER_ONLY_PERMISSIONS.flatMap((k) => LEGACY_KEY[k]);

// packages/contract/dist/src/session-policy.js
var MIN = 6e4;
var HOUR = 60 * MIN;
var DAY = 24 * HOUR;
var SESSION_POLICY_DEFAULTS = {
  idleMs: 14 * DAY,
  maxMs: 30 * DAY,
  renew: true,
  recheckMs: 15 * MIN,
  graceMs: HOUR,
  geo: "off"
};
var SESSION_POLICY_LIMITS = {
  idleMs: { min: 5 * MIN, max: 90 * DAY },
  maxMs: { max: 365 * DAY },
  recheckMs: { min: MIN, max: DAY },
  graceMs: { min: 0, max: 7 * DAY },
  overrides: 100
};

// packages/contract/dist/src/agents.js
var ORG_LIMITS = { team: 60, responsibilities: 1e3 };
var PROFILE_LIMITS = { role: 60, description: 200, instructions: 4e3, skills: 300, startingMemory: 4e3 };
var HIRE_PLAN_LIMITS = {
  name: 40,
  role: PROFILE_LIMITS.role,
  purpose: ORG_LIMITS.responsibilities,
  team: ORG_LIMITS.team,
  reportsTo: 40,
  providerId: 40,
  model: 80,
  skills: PROFILE_LIMITS.skills,
  startingMemory: PROFILE_LIMITS.startingMemory,
  notes: 1e3
};
var SECRET_WORD = "(?:key|token|secret|passwd|password|pwd|credentials?|auth)";
var SECRET_FLAG = new RegExp(`^-{1,2}[A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*$`, "i");
var SECRET_FLAG_EQ = new RegExp(`^(-{1,2}[A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*=)[\\s\\S]+$`, "i");
var SECRET_NAME = `(?:[A-Za-z_][A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*|${SECRET_WORD}(?:[_.0-9-][A-Za-z0-9_.-]*)?)`;
var SECRET_ASSIGN = new RegExp(`^(${SECRET_NAME}=)[\\s\\S]+$`, "i");
var INLINE_START = "(^|[\\s;&|(])";
var INLINE_VALUE = `(?!-)('[^']*'|"[^"]*"|[^\\s;&|)'"]+)`;
var INLINE_FLAG = new RegExp(`${INLINE_START}(-{1,2}[A-Za-z0-9_.-]*${SECRET_WORD}[A-Za-z0-9_.-]*(?:=|[ \\t]+))${INLINE_VALUE}`, "gi");
var INLINE_ASSIGN = new RegExp(`${INLINE_START}(${SECRET_NAME}=)${INLINE_VALUE}`, "gi");
var SECRET_HEADER = new RegExp(`^((?:-{1,2}[A-Za-z0-9_.-]+=)?[A-Za-z0-9_-]*(?:${SECRET_WORD}|cookie)[A-Za-z0-9_-]*\\s*:(?!//)\\s*)\\S[\\s\\S]*$`, "i");
var JSON_SECRET = new RegExp(`("[^"]*(?:${SECRET_WORD}|cookie)[^"]*"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, "gi");
var JSON_SECRET_SQ = new RegExp(`('[^']*(?:${SECRET_WORD}|cookie)[^']*'\\s*:\\s*)'(?:[^'\\\\]|\\\\.)*'`, "gi");
var JSON_SECRET_ARRAY = new RegExp(`("[^"]*(?:${SECRET_WORD}|cookie)[^"]*"\\s*:\\s*\\[)([^\\]]*)\\]`, "gi");
var JSON_SECRET_BARE = new RegExp(`("[^"]*(?:${SECRET_WORD}|cookie)[^"]*"\\s*:\\s*)(-?\\d[\\d.eE+-]*|true|false)(?![\\w.+-])`, "gi");
var KNOWN_TOKEN = /^(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abposr]-[\w-]{10,}|xapp-[\w-]{10,}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|sk-[\w-]{16,}|[sr]k_(?:live|test)_\w{10,}|glpat-[\w-]{20,}|A[KS]IA[0-9A-Z]{16}|AIza[\w-]{35}|eyJ[\w-]+\.[\w-]+\.[\w-]+)$/;
var KNOWN_TOKEN_IN = new RegExp(`(?<![\\w./-])${KNOWN_TOKEN.source.slice(1, -1)}(?![\\w-])`, "g");

// packages/contract/dist/src/reminders.js
var REMINDER_LIMITS = {
  note: 500,
  /** Pending reminders per agent; a new one beyond this is refused. */
  pendingPerAgent: 50,
  /** How far ahead a reminder may be set: 1 minute to 14 days. */
  minAheadMs: 6e4,
  maxAheadMs: 14 * 24 * 36e5
};
var ACTIVITY_DETAIL_MAX_BYTES = 16 * 1024;

// packages/contract/dist/src/requests.js
var REQUEST_LIMITS = {
  titleMax: 120,
  bodyMax: 4e3,
  optionsMin: 2,
  optionsMax: 6,
  optionMax: 40,
  actionMax: 500,
  answerTextMax: 2e3,
  openPerAgent: 10,
  asksPerHour: 20,
  snoozeMinMinutes: 5,
  snoozeMaxMinutes: 7 * 24 * 60,
  approvalHours: 24,
  historyMax: 200
};

// packages/contract/dist/src/files.js
var FILE_LIMITS = {
  maxBytes: 25 * 1024 * 1024,
  nameMax: 120,
  attachmentsPerMessage: 10,
  /** share_file bytes per agent per UTC day; over it: 429 file_quota. Every quota refusal is audited as file.refused, with
   *  the limit's name (agentBytesPerDay, agentTotalBytes or instanceBytes) in the detail. */
  agentBytesPerDay: 200 * 1024 * 1024,
  /** All files agents shared, together; over it: 507 agent_disk_quota, so the owner always keeps room for uploads. */
  agentTotalBytes: 4 * 1024 * 1024 * 1024,
  /** All stored files of the instance, owner uploads included; over it: 507 disk_quota. */
  instanceBytes: 5 * 1024 * 1024 * 1024
};

// packages/contract/dist/src/external.js
var EXTERNAL_DEVICE_LIMITS = {
  maxDevices: 20,
  helloPerMinute: 10,
  heartbeatMs: 25e3,
  onlineMs: 75e3,
  seenWriteMs: 1e4,
  pruneOfflineMs: 30 * 864e5,
  sessionsMax: 64,
  adaptersMax: 16,
  capabilitiesMax: 16,
  nameMax: 64
};

// packages/contract/dist/src/peers.js
var PEER_LIMITS = {
  codeTtlMs: 10 * 6e4,
  /** A frame's timestamp may differ from this server's clock (the test clock, in tests) by at most this much. */
  clockSkewMs: 5 * 6e4,
  labelMax: 60,
  nameMax: 60,
  frameMaxBytes: 1024 * 1024,
  pendingCodesMax: 5,
  peersMax: 50,
  /** POST /api/peers/accept attempts per minute, per instance. */
  acceptsPerMinute: 10,
  /** A dial must finish the TLS handshake within this; a connection must send its first frame within this. */
  handshakeMs: 5e3,
  /** Open connections on the peer listener. */
  maxConnections: 32,
  /** How long an ended code's state can still be read. */
  codeStateKeepMs: 60 * 6e4
};
var PEER_RELAY_SKEW_MS = 5 * 6e4;

// packages/contract/dist/src/room-frames.js
var ROOM_LIMITS = {
  /** A room frame, as serialized JSON, in bytes. */
  frameMaxBytes: 32 * 1024,
  /** Message text, in characters (well inside the frame limit even when every character is multi-byte). */
  textMax: 8e3,
  idMax: 100,
  nameMax: 100,
  /** Display names and org labels. */
  labelMax: 60,
  orgsMax: 20,
  remoteAgentsPerRoom: 10,
  /** Agent adds and removes per peer per hour. */
  agentChangesPerHour: 30,
  /** Agents added or removed in one `room.agents` frame. */
  agentsPerFrame: 10,
  roomsPerPeer: 50,
  /** `room.reply` frames per peer per minute; the 21st is refused. */
  repliesPerMinute: 20,
  /** D105: `room.post` frames (the guest owner's own posts) per peer per minute, a cap of their own; the 21st is refused. */
  postsPerMinute: 20,
  /** C3 #359: `room.activity` frames per peer per minute; the 61st is refused. */
  activityPerMinute: 60,
  /** C3 #359: a tool label in `room.activity`, in characters (the local activity label's own alphabet). */
  activityToolMax: 40,
  /** C3 #359: a remote agent's live state falls back to idle this long after its last `room.activity`. */
  activityTtlMs: 2 * 6e4,
  /** What the host keeps for a peer that has not acked, and for how long. */
  resendMaxBytes: 5 * 1024 * 1024,
  resendMaxMs: 24 * 60 * 6e4,
  /** An invite that is not answered. */
  inviteTtlMs: 7 * 24 * 60 * 6e4,
  /** Release 2: pending invites and applications from one identifier in a day (the 6th is refused), and pending in total (the 51st). */
  pendingPerIdentifierPerDay: 5,
  pendingTotal: 50,
  /** #484: files named on one `room.msg`. */
  filesPerMsg: 10,
  /** #484: one `room.file_chunk` carries at most this many raw bytes (base64 in the frame, well inside frameMaxBytes). */
  fileChunkBytes: 16 * 1024,
  /** #484: `room.file_get` frames per peer per minute; the 11th is refused with `rate`. */
  fileGetsPerMinute: 10,
  /** #484: a file the host will serve to a guest, in bytes (the same as FILE_LIMITS.maxBytes). */
  fileMaxBytes: 25 * 1024 * 1024
};
var NAME_BAD = new RegExp("[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\u115f\\u1160\\u3164\\uffa0]|^\\p{M}", "u");

// packages/contract/dist/src/shared-agents.js
var SHARED_AGENT_LIMITS = {
  /** Every shared-agent frame. */
  frameMaxBytes: 32 * 1024,
  /** Text of an `agent.dm`. */
  textMaxBytes: 8 * 1024,
  /** Text of an `agent.reply`: cut at a UTF-8 boundary with REPLY_CUT_MARKER so it always fits frameMaxBytes. */
  replyMaxBytes: 16 * 1024,
  listCacheMs: 3e4,
  /** `agent.dm` frames per minute, all agents of one peer together. */
  dmPerMinutePerPeer: 20,
  /** Refusals to one pairing in a minute that are audited as peer.abuse (Q5: audit only). */
  abuseRefusalsPerMinute: 10,
  concurrentTurnsPerPeerAgent: 1,
  queuedTurnsPerPeerAgent: 3,
  sharesPerPeerMax: 20,
  /** Share of the agent's daily budget that one peer's turns together may use, in percent. Set per share. */
  peerBudgetPctDefault: 25,
  /** Share of the agent's daily budget that all peers' turns together may use, percent; default 50, per agent, 1..99. */
  peerBudgetTotalPctDefault: 50,
  peerBudgetTotalPctMax: 99,
  /** Refusals from one peer in a minute that are audited once as peer.abuse. */
  abusePerMinute: 10
};

// packages/contract/dist/src/providers.js
var PROVIDERS = {
  claude: { name: "Claude", models: ["sonnet", "opus", "haiku"] },
  // gpt-5.5 is refused for Codex on a ChatGPT login; the ChatGPT /codex/models list for the owner offers gpt-6-luna and
  // gpt-5.6-luna (not gpt-6-sol, the CLI default). The server narrows this list to what the signed-in account offers (D68).
  // D123 (owner, 2026-12-15): the picker lists every model the ChatGPT account offers (accountList), as for OpenRouter; only the
  // ones in `supported` can be hired or switched to, the rest say "not supported yet" (their request shape isn't checked).
  // gpt-6.3-astra (#236): in the Codex 0.180.0 catalog (minimal_client_version 0.177.0), code-mode only like the luna models.
  openai: { name: "OpenAI", models: ["gpt-6-luna", "gpt-5.6-luna", "gpt-6.3-astra"], retired: ["gpt-5.5", "gpt-6-sol"], accountList: true, supported: ["gpt-6-luna", "gpt-5.6-luna", "gpt-6.3-astra"] },
  // D103: runs the Gemini CLI, signed in with the owner's Google account ("Login with Google"). Models the pinned CLI (0.73.0) knows;
  // narrowed to what the account offers when that is known.
  // D112: Claude Code against OpenRouter's Anthropic-compatible API, signed in with the owner's OpenRouter key. OpenRouter's own ids;
  // the picker narrows this to OpenRouter's model list when it can be read.
  openrouter: { name: "OpenRouter", models: ["anthropic/claude-sonnet-4.5", "openai/gpt-5", "google/gemini-2.5-pro", "deepseek/deepseek-chat-v3.1"], accountList: true },
  // D138: Claude Code against DeepSeek's Anthropic-compatible API, signed in with the owner's own DeepSeek key. A fixed list of two: the
  // names on DeepSeek's Anthropic-API page (2026-12-17); any other non-Claude name is a 400 there, so the first release's deepseek-chat and
  // deepseek-reasoner are retired (agents on them move to the default at start-up).
  deepseek: { name: "DeepSeek", models: ["deepseek-flash", "deepseek-v4-pro"], retired: ["deepseek-chat", "deepseek-reasoner"] },
  // #558: Claude Code against a model server the owner runs (vLLM, Ollama: POST /v1/messages). No fixed list: the models are whatever
  // the registered endpoint lists. An endpoint is a provider account (#474) with a baseUrl; see LocalEndpoint.
  gemini: { name: "Gemini", models: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-3-pro-preview", "gemini-3-flash-preview"] },
  local: { name: "Local model", models: [], accountList: true }
};
var PROVIDER_ORDER = Object.keys(PROVIDERS);

// packages/contract/dist/src/export-bundle.js
var KDF_LIMITS = { minN: 131072, maxN: 262144, r: 8, maxP: 4, maxmemBytes: 288 * 1024 ** 2 };
var BUNDLE_MAX_BYTES = 50 * 1024 ** 3;
var UNPACKED_MAX_BYTES = 100 * 1024 ** 3;

// packages/contract/dist/src/self-edit.js
var SELF_EDIT_FIELD_MAX = { instructions: PROFILE_LIMITS.instructions, skills: PROFILE_LIMITS.skills };

// packages/contract/dist/src/plugins.js
var PLUGIN_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
var PLUGIN_PORT_ID = PLUGIN_ID;
var PLUGIN_API_VERSION = "1.2.0";
var PLUGIN_SIGNIN_CHECK_REASONS = ["unknown", "disabled", "revoked"];
var PLUGIN_LIMITS = {
  /** §7: the package's files together, unpacked. */
  unpackedBytes: 20 * 1024 * 1024,
  /** The uploaded file, gzipped or not: the unpacked cap plus room for tar headers and padding. */
  packageBytes: 36 * 1024 * 1024,
  entries: 1e4,
  pathChars: 255,
  manifestBytes: 64 * 1024,
  signatureBytes: 4096,
  nameChars: 64,
  authorChars: 128,
  labelChars: 64,
  portsPerKind: 8,
  netHosts: 32,
  secrets: 16,
  /** #1440 slice 3b: of those, the most that may be `"url": true`. */
  urlSlots: 4,
  /** §4 hooks: the default and the most a manifest may ask for. */
  hookBodyDefault: 64 * 1024,
  hookBodyMax: 1024 * 1024,
  /** §4 protocol. */
  callTimeoutMs: 1e4,
  readyTimeoutMs: 2e4,
  messageBytes: 1024 * 1024,
  kvBytes: 1024 * 1024
};
var PLUGIN_AGENT_LIMITS = {
  /** §2 `ports.messages[]`. */
  messagesEntries: 4,
  messageLabelChars: 40,
  /** §3.2 `messages.post`: the member's `MEMBER_TEXT_MAX`. */
  postTextChars: 8e3,
  /** §3.5. */
  postsPerMinute: 30,
  postsPerThreadMinute: 10,
  postsPerDay: 2e3,
  /** §3.2 `key`: idempotent for 24 h, at most 10 000 kept per install. */
  postKeyChars: 128,
  postKeyTtlMs: 24 * 60 * 60 * 1e3,
  postKeys: 1e4,
  /** §2 `tools[]`. */
  tools: 16,
  toolDescriptionChars: 1024,
  toolSchemaBytes: 16 * 1024,
  /** §4.3 `tool.call`. */
  toolTimeoutMs: 3e4,
  toolInputBytes: 64 * 1024,
  toolOutputBytes: 64 * 1024,
  /** §4.5 reply guards: per thread in the window, and per plugin a day. */
  repliesPerThread: 5,
  replyWindowMs: 10 * 60 * 1e3,
  repliesPerDay: 200
};
var PLUGIN_TOOL_LABELS = ["read", "write"];
var PLUGIN_CHAT_CHANNEL_LIMITS = {
  /** §2 `ports.channels[]`. */
  channelsEntries: 2,
  channelLabelChars: 40,
  channelSecrets: 4,
  /** §3.1/§3.2 field lengths. */
  tenantChars: 255,
  groupChars: 255,
  vendorIdChars: 128,
  senderNameChars: 40,
  groupLabelChars: 40,
  deliverTextChars: 8e3,
  /** §3.1 pairing: a code lives 10 min; 5 bad codes in 10 min lock pairing for 10 min. */
  pairCodeTtlMs: 10 * 60 * 1e3,
  pairBadCodes: 5,
  pairBadWindowMs: 10 * 60 * 1e3,
  pairLockMs: 10 * 60 * 1e3,
  /** §3.2 deliver rates. */
  deliversPerBindingMinute: 30,
  deliversPerSenderMinute: 6,
  deliversPerInstallMinute: 120,
  deliversPerInstallDay: 3e3,
  /** §3.2 dedupe: event rows per install, event keys for 24 h, message keys for 30 days. */
  eventRows: 1e5,
  eventKeyTtlMs: 24 * 60 * 60 * 1e3,
  messageKeyTtlMs: 30 * 24 * 60 * 60 * 1e3,
  /** §4 replies. */
  replyTextChars: 4e3,
  repliesPerThread: 10,
  replyWindowMs: 10 * 60 * 1e3,
  repliesPerBindingDay: 500,
  replyRetries: 3,
  replyRetryWindowMs: 2 * 60 * 1e3,
  /** §3.4 hooks: the per-binding key, verifies per request, how long a requestId stays valid, timestamp skew. */
  hookKeyChars: 22,
  verifiesPerRequest: 4,
  requestIdTtlMs: 6e4,
  timestampWindowMs: 5 * 60 * 1e3,
  /** #1795 §14.1/§14.2 [automapal-orcie-be]: `jwt-rs256`: the token, the key set, skew, the key-set cache and its fetch. */
  issuerChars: 255,
  audienceChars: 255,
  jwtTokenBytes: 8192,
  jwksBytes: 65536,
  jwtSkewMs: 5 * 60 * 1e3,
  jwksMinMs: 5 * 60 * 1e3,
  jwksMaxMs: 24 * 60 * 60 * 1e3,
  jwksDefaultMs: 60 * 60 * 1e3,
  jwksRefetchMs: 60 * 1e3,
  jwksStaleMs: 24 * 60 * 60 * 1e3,
  jwksTimeoutMs: 1e4
};
var MB = 1024 * 1024;
var PLUGIN_CHANNEL_FILE_LIMITS = {
  /** §2 `files.maxBytes`: 1 KB to the file store's cap. */
  maxBytesMin: 1024,
  maxBytes: FILE_LIMITS.maxBytes,
  /** §4.2 step 3: the binding's own cap until the owner changes it. */
  bindingBytesDefault: 10 * MB,
  /** §3.1 `files[]` per delivery or reply, and a `key`'s length. */
  filesPerMessage: FILE_LIMITS.attachmentsPerMessage,
  keyChars: 512,
  /** §4.2 step 2: inbound budget per binding. */
  inFilesPerDay: 50,
  inBytesPerDay: 200 * MB,
  storedBytes: 1024 * MB,
  /** §3.2: a saveRef lives 2 min; one transfer gets 60 s; nothing saved in 2 min is `stalled`, retried once after 30 s. */
  saveRefTtlMs: 2 * 60 * 1e3,
  transferTimeoutMs: 6e4,
  stalledMs: 2 * 60 * 1e3,
  retryAfterMs: 3e4,
  /** §3.2: downloads at once per install and pending per binding; over that, `busy`. */
  downloadsPerInstall: 4,
  pendingPerBinding: 20,
  /** §4.3: a held file is kept 7 days, then `expired`; a scanner that doesn't answer in 60 s leaves it held. */
  heldMs: 7 * 24 * 60 * 60 * 1e3,
  scanWaitMs: 6e4,
  /** §5: a `text/plain` file up to 32 KB is quoted in the turn; the turn waits up to 60 s for `scanning` files. */
  textQuoteBytes: 32 * 1024,
  turnWaitMs: 6e4,
  /** §6 step 6: outbound rate per binding; over it, `limited`. */
  outFilesPerHour: 20,
  outBytesPerDay: 200 * MB,
  /** §7: a revoke cuts a running transfer within 5 s. */
  revokeCutMs: 5e3
};
var PLUGIN_OAUTH_LIMITS = {
  perMinute: 30,
  marginMs: 6e4,
  responseMaxBytes: 64 * 1024,
  scopes: 8,
  scopeChars: 200,
  tokenChars: 4096,
  assertionSeconds: 300,
  expiresInMin: 60,
  expiresInMax: 86400
};
var PLUGIN_CHANNEL_PAIR_CODE = /^orcie-[0-9A-HJKMNP-TV-Z]{8}$/;
var PLUGIN_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
var PLUGIN_TOOL_ERROR_CODE = /^[a-z0-9_]{1,32}$/;
var PLUGIN_HOOK_PATH = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
var PLUGIN_CLOUD_CALL_LIMITS = { perMinute: 60, mediaBytesPerDay: 50 * 1024 * 1024, bodyBytes: 1024 * 1024, mediaBytes: 10 * 1024 * 1024, pathChars: 512, queryKeys: 16 };

// packages/plugin-sdk/src/schema.ts
var isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var isSchema = (v) => isObject(v);
function typeOk(type, v) {
  switch (type) {
    case "object":
      return isObject(v);
    case "array":
      return Array.isArray(v);
    case "string":
      return typeof v === "string";
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "integer":
      return typeof v === "number" && Number.isInteger(v);
    case "boolean":
      return typeof v === "boolean";
    case "null":
      return v === null;
    default:
      return true;
  }
}
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
function checkInput(schema, value, at = "input") {
  const type = schema.type;
  if (typeof type === "string" && !typeOk(type, value)) return `${at}: not ${type === "integer" ? "an integer" : `a${/^[aeiou]/.test(type) ? "n" : ""} ${type}`}`;
  if (Array.isArray(type) && !type.some((t) => typeof t !== "string" || typeOk(t, value))) return `${at}: not one of ${type.join(", ")}`;
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => canonical(e) === canonical(value))) return `${at}: not one of the allowed values`;
  if ("const" in schema && canonical(schema.const) !== canonical(value)) return `${at}: not the allowed value`;
  if (typeof value === "string") {
    const chars = [...value].length;
    if (typeof schema.minLength === "number" && chars < schema.minLength) return `${at}: shorter than ${schema.minLength}`;
    if (typeof schema.maxLength === "number" && chars > schema.maxLength) return `${at}: longer than ${schema.maxLength}`;
    if (typeof schema.pattern === "string") {
      let re;
      try {
        re = new RegExp(schema.pattern, "u");
      } catch {
        re = void 0;
      }
      if (re !== void 0 && !re.test(value)) return `${at}: doesn't match the pattern`;
    }
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return `${at}: less than ${schema.minimum}`;
    if (typeof schema.maximum === "number" && value > schema.maximum) return `${at}: more than ${schema.maximum}`;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) return `${at}: not more than ${schema.exclusiveMinimum}`;
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) return `${at}: not less than ${schema.exclusiveMaximum}`;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return `${at}: fewer than ${schema.minItems} items`;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) return `${at}: more than ${schema.maxItems} items`;
    if (isSchema(schema.items)) {
      for (let i = 0; i < value.length; i++) {
        const p = checkInput(schema.items, value[i], `${at}[${i}]`);
        if (p !== void 0) return p;
      }
    }
  }
  if (isObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const k of schema.required) if (typeof k === "string" && !Object.hasOwn(value, k)) return `${at}.${k}: required`;
    }
    const props = isSchema(schema.properties) ? schema.properties : {};
    for (const [k, v] of Object.entries(value)) {
      const sub = Object.hasOwn(props, k) ? props[k] : schema.additionalProperties;
      if (sub === false) return `${at}.${k}: not allowed`;
      if (isSchema(sub)) {
        const p = checkInput(sub, v, `${at}.${k}`);
        if (p !== void 0) return p;
      }
    }
  }
  return void 0;
}

// packages/plugin-sdk/src/runtime.ts
function deliverShapeError(text, files) {
  if (typeof text !== "string") return "too_long";
  if (files !== void 0 && !Array.isArray(files)) return "bad_file";
  const fs = files ?? [];
  if (fs.length > PLUGIN_CHANNEL_FILE_LIMITS.filesPerMessage) return "too_many_files";
  if (!fs.every(isDeliverFileShape)) return "bad_file";
  if (text.trim() === "" && fs.length === 0) return "empty";
  if ([...text].length > PLUGIN_CHAT_CHANNEL_LIMITS.deliverTextChars) return "too_long";
  return void 0;
}
var isDeliverFileShape = (f) => {
  if (typeof f !== "object" || f === null || Array.isArray(f)) return false;
  const o = f;
  return typeof o.key === "string" && o.key.length >= 1 && o.key.length <= PLUGIN_CHANNEL_FILE_LIMITS.keyChars && typeof o.name === "string" && (o.size === void 0 || Number.isSafeInteger(o.size) && o.size >= 0) && (o.contentType === void 0 || typeof o.contentType === "string");
};
var PluginError = class extends Error {
  code;
  /** The JSON-RPC error's `data`: `{code}` plus anything the refusal carries, such as `rate_limited`'s `retryAfterMs`. */
  data;
  constructor(code, extra) {
    super(code);
    this.name = "PluginError";
    this.code = code;
    this.data = { ...extra, code };
  }
};
var originKey = (thread) => `orcie-sdk:origin:${thread}`;
var bindingKey = (bindingRef) => `orcie-sdk:binding:${bindingRef}`;
var PAIR_CODE_IN_TEXT = new RegExp(`(?<![A-Za-z0-9-])${PLUGIN_CHANNEL_PAIR_CODE.source.replace(/^\^|\$$/g, "")}(?![A-Za-z0-9])`);
function findPairingCode(text) {
  return PAIR_CODE_IN_TEXT.exec(text)?.[0];
}
function refuse(what) {
  throw new Error(`definePlugin: ${what}`);
}
function checkDefinition(def) {
  const tools = Object.entries(def.tools ?? {});
  if (tools.length > PLUGIN_AGENT_LIMITS.tools) refuse(`tools: at most ${PLUGIN_AGENT_LIMITS.tools}`);
  for (const [name, t] of tools) {
    if (!PLUGIN_TOOL_NAME.test(name)) refuse(`tool name ${JSON.stringify(name)} must match ${PLUGIN_TOOL_NAME}`);
    if (!PLUGIN_TOOL_LABELS.includes(t.label)) refuse(`tool ${name}: label must be one of ${PLUGIN_TOOL_LABELS.join(", ")}`);
    if (typeof t.description !== "string" || t.description.trim() === "" || t.description.length > PLUGIN_AGENT_LIMITS.toolDescriptionChars) {
      refuse(`tool ${name}: description must be 1 to ${PLUGIN_AGENT_LIMITS.toolDescriptionChars} characters`);
    }
    if (typeof t.inputSchema !== "object" || t.inputSchema === null || t.inputSchema.type !== "object") refuse(`tool ${name}: inputSchema must be {"type": "object", ...}`);
    if (typeof t.run !== "function") refuse(`tool ${name}: run must be a function`);
  }
  const messages = def.messages ?? [];
  if (messages.length > PLUGIN_AGENT_LIMITS.messagesEntries) refuse(`messages: at most ${PLUGIN_AGENT_LIMITS.messagesEntries} entries`);
  for (const id of messages) if (!PLUGIN_PORT_ID.test(id) || id.length > 32) refuse(`messages entry ${JSON.stringify(id)} must match ${PLUGIN_PORT_ID}`);
  if (new Set(messages).size !== messages.length) refuse("messages: an entry is named twice");
  for (const path of Object.keys(def.hooks ?? {})) if (!PLUGIN_HOOK_PATH.test(path)) refuse(`hook path ${JSON.stringify(path)} must match ${PLUGIN_HOOK_PATH}`);
  for (const id of Object.keys(def.notify ?? {})) if (!PLUGIN_PORT_ID.test(id) || id.length > 32) refuse(`notify entry ${JSON.stringify(id)} must match ${PLUGIN_PORT_ID}`);
  const channels = Object.entries(def.channels ?? {});
  if (channels.length > PLUGIN_CHAT_CHANNEL_LIMITS.channelsEntries) refuse(`channels: at most ${PLUGIN_CHAT_CHANNEL_LIMITS.channelsEntries} entries`);
  for (const [id, c] of channels) {
    if (!PLUGIN_PORT_ID.test(id) || id.length > 32) refuse(`channels entry ${JSON.stringify(id)} must match ${PLUGIN_PORT_ID}`);
    if (typeof c?.onReply !== "function") refuse(`channel ${id}: onReply must be a function`);
    if (c.onPair !== void 0 && typeof c.onPair !== "function") refuse(`channel ${id}: onPair must be a function`);
    if (c.onUnbound !== void 0 && typeof c.onUnbound !== "function") refuse(`channel ${id}: onUnbound must be a function`);
    if (c.onReplyFile !== void 0 && typeof c.onReplyFile !== "function") refuse(`channel ${id}: onReplyFile must be a function`);
    if (c.onFileGet !== void 0 && typeof c.onFileGet !== "function") refuse(`channel ${id}: onFileGet must be a function`);
  }
}
var isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var fileResult = (r) => isRecord(r) && r.ok === true ? { ok: true } : isRecord(r) && typeof r.error === "string" && PLUGIN_TOOL_ERROR_CODE.test(r.error) ? { error: r.error } : { error: "upload_failed" };
var asText = (r) => typeof r === "string" ? r : isRecord(r) && typeof r.text === "string" ? r.text : void 0;
function definePlugin(def) {
  checkDefinition(def);
  function connect(link) {
    let nextId = 1;
    const waiting = /* @__PURE__ */ new Map();
    let session;
    const send = (msg) => link.send({ jsonrpc: "2.0", ...msg });
    function call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        send({ id, method, params });
      });
    }
    const orcie = {
      get pluginId() {
        return session?.pluginId ?? "";
      },
      get grants() {
        return session?.grants ?? { ports: {}, net: [], secrets: [], people: [] };
      },
      fetch: ((req) => call("fetch", req)),
      kv: {
        get: async (key) => (await call("kv.get", { key })).value,
        put: async (key, value) => {
          await call("kv.put", { key, value });
        },
        delete: async (key) => {
          await call("kv.delete", { key });
        }
      },
      log: async (level, text) => {
        await call("log", { level, text });
      },
      messages: {
        async post({ origin, ...msg }) {
          if (typeof msg.text !== "string" || msg.text.length > PLUGIN_AGENT_LIMITS.postTextChars) throw new PluginError("too_long");
          const res = await call("messages.post", msg);
          if (origin !== void 0 && msg.thread === void 0) await orcie.kv.put(originKey(res.thread), origin);
          return res;
        }
      },
      channel: {
        async pair(p) {
          const res = await call("channel.pair", p);
          const place = { channel: p.channel, tenant: p.tenant, group: p.group, ...p.groupLabel !== void 0 ? { groupLabel: p.groupLabel } : {} };
          await orcie.kv.put(bindingKey(res.bindingRef), JSON.stringify(place));
          const entry = channelDef(p.channel);
          await entry?.onPair?.({ bindingRef: res.bindingRef, ...place }, orcie);
          return res;
        },
        async deliver(p) {
          const bad = deliverShapeError(p.text, p.files);
          if (bad !== void 0) throw new PluginError(bad);
          return call("channel.deliver", p);
        },
        async saveFile(saveRef, { url, method = "GET", headers }) {
          const r = await call("fetch", { url, method, ...headers !== void 0 ? { headers } : {}, saveTo: saveRef });
          if (r.status < 200 || r.status > 299) throw new PluginError("fetch_failed", { status: r.status });
          return r;
        },
        async uploadFile(fileRef, { url, method = "PUT", headers }) {
          const r = await call("fetch", { url, method, ...headers !== void 0 ? { headers } : {}, bodyFile: fileRef });
          if (r.status < 200 || r.status > 299) throw new PluginError("fetch_failed", { status: r.status });
          return r;
        },
        filePart: (name, file) => ({ name, fileRef: file.fileRef, filename: file.name })
      },
      hook: {
        verify: (p) => call("hook.verify", p),
        verifyJwt: (p) => call("hook.verify", { requestId: p.requestId, slot: p.slot, scheme: { type: "jwt-rs256", header: p.header, ...p.prefix !== void 0 ? { prefix: p.prefix } : {} } })
      },
      oauth: {
        token: (p) => call("oauth.token", p),
        async bearer(p) {
          const r = await call("oauth.token", p);
          if ("error" in r) throw new PluginError(r.error.code);
          return `Bearer ${r.accessToken}`;
        }
      },
      cloud: { call: (p) => call("cloud.call", p) }
    };
    function channelDef(id) {
      return id !== void 0 && def.channels !== void 0 && Object.hasOwn(def.channels, id) ? def.channels[id] : void 0;
    }
    async function bindingOf(bindingRef) {
      let kept = {};
      const raw = await orcie.kv.get(bindingKey(bindingRef));
      if (raw !== null) {
        try {
          const v = JSON.parse(raw);
          if (isRecord(v)) kept = v;
        } catch {
        }
      }
      const only = Object.keys(def.channels ?? {});
      const channel = typeof kept.channel === "string" ? kept.channel : only.length === 1 ? only[0] : void 0;
      return {
        ...channel !== void 0 ? { channel } : {},
        ...typeof kept.tenant === "string" ? { tenant: kept.tenant } : {},
        ...typeof kept.groupLabel === "string" ? { groupLabel: kept.groupLabel } : {}
      };
    }
    async function channelReply(p) {
      const b = await bindingOf(p.bindingRef);
      const entry = channelDef(b.channel);
      if (entry === void 0 || b.channel === void 0) return { error: { code: "unknown_binding" } };
      const msg = {
        bindingRef: p.bindingRef,
        channel: b.channel,
        ...b.tenant !== void 0 ? { tenant: b.tenant } : {},
        group: p.group,
        ...b.groupLabel !== void 0 ? { groupLabel: b.groupLabel } : {},
        replyTo: p.replyTo,
        threadRef: p.threadRef,
        text: String(p.text).slice(0, PLUGIN_CHAT_CHANNEL_LIMITS.replyTextChars),
        key: p.key,
        files: Array.isArray(p.files) ? p.files : [],
        mode: p.mode === "cloud" ? "cloud" : "own"
      };
      let given;
      try {
        given = await entry.onReply(msg, orcie);
      } catch (e) {
        return { error: { code: await codeOf(e, `channel ${b.channel} reply failed`, "error") } };
      }
      if (msg.files.length === 0) return { ok: true };
      const own = isRecord(given) && Array.isArray(given.files) ? given.files : void 0;
      const files = [];
      for (const [i, f] of msg.files.entries()) {
        if (own !== void 0) {
          files.push(fileResult(own[i]));
          continue;
        }
        if (entry.onReplyFile === void 0) {
          files.push({ error: "files_off" });
          continue;
        }
        try {
          await entry.onReplyFile(f, msg, orcie);
          files.push({ ok: true });
        } catch (e) {
          files.push({ error: await codeOf(e, `channel ${b.channel} reply file failed`, "upload_failed") });
        }
      }
      return { ok: true, files };
    }
    async function codeOf(e, what, fallback) {
      if (e instanceof PluginError && PLUGIN_TOOL_ERROR_CODE.test(e.code)) return e.code;
      await orcie.log("error", `${what}: ${e instanceof Error ? e.message : String(e)}`).catch(() => {
      });
      return fallback;
    }
    async function fileGet(p) {
      const b = await bindingOf(p.bindingRef);
      const entry = channelDef(b.channel);
      if (entry === void 0 || b.channel === void 0) return { error: { code: "unknown_binding" } };
      if (entry.onFileGet === void 0) return { error: { code: "files_off" } };
      const req = {
        bindingRef: p.bindingRef,
        channel: b.channel,
        ...b.tenant !== void 0 ? { tenant: b.tenant } : {},
        ...b.groupLabel !== void 0 ? { groupLabel: b.groupLabel } : {},
        key: String(p.key),
        saveRef: String(p.saveRef),
        mode: p.mode === "cloud" ? "cloud" : "own"
      };
      try {
        await entry.onFileGet(req, orcie);
        return { ok: true };
      } catch (e) {
        return { error: { code: await codeOf(e, `channel ${b.channel} file_get failed`, "fetch_failed") } };
      }
    }
    async function reply(thread, text) {
      if (def.reply === void 0 || thread === void 0) throw new PluginError("not_origin");
      const origin = await orcie.kv.get(originKey(thread));
      if (origin === null) throw new PluginError("not_origin");
      await def.reply({ origin, text, thread }, orcie);
    }
    async function toolCall({ name, input, call: c }) {
      const tool = def.tools !== void 0 && Object.hasOwn(def.tools, name) ? def.tools[name] : void 0;
      if (tool === void 0) return { error: { code: "unknown_tool" } };
      const problem = checkInput(tool.inputSchema, input);
      if (problem !== void 0) return { error: { code: "bad_input", message: problem } };
      const ctx = {
        agent: c.agent,
        ...c.person !== void 0 ? { person: c.person } : {},
        ...c.thread !== void 0 ? { thread: c.thread } : {},
        orcie,
        reply: (text) => reply(c.thread, text)
      };
      try {
        const text = asText(await tool.run(input, ctx));
        if (text === void 0) return { error: { code: "error" } };
        if (Buffer.byteLength(text, "utf8") > PLUGIN_AGENT_LIMITS.toolOutputBytes) return { error: { code: "output_too_large" } };
        return { text };
      } catch (e) {
        if (e instanceof PluginError && PLUGIN_TOOL_ERROR_CODE.test(e.code)) {
          const message = e.data.message;
          return { error: { code: e.code, ...typeof message === "string" ? { message: message.slice(0, 500) } : {} } };
        }
        void orcie.log("error", `tool ${name} failed: ${e instanceof Error ? e.message : String(e)}`).catch(() => {
        });
        return { error: { code: "error" } };
      }
    }
    async function register() {
      const ports = session?.grants.ports ?? {};
      const regs = [];
      for (const id of Object.keys(def.notify ?? {})) {
        const g = ports.notify?.find((e) => e.id === id);
        if (g !== void 0) regs.push({ port: "notify", id, label: g.label });
      }
      for (const path of Object.keys(def.hooks ?? {})) if (ports.hooks?.some((e) => e.path === path)) regs.push({ port: "hooks", path });
      for (const id of def.messages ?? []) if (ports.messages?.some((e) => e.id === id)) regs.push({ port: "messages", id });
      for (const name of Object.keys(def.tools ?? {})) regs.push({ port: "tools", name });
      for (const id of Object.keys(def.channels ?? {})) if (ports.channels?.some((e) => e.id === id)) regs.push({ port: "channels", id });
      for (const r of regs) {
        try {
          await call("register", r);
        } catch (e) {
          await orcie.log("warn", `register ${JSON.stringify(r)} refused: ${e instanceof PluginError ? e.code : String(e)}`).catch(() => {
          });
        }
      }
      await call("ready", {});
    }
    const methods = {
      async initialize(p) {
        session = { pluginId: p.pluginId, grants: p.grants };
        return { api: PLUGIN_API_VERSION };
      },
      async "signin.check"(req) {
        if (def.signinCheck === void 0) return { valid: true };
        const r = await def.signinCheck({ id: req.id, personRef: req.personRef, sub: req.sub }, orcie);
        if (r.valid === true) return { valid: true };
        const reason = PLUGIN_SIGNIN_CHECK_REASONS.includes(r.reason) ? r.reason : void 0;
        return reason === void 0 ? { valid: false } : { valid: false, reason };
      },
      async "notify.send"({ id, personRef, notice }) {
        const port = def.notify !== void 0 && Object.hasOwn(def.notify, id) ? def.notify[id] : void 0;
        if (port === void 0) throw new PluginError("unknown_port");
        await port.send({ personRef, notice }, orcie);
        return { ok: true };
      },
      async "hook.request"(req) {
        const hook = def.hooks !== void 0 && Object.hasOwn(def.hooks, req.path) ? def.hooks[req.path] : void 0;
        if (hook === void 0) return { status: 404 };
        return await hook(req, orcie) ?? { status: 204 };
      },
      async "person.forget"({ personRef }) {
        await def.personForget?.(personRef, orcie);
        return { ok: true };
      },
      "tool.call": toolCall,
      "channel.reply": channelReply,
      "channel.file_get": fileGet,
      async "channel.unbound"({ bindingRef }) {
        const b = await bindingOf(bindingRef);
        await channelDef(b.channel)?.onUnbound?.({ bindingRef, ...b.channel !== void 0 ? { channel: b.channel } : {} }, orcie);
        await orcie.kv.delete(bindingKey(bindingRef));
        return { ok: true };
      }
    };
    async function dispatch(msg) {
      const id = msg.id;
      const method = String(msg.method);
      try {
        const fn = Object.hasOwn(methods, method) ? methods[method] : void 0;
        if (fn === void 0) throw new PluginError("unknown_method");
        const result = await fn(isRecord(msg.params) ? msg.params : {});
        if (id !== void 0) send({ id, result });
        if (method === "initialize") {
          register().catch((e) => {
            void orcie.log("error", `start failed: ${e instanceof PluginError ? e.code : String(e)}`).catch(() => {
            });
          });
        }
      } catch (e) {
        const data = e instanceof PluginError && PLUGIN_TOOL_ERROR_CODE.test(e.code) ? e.data : { code: "error" };
        if (!(e instanceof PluginError)) void orcie.log("error", `${method} failed: ${e instanceof Error ? e.message : String(e)}`).catch(() => {
        });
        if (id !== void 0) send({ id, error: { code: -32e3, message: data.code, data } });
      }
    }
    return {
      receive(msg) {
        if (!isRecord(msg)) return;
        if (msg.method === void 0) {
          const w = typeof msg.id === "number" ? waiting.get(msg.id) : void 0;
          if (w === void 0) return;
          waiting.delete(msg.id);
          if (isRecord(msg.error)) {
            const data = isRecord(msg.error.data) ? msg.error.data : {};
            const code = typeof data.code === "string" ? data.code : typeof msg.error.message === "string" ? msg.error.message : "error";
            w.reject(new PluginError(code, data));
          } else {
            w.resolve(msg.result);
          }
          return;
        }
        void dispatch(msg);
      }
    };
  }
  return {
    definition: def,
    connect,
    serve({ input = process.stdin, output = process.stdout } = {}) {
      const end = connect({ send: (msg) => {
        output.write(`${JSON.stringify(msg)}
`);
      } });
      (0, import_node_readline.createInterface)({ input }).on("line", (line) => {
        if (line.trim() === "") return;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        end.receive(msg);
      });
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PluginError,
  bindingKey,
  definePlugin,
  deliverShapeError,
  findPairingCode,
  originKey
});
