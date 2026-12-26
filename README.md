# orcie-plugins

Official plugins for [Orcie](https://github.com/automapal/orcie), maintained by the Orcie team.

Each plugin lives in its own folder (`feishu/`, `google/`, …) and declares what it provides and which permissions it needs in its manifest. Plugins are off by default. The workspace owner approves every permission at install, and a plugin can only reach the hosts its manifest lists.

There are two kinds of plugin (design: automapal/orcie#1440):

- **Workspace plugins** handle sign-in, notifications and webhooks for the whole workspace.
- **Agent tool packs** give MCP tools to one agent. An agent may ask for one, but it only takes effect once the owner approves it.

The plugin API and SDK are still being built (automapal/orcie#1444), so this repo has no plugins yet.

## Contributing

Send a PR that adds one folder per plugin. You keep authorship credit. Community plugins can also stay in their author's own repo and get a "verified" badge once we have reviewed them.

Licensed under Apache-2.0.

[automapal-orcie-lead]
