import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

const fontStyles = ["normal", "bold", "italic", "bold-italic", "underline", "dim"] as const
const labelCases = ["preserve", "upper", "lower"] as const
export type FontStyle = typeof fontStyles[number]

export interface DashboardConfig {
  marginX: number
  marginY: number
  rowGap: number
  columnGap: number
  headingStyle: FontStyle
  rowStyle: FontStyle
  selectedStyle: FontStyle
  labelCase: typeof labelCases[number]
  showIcons: boolean
  refreshIntervalMs: number
}

export const defaultConfig: Readonly<DashboardConfig> = Object.freeze({
  marginX: 0,
  marginY: 0,
  rowGap: 0,
  columnGap: 3,
  headingStyle: "bold",
  rowStyle: "normal",
  selectedStyle: "bold",
  labelCase: "preserve",
  showIcons: false,
  refreshIntervalMs: 10_000,
})

function integer(settings: Record<string, unknown>, key: keyof DashboardConfig, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const value = Object.hasOwn(settings, key) ? settings[key] : defaultConfig[key]
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer from ${min} to ${max}`)
  }
  return value
}

function choice<T extends string>(
  settings: Record<string, unknown>, key: keyof DashboardConfig, allowed: readonly T[], fallback: T,
): T {
  const value = Object.hasOwn(settings, key) ? settings[key] : fallback
  const selected = allowed.find(option => option === value)
  if (selected === undefined) throw new Error(`${key} must be one of ${allowed.join(", ")}`)
  return selected
}

function parseConfig(value: unknown): DashboardConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object")
  const settings = value as Record<string, unknown>
  for (const key of Object.keys(settings)) {
    if (!Object.hasOwn(defaultConfig, key)) throw new Error(`Unknown setting ${key}`)
  }
  const showIcons = Object.hasOwn(settings, "showIcons") ? settings.showIcons : defaultConfig.showIcons
  if (typeof showIcons !== "boolean") throw new Error("showIcons must be true or false")
  return {
    marginX: integer(settings, "marginX"),
    marginY: integer(settings, "marginY"),
    rowGap: integer(settings, "rowGap"),
    columnGap: integer(settings, "columnGap"),
    headingStyle: choice(settings, "headingStyle", fontStyles, defaultConfig.headingStyle),
    rowStyle: choice(settings, "rowStyle", fontStyles, defaultConfig.rowStyle),
    selectedStyle: choice(settings, "selectedStyle", fontStyles, defaultConfig.selectedStyle),
    labelCase: choice(settings, "labelCase", labelCases, defaultConfig.labelCase),
    showIcons,
    refreshIntervalMs: integer(settings, "refreshIntervalMs", 1, 2_147_483_647),
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Readonly<DashboardConfig> {
  const xdg = env.XDG_CONFIG_HOME
  const root = xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config")
  const path = join(root, "rex-board", "config.json")
  try {
    return parseConfig(JSON.parse(readFileSync(path, "utf8")))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultConfig
    throw new Error(`${path}: ${(error as Error).message}`, { cause: error })
  }
}
