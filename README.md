<p align="center">
  <img src="media/canopy.png" width="128" height="128" alt="Canopy tree logo">
</p>

<h1 align="center">Canopy harness for VS Code</h1>

<p align="center">Queue project specs and follow each graph run inside VS Code or Cursor.</p>

## From spec to running workflow

- **Find the next task.** Search the Backlog by keyword, filter by status or scope, and open a spec to read its notes.
- **Decide what runs first.** On the Dashboard, move specs up or down in the Queue without changing how you sort the Backlog.
- **Trace a run.** Open a workflow such as Feature to VSIX in Graph and inspect individual steps and their attempts.
- **Keep conversations with the project.** Project Chat switches history when you switch projects. AI replies require an authenticated Cursor Agent or Codex CLI on the extension host.
- **Look up past work.** Search Knowledge for entries relevant to the current project.

## Install

Use VS Code (`^1.85.0`) or a compatible editor. Search Extensions for `lobo1111.canopy-ext` and choose **Install** when the listing is available.

- **VS Code** · [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=lobo1111.canopy-ext)
- **Cursor, VSCodium and Windsurf** · [Open VSX](https://open-vsx.org/extension/lobo1111/canopy-ext)

If the listing is unavailable, choose **Extensions → … → Install from VSIX…** and select a supplied `.vsix` file.

**Canopy requires a separate daemon.** It is a required runtime dependency — not optional, and not bundled in the VSIX. Install and start it on the extension host, where the extension can reach it over loopback on port `7755` by default (inside WSL for Remote–WSL). See the [repository](https://github.com/UniverLab/harness-canopy), [product page](https://univerlab.org/canopy/), and [documentation](https://univerlab.org/canopy/docs/) for install steps, then run `canopy daemon start`. If Projects appears offline, check the daemon and port on that host, then refresh Projects.

## Quick start

```text
Dashboard
  ↓ Choose a spec and graph
Queue
  ↓ Start queue
Spec execution link
  ↓ Open the run
Graph
```

1. After installation, open **Canopy → Projects** in the Activity Bar.
2. Run **Canopy: Add Project** from the Command Palette and choose a directory the daemon can access.
3. Select the project in **Projects** to open its **Dashboard**. An empty Queue is normal. If the Backlog is empty, choose a project with an existing spec.
4. In **Backlog**, choose an eligible graph beside the spec and select **Add**.
5. Adjust the order with **Up** and **Down**. When the processor is idle and **Start queue** is enabled, select it.
6. Expand the spec in **Backlog**. Once an execution link appears, follow it to open **Graph** for that run.

## Guides

- [Documentation index](doc/README.md) · [Purpose and architecture](doc/architecture.md) · [Installation and development](doc/development.md)
- [Projects, Dashboard and Queue](doc/projects.md) · [Graph and conversations](doc/graph.md) · [Knowledge](doc/knowledge.md)
- [General and Project Chat](doc/chat.md) · [Output and MCP tools](doc/tools.md) · [Configuration](doc/configuration.md)
- [Maintainer notes](doc/maintainers.md)

## License

[MIT License](LICENSE)
