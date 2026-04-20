import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BotTokenEnvSchema, EnvSchema, type BotTokenEnv, type Env } from "./types.js";

function parseDotEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) {
    return {};
  }

  const content = readFileSync(filePath, "utf8");
  const result: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();

    if (!line || line.startsWith("#")) {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();

    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (key.length > 0) {
      result[key] = value;
    }
  }

  return result;
}

export function loadRawEnv(raw: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const envPath = path.resolve(process.cwd(), ".env");
  const fileEnv = parseDotEnvFile(envPath);
  return {
    ...fileEnv,
    ...raw
  };
}

export function loadConfig(raw: NodeJS.ProcessEnv = process.env): Env {
  return EnvSchema.parse(loadRawEnv(raw));
}

export function loadBotTokenConfig(raw: NodeJS.ProcessEnv = process.env): BotTokenEnv {
  return BotTokenEnvSchema.parse(loadRawEnv(raw));
}
