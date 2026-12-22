/** Keep IDs aligned with package.json contributes. */

export const EXTENSION_ID = "canopy";

export const VIEW_CONTAINERS = {
  activityBar: "canopy",
} as const;

export const VIEWS = {
  explorer: "canopy.explorer",
  generalChat: "canopy.generalChat",
  contextChat: "canopy.contextChat",
} as const;

export const COMMANDS = {
  refresh: "canopy.refresh",
  addProject: "canopy.addProject",
  removeProject: "canopy.removeProject",
  filterProjects: "canopy.filterProjects",
  clearFilter: "canopy.clearFilter",
  openWebview: "canopy.openWebview",
  showOutput: "canopy.showOutput",
  focusGeneralChat: "canopy.focusGeneralChat",
  openItemChat: "canopy.openItemChat",
  openContextChat: "canopy.openContextChat",
} as const;

export const SETTINGS = {
  logLevel: "canopy.logLevel",
  daemonPort: "canopy.daemonPort",
  daemonUrl: "canopy.daemonUrl",
  refreshIntervalMs: "canopy.refreshIntervalMs",
  autoInvestigateBlockers: "canopy.autoInvestigateBlockers",
  aiEnabled: "canopy.ai.enabled",
  aiProvider: "canopy.ai.provider",
  aiFallbackOrder: "canopy.ai.fallbackOrder",
  aiTimeoutMs: "canopy.ai.timeoutMs",
  aiCursorEnabled: "canopy.ai.cursor.enabled",
  aiCursorCommand: "canopy.ai.cursor.command",
  aiCursorModel: "canopy.ai.cursor.model",
  aiCursorExtraArgs: "canopy.ai.cursor.extraArgs",
  aiCodexEnabled: "canopy.ai.codex.enabled",
  aiCodexCommand: "canopy.ai.codex.command",
  aiCodexModel: "canopy.ai.codex.model",
  aiCodexExtraArgs: "canopy.ai.codex.extraArgs",
  chatGeneralSkillEnabled: "canopy.chat.generalSkill.enabled",
  chatGeneralSkillPrompt: "canopy.chat.generalSkill.prompt",
  chatGeneralSkillIncludeSnapshot: "canopy.chat.generalSkill.includeProjectSnapshot",
  chatGeneralSkillIncludeSettingsSnapshot:
    "canopy.chat.generalSkill.includeSettingsSnapshot",
  chatProjectSkillEnabled: "canopy.chat.projectSkill.enabled",
  chatProjectSkillPrompt: "canopy.chat.projectSkill.prompt",
} as const;

export const OUTPUT_CHANNEL_NAME = "Canopy";

export const WEBVIEW_PANEL_TYPE = "canopy.itemPanel";

/** Chat paste attachment limits (see shared/attachments.ts + README). */
export {
  ATTACHMENT_MAX_IMAGE_BYTES,
  ATTACHMENT_MAX_TEXT_BYTES,
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_TOTAL_BYTES,
  ATTACHMENT_PREVIEW_MAX_BYTES,
  ALLOWED_IMAGE_MIMES,
} from "../shared/attachments";
