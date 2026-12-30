# orcie-plugins

[Orcie](https://github.com/automapal/orcie) 的官方插件，由 Orcie 团队维护。[English](README.md)

每个插件位于 `plugins/` 下自己的文件夹中，并在清单文件里说明它提供什么、需要哪些权限。插件默认关闭。工作区所有者在安装时批准每一项权限，插件只能访问清单中列出的主机。

插件分两类（设计见 automapal/orcie#1440）：

- **工作区插件**为整个工作区处理登录、通知和 webhook。
- **智能体工具包**为某一个智能体提供 MCP 工具。智能体可以申请，但只有所有者批准后才会生效。

## 插件列表

| 文件夹 | 作用 |
|---|---|
| [`plugins/hello-notify`](plugins/hello-notify) | 指南中的示例：一个通知渠道，把每条通知写进自己的日志。 |
| [`plugins/webhook-notify`](plugins/webhook-notify) | 一个通知渠道：把每条通知以 JSON 形式 POST 到所有者在批准时设置的 URL。 |
| [`plugins/slack-notify`](plugins/slack-notify) | 官方 Slack 渠道：把每条通知发到所有者设置的 Slack 传入 Webhook。 |
| [`plugins/chat-bridge`](plugins/chat-bridge) | 一个智能体插件示例：把外部聊天带进房间，并让智能体回复。 |
| [`plugins/google-chat`](plugins/google-chat) | Google Chat 渠道：把 Chat 聊天室绑定到智能体，并在同一话题中回复。依赖 orcie#1795。 |

## 添加插件

1. 阅读[编写你的第一个插件](https://github.com/automapal/orcie/blob/main/docs/guide/first-plugin.zh-CN.md)。大约需要 25 分钟，其中讲解了清单文件和通信协议。
2. 新建文件夹 `plugins/<名称>/`，根目录放 `orcie-plugin.json` 和它指定的入口文件。清单中的 `id` 不能与本仓库已有的插件重复，以后也不能更改。

   如果从 `plugins/hello-notify` 复制而来，请修改以下内容，否则副本会在 id 检查中失败，或者注册清单里没有列出的端口（宿主会拒绝）：
   - `orcie-plugin.json`：`id`、`name`、`author`，以及 `ports.notify` 下的 `id` 和 `label`。
   - `main.js`：`register` 调用中的 `id` 和 `label`、`notify.send` 中的 `id !== "notes"` 检查、`hello:` 日志文字，以及文件开头的注释。
   - `README.md`：改写成介绍你自己插件的内容。

   `try.mjs` 不需要修改：它从 `orcie-plugin.json` 读取插件 id 和端口，并像宿主一样拒绝清单中没有列出的端口的 `register`。
3. 文件夹中的所有文件都会打进插件包，只有以下文件留在仓库中：`README*.md`、`try.mjs`、`test/`、`package.json`、`package-lock.json`、`node_modules/`。
4. 如果插件有测试，请添加带 `test` 脚本的 `package.json`。CI 会在该文件夹中运行 `npm test`。
5. 按 CI 的方式检查。插件 SDK 还没有发布到 npm，所以要在本仓库旁边检出 Orcie 并构建：

   ```sh
   git clone https://github.com/automapal/orcie ../orcie
   (cd ../orcie && npm ci && npm run build -w @orcie/contract -w @orcie/plugin-sdk)
   node tools/check-all.mjs <名称>
   ```

   它把文件夹打包成 `dist/<名称>.orcieplugin`，运行与 Orcie 安装时相同的检查，如果文件夹中有 `try.mjs`，还会运行 `node try.mjs`。如果 Orcie 检出在别处，请设置 `ORCIE_DIR`。它用 SDK 的 `packPlugin` 打包，与 `orcie plugin pack` 是同一段代码，所以你签名的包就是 CI 重新构建的包；如果检出中的 SDK 比这更旧，它会以退出码 2 停止。它只需要 Node 20.11 或更高版本，不需要 `tar`，所以在 Linux、macOS 和 Windows 上都能同样运行。只有使用与 CI 相同的 Node 版本（Node 22）时，包的字节和 sha256 才会一致：不同版本的 zlib 可能压缩得不一样。

   README 标题下的第一段是插件在商店中的简介（`summary.en`；README.zh-CN.md 的第一段是 `summary["zh-CN"]`），所以请写成一两句纯文本，最多 200 个字符。不指定文件夹时，`check-all.mjs` 还会写出 `dist/index.json`，即商店的索引（plugin-store.md §2.2）。索引只列出已签名的版本：插件文件夹里有 `releases/<version>.sig` 的版本才算已签名，且每个 `.sig` 都必须由该文件夹 `author.json` 中的密钥签名。每个插件包含简介、其清单申请的类别和权限、源码文件夹、`authorKey`，以及最多 20 个版本（最新的在前），每个版本带 URL、sha256、大小和 `.sig`。未签名的版本只会被提示。合并时，`tools/release.mjs` 以已发布的 index.json 作为 `--previous` 构建索引，使 `seq` 递增并保留旧版本的条目（见下文“发布”）；使用 `tools/build-index.mjs` 时，`--now <ISO 时间>` 固定时间，`--base-url https://mirror.example/download/` 让 URL 指向镜像。 在 PR 上，CI 还会运行 `node tools/check-all.mjs --base origin/main`（plugin-store.md §4.3，`tools/check-release.mjs`）：每个 `.sig` 都必须签署由 PR 源码重新打包出的包；只有清单中的版本可以新增 `.sig`，且须按已发布的 `.sig` 符合 §4.2 的版本规则（撤下的版本不能再发布）；发布后 `author.json` 的密钥和 id 不能更改；已发布的 `.sig` 只能新增 Orcie 的副签名。`releases/` 和 `author.json` 不会打进包里。
6. 在上面的表格中加一行，然后提交 PR。CI（`.github/workflows/check.yml`，目前暂放在 `tools/ci/check.yml`）会在每个 PR 上检查所有文件夹。

这里的插件目前都是没有依赖的普通 Node 20 代码，所以插件包就是文件夹中的文件。

## 发布

每次合并到 main 时，`tools/ci/release.yml`（目前未启用：所有者启用时会把它移到 `.github/workflows/release.yml`）像 check.yml 一样检查这次合并，然后运行 `node tools/release.mjs`。对每个 `releases/<version>.sig`，它确保发布 `<id>-v<version>` 包含 `<id>-<version>.orcieplugin` 和 `<id>-<version>.sig`：清单中的新版本会用 CI 重新打包出的包创建发布；已发布的包不会再次上传，其 `.sig` 资源只在 `.sig` 变化时被替换。然后它在 `store` 发布的 index.json 之上重建索引，使 `seq` 加一，签名后替换 `store` 发布中的 `index.json` 和 `index.json.sig`。它会在上传任何内容之前完成所有检查并构建好索引。没有 `ORCIE_INDEX_KEY` 密钥时，它会输出一条提示并跳过签名，store 发布保持不变。

- `node tools/sign-index.mjs [--kid <kid>] [--index dist/index.json]` 写出 `index.json.sig`（plugin-store.md §2.3）：`{"v":1,"kid":…,"sig":…}`，即对 `orcie-plugin-index/v1\n<seq>\n<字节的 sha256>` 的 Ed25519 签名。密钥是 PKCS#8 PEM 格式的 Ed25519 私钥，只从 `ORCIE_INDEX_KEY`（PEM 文本）或 `ORCIE_INDEX_KEY_FILE`（文件路径）读取，绝不从命令行读取；kid 来自 `--kid` 或 `ORCIE_INDEX_KID`。
- `node tools/countersign.mjs <folder> [--version <v> --package <file>] [--kid <kid>]` 在审核后用 SDK 的 `countersignPackage` 给 `releases/<version>.sig` 加上 Orcie 的副签名。包及其字节和 sha256 保持不变；会先检查作者的签名。密钥来自 `ORCIE_COUNTERSIGN_KEY` 或 `ORCIE_COUNTERSIGN_KEY_FILE`。请在 PR 中提交修改后的 `.sig`；合并后会替换发布中的 `.sig`。

所有者的步骤（plugin-store.md §9，选项 2）：生成索引密钥对，把私钥添加为 `ORCIE_INDEX_KEY` 密钥、把其 kid 添加为 `ORCIE_INDEX_KID` 变量，把公钥（sign-index 会输出）交给 Orcie 服务器，并把 `tools/ci/release.yml` 移到 `.github/workflows/`。本仓库不提交任何密钥；测试使用一次性密钥。

## 参与贡献

提交 PR，每个插件一个文件夹。你保留作者署名。社区插件也可以留在作者自己的仓库中，经我们审核后获得“已验证”徽章。

采用 Apache-2.0 许可证。

[automapal-orcie-lead] [automapal-orcie-be] [automapal-orcie-fe-2] [automapal-orcie-frontend]
