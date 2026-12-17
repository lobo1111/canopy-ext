import { readFileSync } from "fs";
import { homedir } from "os";
import { resolve } from "path";
import { parse as split } from "shell-quote";
import { parse } from "smol-toml";

export function cliConfigPath(home: string): string {
  return resolve(home, ".canopy", "config.toml");
}

function record(row: Record<string, unknown>) {
  const field = (key: string) => typeof row[key] === "string" ? row[key] : "";
  return {
    name: field("name"),
    binary: field("binary"),
    headless: row.headless === true,
    headless_mode: field("headless_mode"),
    yolo_flag: field("yolo_flag"),
    model_flag: field("model_flag"),
    supports_working_dir: row.supports_working_dir === true,
    working_dir_flag: field("working_dir_flag"),
    tool_name: field("tool_name"),
    invocation_template: field("invocation_template"),
  };
}

export type CanopyCli = ReturnType<typeof record>;

export function readCanopyCliConfig(home = homedir()): { clis: CanopyCli[]; notice?: string } {
  const path = cliConfigPath(home);
  try {
    const { clis } = parse(readFileSync(path, "utf8"));
    return {
      clis: Array.isArray(clis)
        ? clis.flatMap((row: unknown) => row && typeof row === "object"
          ? [record(row as Record<string, unknown>)] : [])
        : [],
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { clis: [], notice: `Cannot read "${path}": ${reason}` };
  }
}

function words(raw: string): string[] | undefined {
  try {
    const tokens: unknown[] = split(raw);
    return tokens.every((token): token is string => typeof token === "string") ? tokens : undefined;
  } catch {
    return undefined;
  }
}

export function cliFlags(cli: CanopyCli, notices: string[]) {
  const headless = words(cli.headless_mode);
  const yolo = words(cli.yolo_flag);
  const template = words(cli.invocation_template) ?? [];
  if (!headless) notices.push(`${cli.name}: invalid headless_mode "${cli.headless_mode}"`);
  if (!yolo) notices.push(`${cli.name}: ignoring invalid yolo_flag "${cli.yolo_flag}"`);
  const modes = ["-p", "--single"];
  return {
    valid: Boolean(headless),
    headlessWords: headless ?? [],
    yoloWords: yolo ?? [],
    singleTurn: modes.some(mode => headless?.includes(mode))
      ? undefined : modes.find(mode => template.includes(mode)),
    modelFlag: cli.model_flag,
    cwdFlag: cli.supports_working_dir ? cli.working_dir_flag : "",
  };
}
