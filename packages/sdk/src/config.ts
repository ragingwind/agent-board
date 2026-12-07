import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import type { BoardSourceId } from "./types.js"

export const boardSourceIds = ["rex", "herdr", "vercel"] as const satisfies readonly BoardSourceId[]
export interface BoardSourceSetting {
  id: BoardSourceId
  url?: string
}

export function parseBoardSourceId(value: unknown): BoardSourceId {
  const id = boardSourceIds.find(source => source === value)
  if (!id) throw new Error("Board source must be rex, herdr, or vercel")
  return id
}

export function parseVercelUrl(value: unknown): string {
  if (value === "") return value
  const url = typeof value === "string" ? URL.parse(value) : null
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
    throw new Error(
      "Vercel URL must be empty for the team board or use HTTP(S) without credentials, query, or fragment",
    )
  }
  return url.href
}

export function configRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(homedir(), ".config")
}

export function readBoardSettings(env: NodeJS.ProcessEnv = process.env) {
  const root = configRoot(env)
  const primary = join(root, "agent-board", "config.json")
  for (const path of [primary, join(root, "rex-board", "config.json")]) {
    try {
      const data: unknown = JSON.parse(readFileSync(path, "utf8"))
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a JSON object")
      return { path, settings: data as Record<string, unknown> }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(`${path}: ${(error as Error).message}`, { cause: error })
      }
    }
  }
  return { path: primary, settings: {} }
}

export function parseBoardSources(value: unknown): readonly BoardSourceSetting[] {
  if (value === undefined) return [{ id: "rex" }]
  if (!Array.isArray(value)) throw new Error("boardSources must be an array")
  const sources = value.map(entry => {
    if (typeof entry === "string") return { id: parseBoardSourceId(entry) }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid board source entry")
    const { id: name, url, ...extra } = entry as Record<string, unknown>
    const id = parseBoardSourceId(name)
    if (Object.keys(extra).length) throw new Error("Invalid board source entry")
    if (url === undefined) return { id }
    if (id !== "vercel") throw new Error("Only the Vercel board source supports a URL")
    return { id, url: parseVercelUrl(url) }
  })
  if (new Set(sources.map(source => source.id)).size !== sources.length) {
    throw new Error("boardSources must contain unique sources")
  }
  return sources
}

export function updateBoardSources(
  change: (current: readonly BoardSourceSetting[]) => readonly BoardSourceSetting[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const { path, settings } = readBoardSettings(env)
  const sources = change(parseBoardSources(settings.boardSources))
  const directory = dirname(path)
  mkdirSync(directory, { recursive: true })
  const temporary = mkdtempSync(join(directory, ".board-config-"))
  try {
    const pending = join(temporary, "config.json")
    writeFileSync(pending, `${JSON.stringify({ ...settings, boardSources: sources }, null, 2)}\n`, { mode: 0o600 })
    renameSync(pending, path)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
  return path
}
