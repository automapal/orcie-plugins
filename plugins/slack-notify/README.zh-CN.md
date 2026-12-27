# slack-notify

官方 Slack 插件：一个通知渠道（`slack`，渠道名“Slack”），通过 Slack 传入 Webhook 把每条通知发到一个 Slack 频道。

- 所有者在批准插件时，把 Webhook 地址（`https://hooks.slack.com/services/...`）填入 **Slack incoming webhook URL** 槽位。这是一个由所有者设置的地址槽位（`"url": true`，见 plugin-host.md §2）：插件看不到这个地址，只把 `{{secret:SLACK_WEBHOOK_URL}}` 作为完整的请求地址，Orcie 只会向所有者批准的 https 主机发送。
- 插件不申请其他网络访问（`"net": []`），也不保存任何个人数据。不论通知发给谁，都发到 Webhook 对应的频道。
- 通知显示为加粗的标题加正文，标题里的 `*` 会显示为 `∗`，以免提前结束加粗。`&`、`<`、`>` 会被转义，所以通知无法 @频道，也无法隐藏链接。超过 3000 个字符的部分会被截断。
- Slack 拒绝时，插件只返回固定的代码（`slack_webhook_gone`、`slack_rate_limited`、`slack_unavailable` 等），不会转发 Slack 的原始回复。

文件：

- `orcie-plugin.json` 和 `main.js` 是插件包本身。
- `node try.mjs` 在你的电脑上用一个模拟的 Orcie 运行它，不会向 Slack 发送任何内容。
- `npm test` 运行 `test/` 中的测试。

[automapal-orcie-be-4]
