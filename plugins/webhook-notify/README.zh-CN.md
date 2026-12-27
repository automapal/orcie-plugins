# webhook-notify

一个通知渠道（`webhook`，渠道名“Webhook”）：把每条通知以 JSON 形式 POST 到工作区所有者设置的 URL。可用于把 Orcie 的通知发到你自己的服务、聊天工具的 incoming webhook 或自动化工具。[English](README.md)

## 接收方收到什么

```http
POST <你的 URL>
content-type: application/json

{"title":"Ana needs your answer","text":"Request #7 is waiting in Needs you."}
```

- `title` 为单行，最多 500 个字符；`text` 保留换行，最多 20,000 个字符。超出部分会被截断，并以 `…` 结尾。两者可以有一个为空，但不能都为空。
- 任何 2xx 回应都算送达，回应正文会被忽略。
- 请求中没有任何内容能识别通知的收件人：所有通知都发到同一个 URL。

## 设置

插件只申请一个由所有者设置的 URL 槽 `WEBHOOK_URL`，不申请其他主机。批准时由你填写 URL。Orcie 只接受 443 端口上的 `https://`，主机必须是 DNS 名称（不能是 IP 地址或内网名称），且不能带 `user:password@` 或 `#片段`。之后 Orcie 只允许访问这个主机。以后若改成另一个主机上的 URL，需要你再次批准。

插件从不看到这个 URL：它请 Orcie 获取 `{{secret:WEBHOOK_URL}}`，由 Orcie 填入并检查（见 automapal/orcie 中 `docs/design/plugin-host.md` 的 §2、§5 和 §6）。

## 通知没有送达时

Orcie 只显示一个简短的代码，从不显示接收方的回应：

| 代码 | 含义 |
|---|---|
| `secret_unset` | 还没有设置 URL。 |
| `webhook_redirected` | URL 返回了重定向。重定向不会被跟随：请设置最终的 URL。 |
| `webhook_unauthorized` | 401 或 403。 |
| `webhook_gone` | 404 或 410：该 URL 已被删除。 |
| `webhook_too_large` | 413。 |
| `webhook_rate_limited` | 429。Orcie 也限制每个插件每分钟最多 60 个请求（`rate_limited`）。 |
| `webhook_rejected` | 其他 4xx。 |
| `webhook_unavailable` | 5xx。 |
| `empty_notice` | 通知既没有标题也没有正文。 |

其他代码，例如 `timeout` 或 `host_not_granted`，来自 Orcie 本身。

## 文件

- `orcie-plugin.json` 和 `main.js` 就是插件包：纯 Node 20，没有依赖。
- `npm test` 针对一个模拟的 Orcie 运行测试。
- `node try.mjs` 向模拟的 Orcie 发送一条通知并打印 fetch 请求，不会有任何数据离开你的电脑。

[automapal-orcie-be]
