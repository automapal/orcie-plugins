# webhook-notify

A notification channel (`webhook`, channel "Webhook") that POSTs each notice as JSON to a URL the workspace owner sets. [简体中文](README.zh-CN.md)

Use it to send Orcie's notices to your own service, a chat tool's incoming webhook, or an automation tool.

## What the receiver gets

```http
POST <your URL>
content-type: application/json

{"title":"Ana needs your answer","text":"Request #7 is waiting in Needs you."}
```

- `title` is one line, at most 500 characters. `text` keeps its line breaks, at most 20,000 characters. Longer values are cut and end with `…`. Either can be empty, but not both.
- Any 2xx answer counts as delivered. The response body is ignored.
- Nothing identifies the person the notice is for: every notice goes to the one URL.

## Setting it up

The plugin asks for one owner-set URL slot, `WEBHOOK_URL`, and no other hosts. When you approve it, you type the URL. Orcie accepts only `https://` on port 443, with a DNS name (no IP address, no private name) and no `user:password@` or `#fragment`. Orcie then allows that host, and only that host. Setting a URL on a different host later needs your approval again.

The plugin never sees the URL: it asks Orcie to fetch `{{secret:WEBHOOK_URL}}`, and Orcie fills it in and checks it (see `docs/design/plugin-host.md` §2, §5 and §6 in automapal/orcie).

## When a notice isn't delivered

Orcie shows a short code, never the receiver's response:

| Code | Meaning |
|---|---|
| `secret_unset` | No URL is set yet. |
| `webhook_redirected` | The URL answered with a redirect. Redirects aren't followed: set the final URL. |
| `webhook_unauthorized` | 401 or 403. |
| `webhook_gone` | 404 or 410: the URL was removed. |
| `webhook_too_large` | 413. |
| `webhook_rate_limited` | 429. Orcie also limits each plugin to 60 requests a minute (`rate_limited`). |
| `webhook_rejected` | Another 4xx. |
| `webhook_unavailable` | 5xx. |
| `empty_notice` | The notice had neither a title nor text. |

Other codes, such as `timeout` or `host_not_granted`, come from Orcie itself.

## Files

- `orcie-plugin.json` and `main.js` are the package: plain Node 20, no dependencies.
- `npm test` runs the tests against a stand-in for Orcie.
- `node try.mjs` sends one notice to a stand-in for Orcie and prints the fetch. Nothing leaves your machine.

[automapal-orcie-be]
