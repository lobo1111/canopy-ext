# Configuration

Search Settings for `@ext:lobo1111.canopy-ext`. Keep personal prompts in User Settings. Reload the editor window after changing the daemon URL, daemon port, or polling interval. The manifest declares a log level, but the extension does not currently apply it as a filter.

| Setting | Default | Meaning |
| --- | --- | --- |
| `canopy.logLevel` | `"info"` | Minimum log level written to the Canopy Output channel (debug, info, warn, error) |
| `canopy.daemonPort` | `7755` | Local Canopy daemon MCP HTTP port. Used only when `canopy.daemonUrl` is empty. |
| `canopy.daemonUrl` | `""` | Canopy daemon base URL. Empty uses `http://127.0.0.1` and `canopy.daemonPort`. A value such as `http://vm.example:7755` or `https://canopy.example` sends MCP calls to that host. A remote daemon still needs its `.canopy` data directory reachable on the extension host, for example a copied or mounted folder, or `canopy.home` pointing at it. |
| `canopy.home` | `""` | Path to Canopy's data directory (the `.canopy` folder). Leave empty to detect it; on Windows an empty value keeps probing the WSL home until `daemon.token` appears. A `\\wsl.localhost` or `\\wsl$` value is treated as a WSL install. |
| `canopy.wslDistro` | `""` | WSL distribution that runs the Canopy daemon. Empty uses the default distribution. |
| `canopy.refreshIntervalMs` | `5000` | Projects refresh immediately after local writes. Lower this polling interval for faster updates from external changes (minimum 1000 ms). |
| `canopy.autoInvestigateBlockers` | `true` | When a registered project's graph becomes blocked, open Project Chat to investigate automatically |
| `canopy.ai.enabled` | `true` | Enable AI responses in Canopy chats |
| `canopy.ai.provider` | `"auto"` | Pin a single `[[clis]]` name or use `auto` to choose once per turn. |
| `canopy.ai.fallbackOrder` | `["cursor","codex"]` | Auto checks enabled providers in this order and selects the first available one. |
| `canopy.ai.timeoutMs` | `120000` | Per-turn timeout in milliseconds for CLI AI providers (minimum 1000 ms) |
| `canopy.ai.cursor.enabled` | `true` | Enable the Cursor CLI AI provider |
| `canopy.ai.cursor.command` | `"agent"` | Executable used for the Cursor CLI provider (agent or cursor-agent) |
| `canopy.ai.cursor.model` | `""` | Optional Cursor model override (empty uses CLI default) |
| `canopy.ai.cursor.extraArgs` | `[]` | Extra arguments appended to the Cursor CLI invocation |
| `canopy.ai.codex.enabled` | `true` | Enable the Codex CLI AI provider |
| `canopy.ai.codex.command` | `"codex"` | Executable used for the Codex CLI provider |
| `canopy.ai.codex.model` | `""` | Optional Codex model override (empty uses CLI default) |
| `canopy.ai.codex.extraArgs` | `[]` | Extra arguments appended to the Codex CLI invocation |
| `canopy.chat.generalSkill.enabled` | `true` | Enable the general-chat project management skill |
| `canopy.chat.generalSkill.prompt` | `""` | Empty uses built-in instructions |
| `canopy.chat.generalSkill.includeProjectSnapshot` | `true` | Include a live Canopy project snapshot in general-chat prompts |
| `canopy.chat.generalSkill.includeSettingsSnapshot` | `true` | Include current Canopy extension settings in general-chat prompts |
| `canopy.chat.projectSkill.enabled` | `true` | Enable default instructions for project context chat |
| `canopy.chat.projectSkill.prompt` | `""` | Empty uses built-in instructions |

With the order unset, Auto checks `cursor`, then `codex`, then other headless CLIs from `~/.canopy/config.toml` in file order. An explicit list excludes omitted providers. Unknown names and duplicates are ignored. An empty list leaves Auto with no candidates.

A pinned provider bypasses the Auto order. If it is missing, disabled or unavailable, the turn fails. Once a provider starts a turn, any failure ends that turn. Choose another provider manually to try again.

Commands must resolve on the extension host. Extra arguments are arrays of strings. See [Chat](chat.md) for skill scope and next-send behavior.
