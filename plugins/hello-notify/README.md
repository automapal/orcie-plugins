# hello-notify

The example plugin from [Write your first plugin](https://github.com/automapal/orcie/blob/main/docs/guide/first-plugin.md): a notification channel (`hello`, channel "Hello notes") that writes each notice to the plugin's log. It needs no internet access and no secrets.

- `orcie-plugin.json` and `main.js` are the package.
- `node try.mjs` runs it on your computer against a stand-in for Orcie.

The guide's copy in automapal/orcie (`docs/guide/examples/hello-notify/`) is the source. Tests there fail if it drifts from the plugin host, so change it there first and copy it here.

[automapal-orcie-be]
