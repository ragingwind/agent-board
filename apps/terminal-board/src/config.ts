import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { readBoardSettings } from "@agent-board/sdk/config"
import { widthOf, type Color } from "tui"
import { hostAliasWidth, plain } from "./host-aliases.js"

const fontStyles = ["normal", "bold", "italic", "bold-italic", "underline", "dim"] as const
const labelCases = ["preserve", "upper", "lower"] as const
const columnIds = ["status", "task", "message", "source", "age"] as const
const notificationPriorities = ["high", "normal", "off"] as const
const terminalNotificationModes = ["osc9", "none"] as const
export type FontStyle = (typeof fontStyles)[number]
export type ColumnId = (typeof columnIds)[number]
export type NotificationPriority = (typeof notificationPriorities)[number]
export type TerminalNotificationMode = (typeof terminalNotificationModes)[number]

export interface NotificationConfig {
  minPriority: NotificationPriority
  terminal: TerminalNotificationMode
  bell: boolean
}

export interface ColumnConfig {
  id: ColumnId
  width?: number
  hidden?: boolean
  agentHidden?: boolean
}

interface SelectedStyleConfig {
  font?: FontStyle
  foreground?: Color
  background?: Color
}

const defaultColumns = Object.freeze(columnIds.map(id => Object.freeze({ id })))
const defaultStatusIcons = Object.freeze({ done: "⬤", idle: "◌", blocked: "◕", error: "⊘" })
const defaultNotifications: Readonly<NotificationConfig> = Object.freeze({
  minPriority: "high",
  terminal: "osc9",
  bell: true,
})
const defaultSelectedFont = "bold"

export interface DashboardConfig {
  marginX: number
  marginY: number
  rowGap: number
  columnGap: number
  headingStyle: FontStyle
  rowStyle: FontStyle
  selectedStyle: FontStyle | Readonly<SelectedStyleConfig>
  labelCase: (typeof labelCases)[number]
  showIcons: boolean
  statusIcons: Readonly<Record<string, string>>
  agentIcons: Readonly<Record<string, string>>
  hostAliases: Readonly<Record<string, string>>
  columns: readonly Readonly<ColumnConfig>[]
  notifications: Readonly<NotificationConfig>
}

export const defaultConfig: Readonly<DashboardConfig> = Object.freeze({
  marginX: 0,
  marginY: 0,
  rowGap: 0,
  columnGap: 3,
  headingStyle: "bold",
  rowStyle: "normal",
  selectedStyle: defaultSelectedFont,
  labelCase: "preserve",
  showIcons: true,
  statusIcons: defaultStatusIcons,
  agentIcons: Object.freeze({}),
  hostAliases: Object.freeze({}),
  columns: defaultColumns,
  notifications: defaultNotifications,
})

function integer(
  settings: Record<string, unknown>,
  key: keyof DashboardConfig,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const value = Object.hasOwn(settings, key) ? settings[key] : defaultConfig[key]
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer from ${min} to ${max}`)
  }
  return value
}

function choice<T extends string>(value: unknown, key: string, allowed: readonly T[], fallback: T): T {
  if (value === undefined) return fallback
  const selected = allowed.find(option => option === value)
  if (selected === undefined) throw new Error(`${key} must be one of ${allowed.join(", ")}`)
  return selected
}

function color(value: unknown, key: string): Color | undefined {
  if (value === undefined || value === "default") return value
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255) return value
  if (typeof value === "string" && value.startsWith("#") && /^#[0-9a-f]{6}$/i.test(value)) return value as `#${string}`
  throw new Error(`${key} must be #rrggbb, a palette index from 0 to 255, or "default"`)
}

function parseSelectedStyle(value: unknown): DashboardConfig["selectedStyle"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return choice(value, "selectedStyle", fontStyles, defaultSelectedFont)
  }
  const { font, foreground, background, ...extra } = value as Record<string, unknown>
  const unknown = Object.keys(extra)[0]
  if (unknown) throw new Error(`Unknown setting selectedStyle.${unknown}`)
  return {
    font: choice(font, "selectedStyle.font", fontStyles, defaultSelectedFont),
    foreground: color(foreground, "selectedStyle.foreground"),
    background: color(background, "selectedStyle.background"),
  }
}

function parseColumns(value: unknown): DashboardConfig["columns"] {
  if (value === undefined) return defaultColumns
  if (!Array.isArray(value)) throw new Error("columns must be an array")
  type ConfiguredId = ColumnId | "location" | "agent"
  const seen = new Set<ConfiguredId>()
  const configured = value.map((entry: unknown, index) => {
    const field = `columns[${index}]`
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${field} must be an object`)
    const { id, width, hidden, ...extra } = entry as Record<string, unknown>
    const column: ConfiguredId | undefined =
      id === "location" || id === "agent" ? id : columnIds.find(option => option === id)
    if (column === undefined) throw new Error(`${field}.id must be one of ${columnIds.join(", ")}`)
    if (seen.has(column)) throw new Error(`Duplicate column ${column}`)
    seen.add(column)
    if (Object.keys(extra).length) throw new Error(`Unknown setting ${field}.${Object.keys(extra)[0]}`)
    if (width !== undefined && (typeof width !== "number" || !Number.isSafeInteger(width) || width < 1)) {
      throw new Error(`${field}.width must be a positive integer`)
    }
    if (hidden !== undefined && typeof hidden !== "boolean") throw new Error(`${field}.hidden must be true or false`)
    return { id: column, width, hidden }
  })
  const columns = configured.flatMap<ColumnConfig>(({ id, ...settings }) => {
    if (id === "agent") return []
    if (id !== "location") return [{ ...settings, id }]
    return seen.has("source") ? [] : [{ ...settings, id: "source" }]
  })
  const ids = new Set(columns.map(column => column.id))
  const agentHidden = configured.find(column => column.id === "agent")?.hidden
  const complete = [...columns, ...defaultColumns.filter(column => !ids.has(column.id))]
  return complete.map(column => (column.id === "source" && agentHidden ? { ...column, agentHidden } : column))
}

function isStatusIcon(value: unknown): value is string {
  if (typeof value !== "string" || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)) return false
  if (value === "") return true
  const width = widthOf(value)
  return Boolean(value.trim()) && width >= 1 && width <= 2
}

function parseStatusIcons(value: unknown): DashboardConfig["statusIcons"] {
  if (value === undefined) return defaultStatusIcons
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("statusIcons must be an object")
  const entries = Object.entries(value as Record<string, unknown>).map(([state, icon]) => {
    if (!isStatusIcon(icon)) {
      throw new Error(`statusIcons.${state} must be empty or occupy one or two terminal cells`)
    }
    return [state, icon] as const
  })
  return { ...defaultStatusIcons, ...Object.fromEntries(entries) }
}

function parseAgentIcons(value: unknown, directory: string): DashboardConfig["agentIcons"] {
  if (value === undefined) return defaultConfig.agentIcons
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("agentIcons must be an object")
  return Object.fromEntries(
    Object.entries(value).map(([name, path]) => {
      if (typeof path !== "string" || !path.trim()) throw new Error(`agentIcons.${name} must be a PNG path`)
      return [name, path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(directory, path)]
    }),
  )
}

function parseHostAliases(value: unknown): DashboardConfig["hostAliases"] {
  if (value === undefined) return defaultConfig.hostAliases
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("hostAliases must be an object")
  const names = new Set<string>()
  return Object.fromEntries(
    Object.entries(value).map(([host, label]) => {
      const alias = typeof label === "string" ? label.trim() : ""
      const size = widthOf(alias)
      if (
        !host ||
        host.trim() !== host ||
        plain(host) !== host ||
        size < 1 ||
        plain(alias) !== alias ||
        size > hostAliasWidth
      ) {
        throw new Error(`hostAliases.${host} must be a valid alias up to ${hostAliasWidth} terminal cells`)
      }
      const key = alias.normalize("NFKC").toLowerCase()
      if (names.has(key)) throw new Error(`Duplicate host alias ${alias}`)
      names.add(key)
      return [host, alias]
    }),
  )
}

function parseNotifications(value: unknown): Readonly<NotificationConfig> {
  if (value === undefined) return defaultNotifications
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("notifications must be an object")
  const { minPriority, terminal, bell, ...extra } = value as Record<string, unknown>
  const unknown = Object.keys(extra)[0]
  if (unknown) throw new Error(`Unknown setting notifications.${unknown}`)
  if (bell !== undefined && typeof bell !== "boolean") throw new Error("notifications.bell must be true or false")
  return {
    minPriority: choice(
      minPriority,
      "notifications.minPriority",
      notificationPriorities,
      defaultNotifications.minPriority,
    ),
    terminal: choice(terminal, "notifications.terminal", terminalNotificationModes, defaultNotifications.terminal),
    bell: bell ?? defaultNotifications.bell,
  }
}

function parseConfig(value: unknown, directory: string): DashboardConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object")
  const settings = value as Record<string, unknown>
  for (const key of Object.keys(settings)) {
    if (
      key !== "refreshIntervalMs" &&
      key !== "boardSources" &&
      key !== "inboxPath" &&
      key !== "maxInboxEntries" &&
      !Object.hasOwn(defaultConfig, key)
    ) {
      throw new Error(`Unknown setting ${key}`)
    }
  }
  const showIcons = Object.hasOwn(settings, "showIcons") ? settings.showIcons : defaultConfig.showIcons
  if (typeof showIcons !== "boolean") throw new Error("showIcons must be true or false")
  return {
    marginX: integer(settings, "marginX"),
    marginY: integer(settings, "marginY"),
    rowGap: integer(settings, "rowGap"),
    columnGap: integer(settings, "columnGap"),
    headingStyle: choice(settings.headingStyle, "headingStyle", fontStyles, defaultConfig.headingStyle),
    rowStyle: choice(settings.rowStyle, "rowStyle", fontStyles, defaultConfig.rowStyle),
    selectedStyle: parseSelectedStyle(settings.selectedStyle),
    labelCase: choice(settings.labelCase, "labelCase", labelCases, defaultConfig.labelCase),
    showIcons,
    statusIcons: parseStatusIcons(settings.statusIcons),
    agentIcons: parseAgentIcons(settings.agentIcons, directory),
    hostAliases: parseHostAliases(settings.hostAliases),
    columns: parseColumns(settings.columns),
    notifications: parseNotifications(settings.notifications),
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Readonly<DashboardConfig> {
  const { path, settings } = readBoardSettings(env)
  if (Object.keys(settings).length === 0) return defaultConfig
  try {
    return parseConfig(settings, dirname(path))
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`, { cause: error })
  }
}
