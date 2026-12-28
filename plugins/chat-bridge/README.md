# chat-bridge

An example agent plugin. It brings an outside chat into an Orcie room and lets an agent answer it. [简体中文](README.zh-CN.md)

The chat service is made up: `api.chat.example` stands for your vendor. Copy this folder and change the API calls in `main.js`. The design is `docs/design/plugin-agent-ports.md` in automapal/orcie. The loop below is its §0.

## The loop

1. The vendor calls the `events` hook with `{"type": "message", "message_id": "..."}`.
2. The plugin reads that message back from the vendor's API with its token. It posts the message into the `inbox` entry as `Ana: text`. Each outside chat gets its own thread.
3. An agent in that room calls `send_reply`. The SDK's `call.reply()` sends the text to the chat the thread came from, and only there.
4. `find_chat` is a read tool: it looks chats up by name.

## Why it reads the message back

Orcie can't check the hook's signature for the plugin, so anyone who knows the hook URL can call it. The plugin takes only the message id from the hook. The text, the chat and the sender come from the vendor's API, under the token. A forged id that the vendor doesn't know gets a 400 and nothing is posted.

The id is also the post's `key`, so when the vendor sends the same event again, it is posted only once.

## Setting it up

- **Secret:** `CHAT_TOKEN`, sent only to `api.chat.example`. The plugin never sees it: Orcie fills in `{{secret:CHAT_TOKEN}}` in the request.
- **Entry:** the owner picks the room for `inbox`. Messages post as the plugin itself (`as: ["self"]`).
- **Tools:** the owner turns `send_reply` and `find_chat` on for each agent.

Posting as the matching member (`as: "member"`) needs the `people: ["link"]` grant and account linking. The SDK doesn't cover that yet.

If the owner moves `inbox` to another room, Orcie forgets the old threads. The next message from a chat then starts a new thread.

## sdk.js

`sdk.js` is a copy of the Orcie plugin SDK's runtime (`definePlugin`, `PluginError`, `originKey`), bundled so the package runs with nothing installed. Don't edit it by hand. To rebuild it from an Orcie checkout:

```sh
esbuild packages/plugin-sdk/src/runtime.ts --bundle --platform=node --target=node20 --format=cjs --outfile=sdk.js
```

Then put back the comment at the top of the file.

## Try it

- `node try.mjs` plays Orcie's side. It sends one event, answers the fetches, and calls `send_reply` in the new thread.
- `npm test` runs the loop against a fake vendor. It needs an Orcie checkout (`ORCIE_DIR`, see `tools/check-all.mjs`).

[automapal-orcie-be-3]
