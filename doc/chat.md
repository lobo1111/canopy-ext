# Chat in the Activity Bar

For AI replies, install and authenticate a supported CLI on the extension host. Check that the Cursor Agent or Codex command is on its PATH or set the executable in [Configuration](configuration.md). By default the router tries Cursor first, then Codex.

## Choose a conversation

- **General Chat** works without an open project. Use it for cross-project questions. With `canopy.chat.generalSkill.enabled` on, an empty `canopy.chat.generalSkill.prompt` selects built-in project management instructions. Turn off `includeProjectSnapshot` or `includeSettingsSnapshot` under that same prefix to omit the corresponding context.
- **Project Chat** follows the active Canopy project. Open a project first. Switching projects switches the available chat tabs and history. One `canopy.chat.projectSkill.prompt` applies to all projects in the settings scope. With `canopy.chat.projectSkill.enabled` on, an empty or whitespace-only prompt selects built-in project instructions. Disable the setting to omit the skill. General instructions and snapshots never carry over.

Both views keep tab history in editor workspace state. Skill changes apply on the next send. Keep personal prompts in User Settings. For a first request, try “List the projects you can see and summarize queued work.” Available [tools](tools.md) depend on the provider.

While a reply is running, each agent think appears as its own bubble, and the finished answer appears in a separate assistant bubble.

While the transcript is at the bottom, General Chat and Project Chat keep following the latest message. Scrolling up pauses that follow until the user returns to the bottom.

## Paste screenshots and files

In General Chat or Project Chat, paste (`Ctrl/Cmd+V`) a screenshot or files copied from a file manager into the composer. Attachments stage above the textarea (thumbnail, name, size) until you press Enter. Remove any chip without clearing draft text. You can send attachments alone or with a message. Plain text paste (including a path as text) is unchanged.

**Limits**

| Cap | Value |
| --- | --- |
| Image per file | 5 MiB (`png` / `jpeg` / `gif` / `webp`) |
| Text per file | 1 MiB (`text/*`, JSON, XML, or empty MIME that decodes as UTF-8) |
| Attachments per message | 5 |
| Total payload per message | 10 MiB |

Unsupported types, oversize files, unreadable paths, and backend failures surface as composer errors. Temporary files are written to extension global storage only on send and cleaned up after the turn.

**Provider handling**

Codex receives images via CLI `-i`. Cursor gets absolute image paths in the prompt (use a vision-capable model). Text file contents are inlined into the prompt.
