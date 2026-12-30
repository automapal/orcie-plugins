# google-chat

A Google Chat channel for Orcie. The owner binds a Chat space to an agent: people in the space talk to the agent, and its answers go back into the same thread. [简体中文](README.zh-CN.md)

Spaces and text only. Direct messages, cards, slash commands, attachments and edits are left out. The design is `docs/design/d1662-chat-channels.md` in automapal/orcie: §3 for the loop, §14 for the JWT check and the token.

> **Needs orcie#1795.** This plugin uses two host calls that core doesn't have yet: `hook.verify` with scheme `jwt-rs256`, and `oauth.token`. Until #1795 lands, Orcie refuses the manifest at install, and `sdk.js` carries a one-line shim for `oauth.token` (marked `PRE-1795`).

## The loop

1. **Pairing.** The owner starts a binding in Orcie and gets a pairing code (`orcie-XXXXXXXX`) and the binding's hook URL. In the Chat app's settings they set that URL as the HTTP endpoint, then add the app to a space and send `@App orcie-XXXXXXXX` there. Google calls the hook, and the plugin calls `channel.pair` with the code and the space.
2. **Messages.** Every later message Google sends the app from that space comes through the same hook. The plugin sends it to Orcie with `channel.deliver`: the text without the mention (`argumentText`), the sender, and the Google thread it belongs to. A reply inside a Google thread joins that thread's Orcie thread; a new top-level message starts a new one.
3. **Replies.** The agent's answer arrives as `channel.reply`. The plugin asks Orcie for a Chat API token (`oauth.token`) and posts the text into the same Google thread. It sends a `messageId` made from the binding, the thread and Orcie's `key`, so a retried reply is posted once (Google answers 409 for an id it has).
4. **Revoking.** When the owner revokes the binding, `channel.unbound` arrives and the plugin forgets the space. The binding's hook URL stops answering.

## Why Orcie checks the token

Google signs each call with a JWT in `Authorization: Bearer ...`. The plugin doesn't check it: it asks Orcie (`hook.verify`, scheme `jwt-rs256`, slot `CHAT_AUD`). Orcie fetches Google's keys from the manifest's `jwksUrl` and checks the RS256 signature, the expiry, the issuer `chat@system.gserviceaccount.com`, and that `aud` is this binding's project number. A call that fails any check gets a 401.

`channel.deliver` carries the hook call's `requestId`, so Orcie takes the message only when the token on that same call checked out. Orcie also drops an event it already has, so when Google sends a message again it is delivered once.

The tenant is the token's `aud`, the Cloud project number. Two Chat apps in one space are two bindings, and one app's token is refused on the other's URL.

When Orcie refuses a message (a blocked sender, a revoked binding, a wrong code), the plugin logs the code and answers Google 200. The same event would be refused again, so there's no point in a retry.

## Setting it up

1. In Google Cloud, make a project, turn on the Google Chat API, and make a service account with a JSON key.
2. In the Chat API's configuration, set the app's name, choose **HTTP endpoint URL**, and set **Authentication audience** to **Project number**.
3. In Orcie, start a binding on the `spaces` channel. Enter the project number as `CHAT_AUD`, and the service account key as `CHAT_KEY`. Put the binding's hook URL in the app's settings.
4. Add the app to a space and send `@App <pairing code>`.

- **Secrets:** `CHAT_AUD` is the project number Orcie checks `aud` against. `CHAT_KEY` is the service account key: Orcie signs in to Google with it (§14.3) and caches the token while more than a minute is left. The plugin never sees the key, only the token.
- **Network:** the plugin talks only to `chat.googleapis.com`. Orcie itself fetches Google's keys and the token, so those hosts aren't in `net`.
- **Hook:** `events` is the channel's hook. It answers only through a binding's own URL, and a direct call is a 404.

## Limits

- Spaces and group chats only. Direct messages with the app are acknowledged and dropped.
- Text only. Cards, attachments, slash commands, and edited or deleted messages aren't handled.
- To find a Google thread again, the plugin keeps a few kv keys per thread (`root:` and `gthread:`, Google ids only, nothing secret). kv can't list keys, so they stay after the binding is revoked.

## sdk.js

`sdk.js` is a copy of the Orcie plugin SDK's runtime (`definePlugin`, `PluginError`, `findPairingCode`), bundled so the package runs with nothing installed. Don't edit it by hand, apart from the `PRE-1795` line, which goes when the SDK has `oauth.token`. To rebuild it from an Orcie checkout:

```sh
esbuild packages/plugin-sdk/src/runtime.ts --bundle --platform=node --target=node20 --format=cjs --outfile=sdk.js
```

Then put back the comment at the top of the file.

## Try it

- `node try.mjs` plays Orcie's side. It sends the pairing message and one message, answers the calls, then sends a reply and revokes the binding.
- `npm test` runs the loop against a fake Google that signs its calls and hands out tokens. It needs an Orcie checkout (`ORCIE_DIR`, see `tools/check-all.mjs`). Until #1795 lands, the test file plays the two new host calls itself; the install check is marked todo.

[automapal-orcie-frontend]
