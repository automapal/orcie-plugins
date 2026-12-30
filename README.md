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
| [`plugins/chat-bridge`](plugins/chat-bridge) | An example agent plugin: brings an outside chat into a room, and lets an agent answer it. |
| [`plugins/google-chat`](plugins/google-chat) | The Google Chat channel: binds a Chat space to an agent and answers in the same thread. Needs orcie#1795. |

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

   It packs the folder into `dist/<name>.orcieplugin`, runs the same check Orcie runs at install, and then runs `node try.mjs` if the folder has one. Set `ORCIE_DIR` if your checkout is somewhere else. It packs with the SDK's `packPlugin`, the same code as `orcie plugin pack`, so the package you sign is the one CI rebuilds; a checkout whose SDK is older than that stops with exit 2. It needs only Node 20.11 or later, not `tar`, so it works the same on Linux, macOS and Windows. The bytes, and so the sha256, match only when you use the same Node version as CI (Node 22): another zlib can compress differently.

   The README's first paragraph, under its title, is the plugin's summary in the store (`summary.en`; README.zh-CN.md's gives `summary["zh-CN"]`), so keep it to one plain sentence or two, 200 characters at most. With no folder named, `check-all.mjs` also writes `dist/index.json`, the store's index (plugin-store.md §2.2). It lists only signed versions: a version is signed when `releases/<version>.sig` is in the plugin's folder, and every `.sig` must be signed by the key in the folder's `author.json`. Each plugin gets its summary, the categories and grants its manifest asks for, its source folder, `authorKey`, and up to 20 versions, newest first, each with its URL, sha256, size and `.sig`. An unsigned version is only noted. On merge, `tools/release.mjs` builds it with `--previous` set to the published index.json, so `seq` goes up and older versions keep their entry (see Publishing below); with `tools/build-index.mjs`, `--now <ISO time>` fixes the time, and `--base-url https://mirror.example/download/` points the URLs at a mirror. On a PR, CI also runs `node tools/check-all.mjs --base origin/main` (plugin-store.md §4.3, `tools/check-release.mjs`): each `.sig` must sign the package rebuilt from the PR's source, only the manifest's version may gain a new `.sig`, it must follow the §4.2 version rules against the published `.sig` files (a pulled version can't come back), `author.json`'s key and the id can't change once published, and a published `.sig` may only gain Orcie's counter-signature. `releases/` and `author.json` aren't packed.
6. Add a row to the table above and open a PR. CI (`.github/workflows/check.yml`, for now in `tools/ci/check.yml`) checks every folder on each PR.

Plugins here start as plain Node 20 with no dependencies, so the package is just the files in the folder.

## Publishing

On each merge to main, `tools/ci/release.yml` (inactive for now: it becomes `.github/workflows/release.yml` when the owner turns it on) checks the merge like check.yml and runs `node tools/release.mjs`. For each `releases/<version>.sig` it makes sure the release `<id>-v<version>` holds `<id>-<version>.orcieplugin` and `<id>-<version>.sig`: a new manifest version's release is created from the package CI rebuilt; a published package is never uploaded again, and its `.sig` asset is replaced only when the `.sig` changed. Then it rebuilds the index on top of the `store` release's index.json, so `seq` goes up by one, signs it, and replaces `index.json` and `index.json.sig` in the `store` release. It checks everything, and builds the index, before it uploads anything. Without the `ORCIE_INDEX_KEY` secret it skips signing with a note and leaves the store release as it is.

- `node tools/sign-index.mjs [--kid <kid>] [--index dist/index.json]` writes `index.json.sig` (plugin-store.md §2.3): `{"v":1,"kid":…,"sig":…}`, an Ed25519 signature over `orcie-plugin-index/v1\n<seq>\n<sha256 of the bytes>`. The key, a PKCS#8 PEM Ed25519 private key, comes only from `ORCIE_INDEX_KEY` (the PEM text) or `ORCIE_INDEX_KEY_FILE` (a path), never from the command line; the kid from `--kid` or `ORCIE_INDEX_KID`.
- `node tools/countersign.mjs <folder> [--version <v> --package <file>] [--kid <kid>]` adds Orcie's counter-signature to `releases/<version>.sig` after review, with the SDK's `countersignPackage`. The package, its bytes and sha256 stay the same; the author's signature is checked first. The key comes from `ORCIE_COUNTERSIGN_KEY` or `ORCIE_COUNTERSIGN_KEY_FILE`. Commit the changed `.sig` in a PR; the merge replaces the release's `.sig`.

Owner steps (plugin-store.md §9, choice 2): make the index key pair, add the private half as the `ORCIE_INDEX_KEY` secret and its kid as the `ORCIE_INDEX_KID` variable, give Orcie servers the public half (sign-index prints it), and move `tools/ci/release.yml` to `.github/workflows/`. No key is committed here; the tests use throwaway keys.

## Contributing

Send a PR that adds one folder per plugin. You keep authorship credit. Community plugins can also stay in their author's own repo and get a "verified" badge once we have reviewed them.

Licensed under Apache-2.0.

[automapal-orcie-lead] [automapal-orcie-be] [automapal-orcie-fe-2] [automapal-orcie-frontend]
