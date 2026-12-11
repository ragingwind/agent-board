import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import type { BoardSourceId } from "./types.js"

type BoardEnvKey = "URL" | "PORT" | "REFRESH_INTERVAL_MS" | "HERDR_SOCKET" | "INBOX_PATH"

export function readBoardEnv(key: BoardEnvKey, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[`AGENT_BOARD_${key}`] ?? env[`TERMINAL_BOARD_${key}`]
}

export function detectBoardSource(env: NodeJS.ProcessEnv = process.env): BoardSourceId | undefined {
  if (env.HERDR_ENV === "1" || readBoardEnv("HERDR_SOCKET", env)) return "herdr"
  if (env.REX_BLOCK || env.REX_SERVER) return "rex"
}

export function configRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(homedir(), ".config")
}

export function stateRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(homedir(), ".local", "state")
}

function section(value: unknown, name: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be an object`)
  return value as Record<string, unknown>
}

export function readBoardSettings(env: NodeJS.ProcessEnv = process.env) {
  const root = configRoot(env)
  const primary = join(root, "agent-board", "config.json")
  for (const path of [primary, join(root, "terminal-board", "config.json"), join(root, "rex-board", "config.json")]) {
    try {
      const data: unknown = JSON.parse(readFileSync(path, "utf8"))
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a JSON object")
      const { $schema, layout, board, ...flat } = data as Record<string, unknown>
      if ($schema !== undefined && (typeof $schema !== "string" || !$schema.trim())) {
        throw new Error("$schema must be a nonempty string")
      }
      return { path, settings: { ...flat, ...section(layout, "layout"), ...section(board, "board") } }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(`${path}: ${(error as Error).message}`, { cause: error })
      }
    }
  }
  return { path: primary, settings: {} }
}
