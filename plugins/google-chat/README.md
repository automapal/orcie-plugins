# google-chat

A Google Chat channel for Orcie. The owner binds a Chat space to an agent: people in the space talk to the agent, and its answers go back into the same thread. [简体中文](README.zh-CN.md)

Spaces, text and files. Direct messages, cards, slash commands, Drive files and edits are left out. The design is `docs/design/d1662-chat-channels.md` in automapal/orcie: §3 for the loop, §14 for the JWT check and the token. Files follow `docs/design/d1794-channel-files.md` (§2-§6).

## The loop

1. **Pairing.** The owner starts a binding in Orcie and gets a pairing code (`orcie-XXXXXXXX`) and the binding's hook URL. In the Chat app's settings they set that URL as the HTTP endpoint, then add the app to a space and send `@App orcie-XXXXXXXX` there. Google calls the hook, and the plugin calls `channel.pair` with the code and the space.
2. **Messages.** Every later message Google sends the app from that space comes through the same hook. The plugin sends it to Orcie with `channel.deliver`: the text with only the app's own `@App` mention at the start taken off and the rest as typed (so `@App @Ann hi` arrives as `@Ann hi`, and Orcie picks who answers), the sender, and the Google thread it belongs to. A reply inside a Google thread joins that thread's Orcie thread; a new top-level message starts a new one.
3. **Replies.** The agent's answer arrives as `channel.reply`. The plugin asks Orcie for a Chat API token (`oauth.token`) and posts the text into the same Google thread. It sends a `messageId` made from the binding, the thread and Orcie's `key`, so a retried reply is posted once (Google answers 409 for an id it has).
4. **Files.** See [Files](#files) below.
5. **Revoking.** When the owner revokes the binding, `channel.unbound` arrives and the plugin forgets the space. The binding's hook URL stops answering.

## Why Orcie checks the token

Google signs each call with a JWT in `Authorization: Bearer ...`. The plugin doesn't check it: it asks Orcie (`hook.verify`, scheme `jwt-rs256`, slot `CHAT_AUD`). Orcie fetches Google's keys from the manifest's `jwksUrl` and checks the RS256 signature, the expiry, the issuer `chat@system.gserviceaccount.com`, and that `aud` is this binding's project number. A call that fails any check gets a 401.

`channel.deliver` carries the hook call's `requestId`, so Orcie takes the message only when the token on that same call checked out. Orcie also drops an event it already has, so when Google sends a message again it is delivered once.

The tenant is the token's `aud`, the Cloud project number. Two Chat apps in one space are two bindings, and one app's token is refused on the other's URL.

When Orcie refuses a message (a blocked sender, a revoked binding, a wrong code), the plugin logs the code and answers Google 200. The same event would be refused again, so there's no point in a retry.

## Files

- **In.** A file someone uploads with a message goes to Orcie as `files[]` on `channel.deliver`: its key is the attachment's name (`spaces/S/messages/M/attachments/A`), plus Google's file name and content type. Nothing is downloaded yet. When the agent opens the file, Orcie sends `channel.file_get`. The plugin calls `attachments.get` for the media resource name, then downloads the media (`/v1/media/...?alt=media`) with `orcie.channel.saveFile` (a `fetch` with `saveTo`), so the bytes go straight into Orcie's slot and never pass through the plugin. A key from another space is refused (`bad_key`) before Google is asked. A message with only files is delivered with empty text.
- **Out.** The agent's files arrive with `channel.reply` as Orcie `fileRef`s. Each is uploaded (`attachments.upload`, a multipart `fetch` that names the `fileRef`). Then one message goes into the thread with the text and every uploaded file. The reply's result has one entry per file, `{ok: true}` or `{error: code}`, so a file that failed doesn't hold back the rest. If no file went up and there's no text, nothing is posted.
- **Errors.** 404 is `not_found`, 429 is `rate_limited`, and any other answer is `vendor_error`. Orcie's own refusals (`too_large`, `save_used`, `revoked`) pass through as they are.
- **SDK.** `main.js` uses the bundled SDK's file helpers: `orcie.channel.deliver` with `files[]`, `onFileGet` with `orcie.channel.saveFile`, `orcie.channel.filePart` for the upload, and `onReply` returning one result per file.

Not yet checked against the real Google Chat API (the tests use a fake Google):

- whether `uploadType=multipart` takes Orcie's multipart body (form-data) or needs `multipart/related`;
- whether one message can carry more than one attachment;
- whether the app's own token (scope `chat.bot`) may upload, call `attachments.get` and download media;
- what happens to uploads left behind when `messages.create` fails (a retry uploads them again).

## Setting it up

1. In Google Cloud, make a project, turn on the Google Chat API, and make a service account with a JSON key.
2. In the Chat API's configuration, set the app's name, choose **HTTP endpoint URL**, and set **Authentication audience** to **Project number**.
3. In Orcie, start a binding on the `spaces` channel. Enter the project number as `CHAT_AUD`, and the service account key as `CHAT_KEY`. Put the binding's hook URL in the app's settings.
4. Add the app to a space and send `@App <pairing code>`.

- **Secrets:** `CHAT_AUD` is the project number Orcie checks `aud` against. `CHAT_KEY` is the service account key: Orcie signs in to Google with it (§14.3) and caches the token while more than a minute is left. The plugin never sees the key, only the token.
- **Network:** the plugin talks only to `chat.googleapis.com`. Orcie itself fetches Google's keys and the token, so those hosts aren't in `net`.
- **Hook:** `events` is the channel's hook. It answers only through a binding's own URL, and a direct call is a 404.
- **Install form (d2038 §6.2):** `mode` picks **Orcie app** (`cloud`, only when this Orcie is linked to the cloud) or **My own Chat app** (`own`). Own mode asks for the project number and the service account key once, as `BOT_KEY`. A binding with its own `CHAT_KEY` uses that key; one without it uses `BOT_KEY`.
- **Orcie app mode (not live yet):** the reply goes through `cloud.call` with the shared app, and the plugin holds no token. It needs core's `cloud.call` and the reply's `mode` from the SDK (Q162). Until then every reply takes the own-mode path. The agent's files go up through `cloud.call` with `upload.fileRef` (Q164, orcie#2087): core reads the file, so the plugin never holds its bytes; a file core or the cloud refuses is reported on its own (`too_large`, `revoked`, `rate_limited`, else `vendor_error`) and the text still goes. [automapal-orcie-be-4]

## Limits

- Spaces and group chats only. Direct messages with the app are acknowledged and dropped.
- Text and uploaded files. Cards, Drive files, slash commands, and edited or deleted messages aren't handled.
- Files: at most 10 per incoming message (more are left out), and up to 25 MB each (`maxBytes` in the manifest, Google Chat's limit). The owner turns each way on or off per binding.
- To find a Google thread again, the plugin keeps a few kv keys per thread (`root:` and `gthread:`, Google ids only, nothing secret). kv can't list keys, so they stay after the binding is revoked.

## sdk.js

`sdk.js` is a copy of the Orcie plugin SDK's runtime (`definePlugin`, `PluginError`, `findPairingCode`), bundled so the package runs with nothing installed. Don't edit it by hand. To rebuild it from an Orcie checkout:

```sh
esbuild packages/plugin-sdk/src/runtime.ts --bundle --platform=node --target=node20 --format=cjs --outfile=sdk.js
```

Then put back the comment at the top of the file.

## Try it

- `node try.mjs` plays Orcie's side. It sends the pairing message and one message, answers the calls, then sends a reply and revokes the binding.
- `npm test` runs the loop against a fake Google that signs its calls and hands out tokens (`test/main.test.mjs`), and the file parts against a fake Chat API with attachments, media and uploads (`test/files.test.mjs`). It needs an Orcie checkout (`ORCIE_DIR`, see `tools/check-all.mjs`). Orcie's side, including Google's key set and the token, comes from the SDK's harness.

[automapal-orcie-frontend]
