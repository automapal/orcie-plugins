# chat-bridge

一个智能体插件示例：把外部聊天带进 Orcie 房间，并让智能体回复。[English](README.md)

这个聊天服务是虚构的：`api.chat.example` 代表你的服务商。复制此文件夹，再改 `main.js` 中的 API 调用即可。设计文档是 automapal/orcie 中的 `docs/design/plugin-agent-ports.md`，下面的流程即其 §0。

## 流程

1. 服务商调用 `events` 钩子，传入 `{"type": "message", "message_id": "..."}`。
2. 插件用自己的令牌，从服务商的 API 读回这条消息，再以 `Ana: 文本` 的形式发到 `inbox` 入口。每个外部聊天有自己的线程。
3. 房间里的智能体调用 `send_reply`。SDK 的 `call.reply()` 把文本发回该线程来自的聊天，且只发到那里。
4. `find_chat` 是只读工具：按名称查找聊天。

## 为什么要读回消息

Orcie 无法替插件校验钩子的签名，所以知道钩子 URL 的人都能调用它。插件只从钩子取消息 id；文本、聊天和发送者都来自服务商的 API（凭令牌访问）。服务商不认识的伪造 id 会得到 400，且不会发出任何内容。

这个 id 同时是发帖的 `key`，所以服务商重发同一事件时，只会发一次。

## 设置

- **密钥：** `CHAT_TOKEN`，只发往 `api.chat.example`。插件看不到它：Orcie 在请求中填入 `{{secret:CHAT_TOKEN}}`。
- **入口：** 所有者为 `inbox` 选择房间。消息以插件自身身份发出（`as: ["self"]`）。
- **工具：** 所有者为每个智能体开启 `send_reply` 和 `find_chat`。

以对应成员身份发帖（`as: "member"`）需要 `people: ["link"]` 授权和账号关联，SDK 目前还不支持。

如果所有者把 `inbox` 移到另一个房间，Orcie 会忘掉旧线程，该聊天的下一条消息会开启新线程。

## sdk.js

`sdk.js` 是 Orcie 插件 SDK 运行时（`definePlugin`、`PluginError`、`originKey`）的副本，打包在一起，所以包无需安装任何依赖即可运行。请勿手动编辑。在 Orcie 检出目录中重新生成：

```sh
esbuild packages/plugin-sdk/src/runtime.ts --bundle --platform=node --target=node20 --format=cjs --outfile=sdk.js
```

然后把文件顶部的注释加回去。

## 试一试

- `node try.mjs` 扮演 Orcie：发送一个事件，回应各个 fetch，并在新线程中调用 `send_reply`。
- `npm test` 用虚构的服务商跑完整流程，需要一个 Orcie 检出目录（`ORCIE_DIR`，见 `tools/check-all.mjs`）。

[automapal-orcie-be-3]
