# google-chat

Orcie 的 Google Chat 渠道。所有者把一个 Chat 聊天室绑定到智能体：聊天室里的人与智能体对话，智能体的回复发回同一个话题。[English](README.md)

仅支持聊天室和文本。不处理私信、卡片、斜杠命令、附件和编辑。设计文档是 automapal/orcie 中的 `docs/design/d1662-chat-channels.md`：流程见 §3，JWT 校验和令牌见 §14。

> **依赖 orcie#1795。** 本插件用到两个核心尚未提供的宿主调用：scheme 为 `jwt-rs256` 的 `hook.verify`，以及 `oauth.token`。在 #1795 合并之前，Orcie 安装时会拒绝此清单，`sdk.js` 里也有一行为 `oauth.token` 加的临时代码（标记为 `PRE-1795`）。

## 流程

1. **配对。** 所有者在 Orcie 中开始一个绑定，得到配对码（`orcie-XXXXXXXX`）和该绑定的钩子 URL。在 Chat 应用的设置里把这个 URL 设为 HTTP 端点，然后把应用加入聊天室，并在那里发送 `@应用 orcie-XXXXXXXX`。Google 调用钩子，插件带着配对码和聊天室调用 `channel.pair`。
2. **消息。** 此后 Google 从该聊天室发给应用的每条消息都经由同一个钩子到达。插件用 `channel.deliver` 把它交给 Orcie：去掉提及后的文本（`argumentText`）、发送者，以及它所属的 Google 话题。在 Google 话题里的回复会进入该话题对应的 Orcie 线程；新的顶层消息则开始新线程。
3. **回复。** 智能体的回答以 `channel.reply` 到达。插件向 Orcie 要一个 Chat API 令牌（`oauth.token`），把文本发到同一个 Google 话题里。它用绑定、线程和 Orcie 的 `key` 生成 `messageId` 一并发送，所以重试的回复只发一次（对已有的 id，Google 返回 409）。
4. **撤销。** 所有者撤销绑定时，会收到 `channel.unbound`，插件随即忘掉该聊天室。该绑定的钩子 URL 不再响应。

## 为什么由 Orcie 校验令牌

Google 在每次调用里用 `Authorization: Bearer ...` 中的 JWT 签名。插件自己不校验，而是交给 Orcie（`hook.verify`，scheme `jwt-rs256`，槽位 `CHAT_AUD`）。Orcie 从清单的 `jwksUrl` 获取 Google 的公钥，校验 RS256 签名、有效期、签发者 `chat@system.gserviceaccount.com`，以及 `aud` 是否为该绑定的项目编号。任何一项不通过的调用都返回 401。

`channel.deliver` 带有该次钩子调用的 `requestId`，所以只有同一次调用的令牌校验通过，Orcie 才会接收消息。Orcie 还会丢弃已经收到过的事件，所以 Google 重发同一条消息时只投递一次。

租户是令牌的 `aud`，即 Cloud 项目编号。同一聊天室里的两个 Chat 应用是两个绑定，一个应用的令牌在另一个的 URL 上会被拒绝。

当 Orcie 拒绝一条消息（被屏蔽的发送者、已撤销的绑定、错误的配对码）时，插件记录错误码并向 Google 返回 200。同一事件再发也会被拒绝，重试没有意义。

## 设置

1. 在 Google Cloud 中创建项目，启用 Google Chat API，并创建一个带 JSON 密钥的服务账号。
2. 在 Chat API 的配置页设置应用名称，选择 **HTTP 端点 URL**，并把 **身份验证受众** 设为 **项目编号**。
3. 在 Orcie 中在 `spaces` 渠道上开始一个绑定。把项目编号填为 `CHAT_AUD`，服务账号密钥填为 `CHAT_KEY`。把该绑定的钩子 URL 填到应用设置里。
4. 把应用加入一个聊天室，发送 `@应用 <配对码>`。

- **密钥：** `CHAT_AUD` 是 Orcie 用来比对 `aud` 的项目编号。`CHAT_KEY` 是服务账号密钥：Orcie 用它登录 Google（§14.3），并在剩余时间超过一分钟时缓存令牌。插件从不接触密钥，只拿到令牌。
- **网络：** 插件只访问 `chat.googleapis.com`。Google 的公钥和令牌由 Orcie 自己获取，所以这些主机不在 `net` 中。
- **钩子：** `events` 是该渠道的钩子。它只通过绑定自己的 URL 响应，直接调用返回 404。

## 限制

- 仅支持聊天室和群聊。与应用的私信会被确认后丢弃。
- 仅支持文本。不处理卡片、附件、斜杠命令，以及编辑或删除的消息。
- 为了找回 Google 话题，插件每个话题会保留几个 kv 键（`root:` 和 `gthread:`，只含 Google 的 id，不含任何密钥）。kv 无法列出键，所以撤销绑定后它们仍会保留。

## sdk.js

`sdk.js` 是 Orcie 插件 SDK 运行时（`definePlugin`、`PluginError`、`findPairingCode`）的副本，打包在一起，使插件无需安装任何东西即可运行。除 `PRE-1795` 那一行（SDK 提供 `oauth.token` 后删除）外，不要手动编辑。要从 Orcie 仓库重新构建：

```sh
esbuild packages/plugin-sdk/src/runtime.ts --bundle --platform=node --target=node20 --format=cjs --outfile=sdk.js
```

然后把文件顶部的注释放回去。

## 试一试

- `node try.mjs` 扮演 Orcie 一方。它发送配对消息和一条消息，应答各个调用，然后发送一条回复并撤销绑定。
- `npm test` 让整个流程对着一个会签名调用、会发放令牌的假 Google 运行。它需要一个 Orcie 仓库（`ORCIE_DIR`，见 `tools/check-all.mjs`）。在 #1795 合并之前，测试文件自己扮演这两个新的宿主调用；安装检查标记为 todo。

[automapal-orcie-frontend]
