# orcie-plugins

Official plugins for [Orcie](https://github.com/automapal/orcie), maintained by the Orcie team. [简体中文](README.zh-CN.md)

Each plugin lives in its own folder under `plugins/` and declares what it provides and which permissions it needs in its manifest. Plugins are off by default. The workspace owner approves every permission at install, and a plugin can only reach the hosts its manifest lists.

There are two kinds of plugin (design: automapal/orcie#1440):

- **Workspace plugins** handle sign-in, notifications and webhooks for the whole workspace.
- **Agent tool packs** give MCP tools to one agent. An agent may ask for one, but it only takes effect once the owner approves it.

## Plugins

| Folder | What it does |
|---|---|
| [`plugins/hello-notify`](plugins/hello-notify) | The example from the guide: a notification channel that writes each notice to its log. |
| [`plugins/webhook-notify`](plugins/webhook-notify) | A notification channel that POSTs each notice as JSON to a URL the owner sets at approval. |
| [`plugins/slack-notify`](plugins/slack-notify) | The official Slack channel: posts each notice to a Slack incoming webhook the owner sets. |

## Add a plugin

1. Read [Write your first plugin](https://github.com/automapal/orcie/blob/main/docs/guide/first-plugin.md). It takes about 25 minutes and explains the manifest and the protocol.
2. Make a folder `plugins/<name>/` with `orcie-plugin.json` at its root and the entry file it names. The manifest `id` must be new to this repo and never change.

   Starting from a copy of `plugins/hello-notify`? Change these, or the copy fails the id check or registers a port its manifest doesn't list (the host refuses that):
   - `orcie-plugin.json`: `id`, `name`, `author`, and the `id` and `label` under `ports.notify`.
   - `main.js`: the `register` call's `id` and `label`, the `id !== "notes"` check in `notify.send`, the `hello:` log text, and the header comment.
   - `README.md`: rewrite it for your plugin.

   `try.mjs` needs no changes: it reads the plugin id and ports from `orcie-plugin.json`, and like the host it refuses a `register` for a port the manifest doesn't list.
3. Everything in the folder goes into the package except these, which stay in the repo: `README*.md`, `try.mjs`, `test/`, `package.json`, `package-lock.json`, `node_modules/`.
4. If the plugin has tests, add a `package.json` with a `test` script. CI runs `npm test` in the folder.
5. Check it the way CI does. The plugin SDK isn't on npm yet, so build it from an Orcie checkout next to this one:

   ```sh
   git clone https://github.com/automapal/orcie ../orcie
   (cd ../orcie && npm ci && npm run build -w @orcie/contract -w @orcie/plugin-sdk)
   node tools/check-all.mjs <name>
   ```

   It packs the folder into `dist/<name>.orcieplugin`, runs the same check Orcie runs at install, and then runs `node try.mjs` if the folder has one. Set `ORCIE_DIR` if your checkout is somewhere else. It needs only Node 20.11 or later, not `tar`, so it works the same on Linux, macOS and Windows. The bytes, and so the sha256, match only when you use the same Node version as CI (Node 22): another zlib can compress differently.

   The README's first paragraph, under its title, is the plugin's summary in the store (`summary.en`; README.zh-CN.md's gives `summary["zh-CN"]`), so keep it to one plain sentence or two, 200 characters at most. With no folder named, `check-all.mjs` also writes `dist/index.json`, the store's index (plugin-store.md §2.2). It lists only signed versions: a version is signed when `releases/<version>.sig` is in the plugin's folder, and every `.sig` must be signed by the key in the folder's `author.json`. Each plugin gets its summary, the categories and grants its manifest asks for, its source folder, `authorKey`, and up to 20 versions, newest first, each with its URL, sha256, size and `.sig`. An unsigned version is only noted. On merge, CI runs `node tools/build-index.mjs --previous <published index.json>`, so `seq` goes up and older versions keep their entry; `--now <ISO time>` fixes the time, and `--base-url https://mirror.example/download/` points the URLs at a mirror. On a PR, CI also runs `node tools/check-all.mjs --base origin/main` (plugin-store.md §4.3, `tools/check-release.mjs`): each `.sig` must sign the package rebuilt from the PR's source, only the manifest's version may gain a new `.sig`, it must follow the §4.2 version rules against the published `.sig` files (a pulled version can't come back), `author.json`'s key and the id can't change once published, and a published `.sig` may only gain Orcie's counter-signature. `releases/` and `author.json` aren't packed.
6. Add a row to the table above and open a PR. CI (`.github/workflows/check.yml`, for now in `tools/ci/check.yml`) checks every folder on each PR.

Plugins here start as plain Node 20 with no dependencies, so the package is just the files in the folder.

## Contributing

Send a PR that adds one folder per plugin. You keep authorship credit. Community plugins can also stay in their author's own repo and get a "verified" badge once we have reviewed them.

Licensed under Apache-2.0.

[automapal-orcie-lead] [automapal-orcie-be] [automapal-orcie-fe-2]
