# slack-notify

The official Slack plugin: a notification channel (`slack`, channel "Slack") that posts each notice to one Slack channel through a Slack incoming webhook.

- The owner pastes the webhook URL (`https://hooks.slack.com/services/...`) into the **Slack incoming webhook URL** slot when approving the plugin. It is an owner-set URL slot (`"url": true`, plugin-host.md §2): the plugin never sees the URL, it only writes `{{secret:SLACK_WEBHOOK_URL}}` as the whole fetch URL, and Orcie posts only to the https host the owner approved.
- The plugin asks for no other internet access (`"net": []`) and keeps nothing per person. Every notice goes to the webhook's channel, whoever it is for.
- A notice shows as a bold title over its text, and a `*` in the title shows as `∗` so it can't end the bold early. `&`, `<` and `>` are escaped, so a notice can't ping `@channel` or hide a link. Text past 3000 characters is cut.
- When Slack refuses, the plugin answers with a fixed code (`slack_webhook_gone`, `slack_rate_limited`, `slack_unavailable`, ...) and never Slack's own reply.

Files:

- `orcie-plugin.json` and `main.js` are the package.
- `node try.mjs` runs it on your computer against a stand-in for Orcie. Nothing is sent to Slack.
- `npm test` runs `test/`.

[automapal-orcie-be-4]
