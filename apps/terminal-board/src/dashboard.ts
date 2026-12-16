import type {
  BoardTask,
  BoardUpdate,
  InboxDismissInput,
  InboxEntry,
  InboxPriority,
  InboxReadInput,
} from "@agent-board/sdk"
import {
  Input,
  center,
  drawBox,
  drawImage,
  inset,
  matchesShortcut,
  paint,
  text,
  truncate,
  widthOf,
  wrap,
  type AppOptions,
  type Frame,
  type Key,
  type StyleInput,
} from "tui"
import { agentIconLookup } from "./agent-icons.js"
import {
  defaultConfig,
  type ColumnConfig,
  type ColumnId,
  type DashboardConfig,
  type FontStyle,
  type NotificationConfig,
  type NotificationPriority,
} from "./config.js"
import { generateHostAliases, hostAliasWidth, plain } from "./host-aliases.js"

interface DashboardOptions {
  config?: Readonly<DashboardConfig>
  open: (taskId: string) => Promise<void>
  markInboxRead?: (input: InboxReadInput) => Promise<void>
  dismissInbox?: (input: InboxDismissInput) => Promise<void>
  notify?: (entry: InboxEntry) => void
  redraw: () => void
  quit: () => void
}

interface Row {
  task: BoardTask
  unread: boolean
  ownerChanged: boolean
  reconnecting: boolean
}

type ViewMode = "tasks" | "inbox"
type InboxVisibility = "all" | "important" | "unread"

const rexStates = [
  { id: "idle", shortcut: "i" },
  { id: "working", shortcut: "w" },
  { id: "blocked", shortcut: "b" },
  { id: "done", shortcut: "d" },
  { id: "error", shortcut: "e" },
]

type TaskState = BoardTask["state"]
type Filter = TaskState | undefined

const narrowWidths = { status: 10, task: 12, message: 20, source: 14 }
const shrinkOrder = ["message", "task", "source", "status"] as const
const statusGap = 2
const rowInset = 2
const workingIcons = ["○", "◎", "◉", "●"] as const
const workingIconStepMs = 250
const toastDurationMs = 6_000
const notificationCooldownMs = 10_000
const commandKeys = { m: "ᅳ", q: "ᄇ", x: "ᄐ" } as const
const inboxVisibilities: readonly InboxVisibility[] = ["all", "important", "unread"]
const vimDirections = new Map([
  ["h", "left"],
  ["j", "down"],
  ["k", "up"],
  ["l", "right"],
])

function shouldNotify(priority: InboxPriority, minimum: NotificationPriority): boolean {
  if (minimum === "off") return false
  if (minimum === "high") return priority === "high"
  return priority === "high" || priority === "normal"
}

export function formatTerminalNotification(entry: InboxEntry, config: Readonly<NotificationConfig>): string {
  let output = ""
  if (config.terminal === "osc9") {
    const sanitize = (value: string) =>
      value
        .replace(/\p{Cc}/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
    const state = entry.state ? `[${sanitize(entry.state)}] ` : ""
    const title = sanitize(entry.title)
    const body = sanitize(entry.message)
    const summary = `${state}${title}: ${body}`.slice(0, 180)
    output += `\x1b]9;${summary}\x1b\\`
  }
  if (config.bell) output += "\x07"
  return output
}

function formatClock(timestamp: string, withSeconds = false): string {
  const millis = Date.parse(timestamp)
  if (!Number.isFinite(millis)) return "--:--"
  const date = new Date(millis)
  const hours = String(date.getHours()).padStart(2, "0")
  const minutes = String(date.getMinutes()).padStart(2, "0")
  if (!withSeconds) return `${hours}:${minutes}`
  const seconds = String(date.getSeconds()).padStart(2, "0")
  return `${hours}:${minutes}:${seconds}`
}

// Kitty reports Shift+Enter as "newline"; terminals without the keyboard protocol send it as Enter.
function isSessionInboxKey(key: Key): boolean {
  if (key.event !== "press" || !key.alone || !key.shift || key.ctrl || key.alt) return false
  return key.name === "newline" || key.name === "enter"
}

function matchesCommandKey(key: Key, letter: keyof typeof commandKeys): boolean {
  if (!key.alone || key.event !== "press") return false
  if (key.name !== "char" || key.ctrl || key.alt || key.shift) return false
  const typed = key.text.normalize("NFKC")
  return key.base === letter || typed === letter || typed === commandKeys[letter]
}

function withFont(base: StyleInput, style: FontStyle): StyleInput {
  return {
    ...base,
    bold: style === "bold" || style === "bold-italic",
    italic: style === "italic" || style === "bold-italic",
    underline: style === "underline",
    dim: style === "dim",
  }
}

function selectedRowStyle(highlight: StyleInput, style: DashboardConfig["selectedStyle"]): StyleInput {
  if (typeof style === "string") return withFont(highlight, style)
  const { foreground, background } = style
  const base =
    foreground !== undefined || background !== undefined
      ? { ...highlight, inverse: false, fg: foreground ?? highlight.fg, bg: background ?? highlight.bg }
      : highlight
  return withFont(base, style.font ?? "bold")
}

function applyCase(label: string, mode: DashboardConfig["labelCase"]): string {
  if (mode === "upper") return label.toUpperCase()
  return mode === "lower" ? label.toLowerCase() : label
}
const priorities = new Map([
  ["blocked", 0],
  ["error", 1],
  ["done", 2],
  ["working", 3],
  ["idle", 4],
])

function priority(state: TaskState): number {
  return priorities.get(state) ?? priorities.size
}

function pathOf(task: BoardTask): string {
  const host = task.host && sourceText(task)
  return [host, task.session, task.window, task.pane].filter(Boolean).join(" / ")
}

function sourceText({ host, source = "rex" }: Pick<BoardTask, "host" | "source">): string {
  if (source === "rex" && (host === "This Mac" || host === "Local")) return "local"
  if (!host || (source === "herdr" && host === "Herdr")) return source
  return host
}

function agentLabel(app: string | undefined): string {
  if (app?.toLowerCase() === "claude-code") return "claude"
  return truncate(plain(app ?? ""), 6)
}

function searchText(value: string): string {
  return value.normalize("NFKC").toLowerCase()
}

function containsSubsequence(text: string, term: string): boolean {
  let offset = 0
  for (const character of term) {
    const index = text.indexOf(character, offset)
    if (index < 0) return false
    offset = index + character.length
  }
  return true
}

function statusChanged(before: Row | undefined, task: BoardTask): boolean {
  const old = before?.task
  return (
    !old ||
    old.state !== task.state ||
    old.title !== task.title ||
    old.agent !== task.agent ||
    old.subtaskTitle !== task.subtaskTitle ||
    old.message !== task.message ||
    old.kind !== task.kind ||
    old.progress !== task.progress
  )
}

function drawLine(
  frame: Frame,
  x: number,
  y: number,
  columns: number,
  value: string,
  style?: Parameters<typeof text>[4],
): void {
  if (columns > 0 && y >= 0 && y < frame.rect.rows) {
    text(frame, x, y, truncate(plain(value), columns), style)
  }
}

function statusIcon(state: TaskState, config: Readonly<DashboardConfig>, frame?: Frame): string | undefined {
  if (!config.showIcons) return undefined
  if (Object.hasOwn(config.statusIcons, state)) return config.statusIcons[state]
  if (state !== "working") return undefined
  if (!frame) return "◉"
  frame.animate()
  return workingIcons[Math.floor(frame.time / workingIconStepMs) % workingIcons.length]
}

function statusText(state: TaskState, config: Readonly<DashboardConfig>, frame?: Frame): string {
  const icon = statusIcon(state, config, frame)
  const label = applyCase(state, config.labelCase)
  return icon ? `${icon} ${label}` : label
}

function elapsedText(start: string | undefined, end: number, precise = false): string | undefined {
  if (!start) return undefined
  const milliseconds = end - Date.parse(start)
  if (!Number.isFinite(milliseconds)) return undefined
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const day = 86_400
  const hour = 3_600
  const minute = 60
  if (seconds >= day) return `${Math.floor(seconds / day)}d${precise ? ` ${Math.floor((seconds % day) / hour)}h` : ""}`
  if (seconds >= hour)
    return `${Math.floor(seconds / hour)}h${precise ? ` ${Math.floor((seconds % hour) / minute)}m` : ""}`
  if (seconds >= minute) return `${Math.floor(seconds / minute)}m${precise ? ` ${seconds % minute}s` : ""}`
  return `${seconds}s`
}

function messageText(row: Row, config: Readonly<DashboardConfig>, width?: number): string {
  const task = row.task
  const activity = [task.subtaskTitle !== task.message ? task.subtaskTitle : undefined, task.message]
  const notices = [
    row.reconnecting ? applyCase("Reconnecting", config.labelCase) : undefined,
    row.ownerChanged ? applyCase("Owner changed", config.labelCase) : undefined,
  ]
  const progress = [task.kind, task.progress === undefined ? undefined : `${task.progress}%`]
  const message = [...activity, ...notices, ...progress].filter(Boolean).join(" · ")
  if (width === undefined || !notices.some(Boolean) || widthOf(plain(message)) <= width) return message
  return [...notices, ...activity, ...progress].filter(Boolean).join(" · ")
}

function tableLayout(
  columns: readonly ColumnConfig[],
  availableWidth: number,
  gapPreference: number,
  defaultWidths: Readonly<Record<ColumnId, number>>,
) {
  const boundaries = Math.max(0, columns.length - 1)
  const minCellSpace = 36
  const gap = boundaries
    ? Math.min(gapPreference, Math.max(0, Math.floor((availableWidth - minCellSpace) / boundaries)))
    : 0
  const gaps = columns.slice(1).map(({ id }, index) => {
    const previous = columns[index]
    if (previous.id === "status" && previous.width === undefined) {
      return Math.min(statusGap, Math.max(0, availableWidth - 1))
    }
    const compact = (previous.id === "source" && id === "age") || (previous.id === "age" && id === "source")
    return compact ? Number(availableWidth > 1) : gap
  })
  const cellSpace = availableWidth - gaps.reduce((sum, width) => sum + width, 0)
  const widths = columns.map(({ id, width }) => Math.min(cellSpace, width ?? defaultWidths[id]))
  let overflow = widths.reduce((sum, width) => sum + width, 0) - cellSpace
  for (const id of shrinkOrder) {
    if (overflow <= 0) break
    const index = columns.findIndex(column => column.id === id)
    if (index < 0) continue
    const reduction = Math.min(overflow, Math.max(0, widths[index] - narrowWidths[id]))
    widths[index] -= reduction
    overflow -= reduction
  }
  if (overflow <= 0) {
    const autoMessage = columns.findIndex(({ id, width }) => id === "message" && width === undefined)
    const spare = -overflow
    if (autoMessage < 0) return { widths, gaps, spare }
    const autoTask = columns.findIndex(({ id, width }) => id === "task" && width === undefined)
    if (autoTask < 0) {
      widths[autoMessage] += spare
      return { widths, gaps, spare: 0 }
    }
    // The task and message columns share their space 45/55, so the message stays wider when space is tight.
    const shared = widths[autoTask] + widths[autoMessage] + spare
    widths[autoTask] = Math.min(widths[autoTask], Math.floor(shared * 0.45))
    widths[autoMessage] = shared - widths[autoTask]
    return { widths, gaps, spare: 0 }
  }
  const ageColumn = columns.findIndex(column => column.id === "age")
  const flexibleSpace = cellSpace - (widths[ageColumn] ?? 0)
  const total = flexibleSpace + overflow
  let used = 0
  return {
    gaps,
    spare: 0,
    widths: widths.map((width, index) => {
      if (index === ageColumn) return width
      const start = Math.round((used * flexibleSpace) / total)
      used += width
      return Math.round((used * flexibleSpace) / total) - start
    }),
  }
}

function drawDetails(
  frame: Frame,
  bounds: { x: number; y: number; columns: number; rows: number },
  row: Row | undefined,
  config: Readonly<DashboardConfig>,
  now: number,
): void {
  const label = (name: string) => applyCase(name, config.labelCase)
  const { x, y, columns, rows } = inset(
    drawBox(frame.cells, bounds, {
      title: label("More"),
      style: frame.styles.style(frame.theme.muted),
      titleStyle: frame.styles.style(withFont(frame.theme.heading, config.headingStyle)),
    }),
    [0, 1],
  )
  if (columns <= 0 || rows <= 0) return
  if (!row) {
    drawLine(frame, x, y, columns, "No task selected", frame.theme.muted)
    return
  }
  const { task } = row
  const message = messageText(row, config)
  const age = elapsedText(task.updatedAt, now)
  const end = task.finishedAt ? Date.parse(task.finishedAt) : row.reconnecting ? Number.NaN : now
  const duration = elapsedText(task.startedAt, end, true)
  const fields = [
    { name: "Task", value: task.title },
    { name: "Status", value: statusText(task.state, config, rows > 1 && !row.reconnecting ? frame : undefined) },
    { name: "Source", value: sourceText(task), multiline: true },
    { name: "Agent", value: task.agent, multiline: true },
    { name: "Owner", value: task.owner, multiline: true },
    {
      name: task.source === "herdr" ? "Pane" : "Rex",
      value: [task.session, task.window, task.pane].filter(Boolean).join(" / "),
      multiline: true,
    },
    ...(age ? [{ name: "Updated", value: `${age} ago` }] : []),
    ...(duration ? [{ name: "Elapsed", value: duration }] : []),
    ...(message ? [{ name: "Message", value: message, multiline: true }] : []),
  ]
  let offset = 0
  for (const { name, value, multiline } of fields) {
    if (offset >= rows) break
    const line = `${label(name)}: ${value || "—"}`
    const lines = multiline ? wrap(plain(line), columns) : [line]
    for (const content of lines.slice(0, rows - offset)) {
      drawLine(frame, x, y + offset, columns, content)
      offset++
    }
  }
}

function drawQuitDialog(frame: Frame, choice: "cancel" | "quit"): void {
  const bounds = center(frame.rect, 28, 3)
  paint(frame, bounds)
  const content =
    bounds.rows >= 3 && bounds.columns >= 18
      ? drawBox(frame.cells, bounds, {
          title: "Quit Agent Board?",
          style: frame.styles.style(frame.theme.border),
          titleStyle: frame.styles.style(frame.theme.heading),
        })
      : bounds
  const choices = choice === "cancel" ? "[Cancel]   Quit " : " Cancel   [Quit]"
  const padding = Math.max(0, Math.floor((content.columns - widthOf(choices)) / 2))
  drawLine(frame, content.x + padding, content.y, content.columns - padding, choices, frame.theme.heading)
}

function inboxStatusText(entry: InboxEntry, config: Readonly<DashboardConfig>): string {
  return statusText(entry.state ?? entry.reason, config)
}

function drawInboxDetails(
  frame: Frame,
  bounds: { x: number; y: number; columns: number; rows: number },
  entry: InboxEntry | undefined,
  entries: readonly InboxEntry[],
  config: Readonly<DashboardConfig>,
  now: number,
): void {
  const label = (name: string) => applyCase(name, config.labelCase)
  const { x, y, columns, rows } = inset(
    drawBox(frame.cells, bounds, {
      title: label("More"),
      style: frame.styles.style(frame.theme.muted),
      titleStyle: frame.styles.style(withFont(frame.theme.heading, config.headingStyle)),
    }),
    [0, 1],
  )
  if (columns <= 0 || rows <= 0) return
  if (!entry) {
    drawLine(frame, x, y, columns, "No message selected", frame.theme.muted)
    return
  }
  const age = elapsedText(entry.createdAt, now)
  const status =
    entry.previousState && entry.state && entry.previousState !== entry.state
      ? applyCase(`${entry.previousState} → ${entry.state}`, config.labelCase)
      : statusText(entry.state ?? entry.reason, config)
  const fields = [
    { name: "Task", value: entry.title },
    { name: "Priority", value: `${label(entry.priority)} · ${label(entry.reason)}` },
    { name: "Status", value: status },
    ...(entry.session ? [{ name: "Session", value: entry.session, multiline: true }] : []),
    { name: "Source", value: sourceText(entry), multiline: true },
    ...(entry.agent ? [{ name: "Agent", value: entry.agent, multiline: true }] : []),
    { name: "Time", value: `${formatClock(entry.createdAt, true)}${age ? ` (${age} ago)` : ""}` },
    { name: "Message", value: entry.message, multiline: true },
  ]
  let offset = 0
  for (const { name, value, multiline } of fields) {
    if (offset >= rows) break
    const line = `${label(name)}: ${value || "—"}`
    const lines = multiline ? wrap(plain(line), columns) : [line]
    for (const content of lines.slice(0, rows - offset)) {
      drawLine(frame, x, y + offset, columns, content)
      offset++
    }
  }
  const flow = entry.taskId ? entries.filter(item => item.taskId === entry.taskId) : []
  if (flow.length > 1 && offset + 3 <= rows) {
    offset++
    drawLine(frame, x, y + offset, columns, `${label("Flow")}:`, frame.theme.muted)
    offset++
    for (const item of flow.slice(0, Math.min(5, rows - offset))) {
      const marker = item.id === entry.id ? "▸" : " "
      const transition =
        item.previousState && item.state && item.previousState !== item.state
          ? `${item.previousState}→${item.state}`
          : (item.state ?? item.reason)
      const line = `${marker} ${formatClock(item.createdAt, true)} ${applyCase(transition, config.labelCase)} ${item.message}`
      drawLine(frame, x, y + offset, columns, line, item.id === entry.id ? frame.theme.primary : frame.theme.muted)
      offset++
    }
  }
}

export function createDashboard(options: DashboardOptions) {
  const config = options.config ?? defaultConfig
  const agentIcon = agentIconLookup(config.agentIcons)
  const configuredColumns = config.columns.filter(column => !column.hidden)
  const sourceColumn = configuredColumns.find(column => column.id === "source")
  const hostAliases = new Map<number, Map<string, string>>()
  let hostLabels = new Set<string>()
  let preferredHostWidth = 1
  let rows: Row[] = []
  let matchingRows: Row[] = []
  let inboxEntries: InboxEntry[] = []
  let matchingInbox: InboxEntry[] = []
  const knownInboxIds = new Set<string>()
  const lastNotifiedAt = new Map<string, number>()
  let inboxInitialized = false
  let viewMode: ViewMode = "tasks"
  let inboxTaskFilter: string | undefined
  let inboxVisibility: InboxVisibility = "all"
  let selectedInboxId: string | undefined
  let inboxScroll = 0
  let toast: { entry: InboxEntry; expiresAt: number } | undefined
  const pinnedIds = new Set<string>()
  let counts = new Map<TaskState, number>()
  let selectedId: string | undefined
  let scroll = 0
  let filter: Filter
  let update: BoardUpdate<BoardTask> | undefined
  let error = ""
  let opening = false
  let detailsOpen = false
  let quitChoice: "cancel" | "quit" | undefined
  let query = ""
  let queryBeforeEditing: string | undefined

  function aliasesFor(width: number) {
    const limit = Math.min(width, hostAliasWidth)
    let aliases = hostAliases.get(limit)
    if (!aliases) {
      aliases = generateHostAliases(hostLabels, config.hostAliases, limit)
      hostAliases.set(limit, aliases)
    }
    return aliases
  }

  function drawAgent(
    frame: Frame,
    x: number,
    y: number,
    width: number,
    task: BoardTask,
    style: StyleInput,
    selected: boolean,
  ): void {
    const app = task.agent?.trim()
    if (!app || width === 0) return
    const icon = config.showIcons ? agentIcon(app, frame.graphics, selected) : undefined
    if (!icon?.image) {
      drawLine(frame, x, y, width, config.showIcons && !icon ? "⁕" : agentLabel(app), style)
      return
    }
    drawImage(frame, { x, y, columns: width, rows: 1 }, icon.image)
    if (style.bg === undefined || style.bg === "default") return
    // Kitty placeholders carry the image ID in their foreground color.
    const foreground = `#${icon.image.id.toString(16).padStart(6, "0")}` as const
    const iconStyle = frame.styles.style({ fg: foreground, bg: style.bg })
    const start = y * frame.cells.columns + x
    frame.cells.styles.fill(iconStyle, start, start + width)
  }

  function sourceStates() {
    const snapshot = update?.snapshot
    return snapshot?.source?.states ?? snapshot?.sources?.flatMap(source => source.states) ?? rexStates
  }

  function availableFilters(): Filter[] {
    return [undefined, ...new Set([...sourceStates().map(state => state.id), ...rows.map(row => row.task.state)])]
  }

  function shortcutFor(state: Filter): string | undefined {
    if (state === undefined) return "a"
    return sourceStates().find(item => item.id === state)?.shortcut
  }

  function visibleRows(): Row[] {
    const matches = matchingRows.filter(
      row => !pinnedIds.has(row.task.id) && (filter === undefined || row.task.state === filter),
    )
    return pinnedIds.size ? [...rows.filter(row => pinnedIds.has(row.task.id)), ...matches] : matches
  }

  function selectRow(row: Row | undefined) {
    selectedId = row?.task.id
    if (row) row.unread = false
  }

  function keepSelection(visible: Row[]) {
    selectRow(visible.find(row => row.task.id === selectedId) ?? visible[0])
  }

  function inboxFilterKey(entry: InboxEntry): string {
    return entry.taskId ?? `title:${entry.title}`
  }

  function availableInboxTasks(): (string | undefined)[] {
    const keys: string[] = []
    const seen = new Set<string>()
    for (const entry of inboxEntries) {
      const key = inboxFilterKey(entry)
      if (!seen.has(key)) {
        seen.add(key)
        keys.push(key)
      }
    }
    return [undefined, ...keys]
  }

  function inboxTaskLabel(key: string | undefined): string | undefined {
    if (!key) return undefined
    const entry = inboxEntries.find(item => inboxFilterKey(item) === key)
    if (entry) return plain(entry.title).trim()
    const task = rows.find(row => row.task.id === key)?.task.title
    return task ? plain(task).trim() : undefined
  }

  function visibleInboxEntries(): InboxEntry[] {
    return matchingInbox.filter(entry => {
      if (inboxTaskFilter !== undefined && inboxFilterKey(entry) !== inboxTaskFilter) return false
      if (inboxVisibility === "unread") return !entry.read
      if (inboxVisibility === "important") return entry.priority === "high" || entry.priority === "normal"
      return true
    })
  }

  function keepInboxSelection(visible: readonly InboxEntry[]) {
    selectedInboxId = visible.find(entry => entry.id === selectedInboxId)?.id ?? visible[0]?.id
  }

  function openSessionInbox(): boolean {
    const row = visibleRows().find(item => item.task.id === selectedId)
    if (!row) return false
    viewMode = "inbox"
    toast = undefined
    inboxTaskFilter = row.task.id
    keepInboxSelection(visibleInboxEntries())
    error = ""
    return true
  }

  function runInboxAction(action: Promise<void> | undefined): void {
    if (!action) return
    void action
      .catch((cause: Error) => {
        error = cause.message
      })
      .finally(() => options.redraw())
  }

  function setInboxReadLocal(input: InboxReadInput): void {
    const targetRead = input.read ?? true
    const ids = input.ids ? new Set(input.ids) : undefined
    inboxEntries = inboxEntries.map(entry => {
      if (input.session !== undefined && entry.session !== input.session) return entry
      const matched = ids ? ids.has(entry.id) : Boolean(input.all)
      return matched ? { ...entry, read: targetRead } : entry
    })
    applyQuery(query)
  }

  function dismissInboxLocal(input: InboxDismissInput): void {
    const ids = input.ids ? new Set(input.ids) : undefined
    inboxEntries = inboxEntries.filter(entry => {
      if (input.session !== undefined && entry.session !== input.session) return true
      if (input.all) return false
      if (ids?.has(entry.id)) return false
      if (input.readOnly && entry.read) return false
      return true
    })
    applyQuery(query)
  }

  function applyQuery(value: string): void {
    query = value
    if (!availableFilters().includes(filter)) filter = undefined
    if (
      inboxTaskFilter !== undefined &&
      !availableInboxTasks().includes(inboxTaskFilter) &&
      !rows.some(row => row.task.id === inboxTaskFilter)
    ) {
      inboxTaskFilter = undefined
    }
    const terms = searchText(value).trim().split(/\s+/).filter(Boolean)
    const aliases = aliasesFor(hostAliasWidth)
    matchingRows =
      terms.length === 0
        ? rows
        : rows.filter(row => {
            const { task } = row
            const host = sourceText(task)
            const fields = [
              task.title,
              task.state,
              task.agent,
              task.session,
              host,
              aliases.get(plain(host).trim()),
              messageText(row, config),
            ].map(field => searchText(field ?? ""))
            return terms.every(term => fields.some(field => containsSubsequence(field, term)))
          })
    matchingInbox =
      terms.length === 0
        ? inboxEntries
        : inboxEntries.filter(entry => {
            const host = sourceText(entry)
            const fields = [
              entry.title,
              entry.message,
              entry.session,
              entry.agent,
              entry.state,
              entry.previousState,
              entry.reason,
              entry.priority,
              host,
              aliases.get(plain(host).trim()),
            ].map(field => searchText(field ?? ""))
            return terms.every(term => fields.some(field => containsSubsequence(field, term)))
          })
    counts = new Map()
    for (const {
      task: { state },
    } of matchingRows) {
      counts.set(state, (counts.get(state) ?? 0) + 1)
    }
    keepSelection(visibleRows())
    keepInboxSelection(visibleInboxEntries())
  }

  function selectFilter(next: Filter): void {
    filter = next
    keepSelection(visibleRows())
    error = ""
  }

  const view: AppOptions["view"] = frame => {
    const now = Date.now()
    const hasAge = rows.some(row => row.task.updatedAt)
    const filters = availableFilters()
    const statusWidth = filters.reduce(
      (width, state) => (state === undefined ? width : Math.max(width, widthOf(plain(statusText(state, config))))),
      0,
    )
    const { columns, rows: screenRows } = frame.rect
    const left = Math.min(config.marginX, Math.max(0, Math.floor((columns - 12) / 2)))
    const top = Math.min(config.marginY, Math.max(0, Math.floor((screenRows - 7) / 2)))
    const width = columns - left * 2
    const height = screenRows - top * 2
    const heading = withFont(frame.theme.heading, config.headingStyle)
    const selectedStyle = selectedRowStyle(frame.theme.highlight, config.selectedStyle)
    const changedStyle = withFont(frame.theme.primary, config.rowStyle)
    const rowStyle = withFont({}, config.rowStyle)
    const label = (value: string) => applyCase(value, config.labelCase)
    const draw = (y: number, value: string, style: Parameters<typeof text>[4]) =>
      drawLine(frame, left, top + y, width, value, style)
    const hosts = update?.snapshot?.hosts
    const count = hosts?.length ? ` · ${hosts.filter(host => host.state === "live").length}/${hosts.length} hosts` : ""
    const taskCount = `${rows.length} task${rows.length === 1 ? "" : "s"}`
    const visibleInbox = visibleInboxEntries()
    const filteredTitle = inboxTaskLabel(inboxTaskFilter)
    const inboxSummary = `${filteredTitle ? truncate(filteredTitle, 24) : "all sessions"}${
      inboxVisibility === "all" ? "" : ` · ${inboxVisibility}`
    } · ${visibleInbox.length} msg${visibleInbox.length === 1 ? "" : "s"}`
    const connection =
      update?.state === "live"
        ? viewMode === "inbox"
          ? inboxSummary
          : taskCount + count
        : update?.state === "reconnecting"
          ? label("Reconnecting")
          : label("Connecting…")
    const unreadInboxCount = inboxEntries.filter(entry => !entry.read).length
    const hasUrgentUnread = inboxEntries.some(entry => !entry.read && entry.priority === "high")
    const inboxName = plain(label("inbox"))
    const inboxRaw = `${inboxName}(${unreadInboxCount}${hasUrgentUnread ? "!" : ""})`
    const inboxActive = viewMode === "inbox"
    const inboxShortcutOffset = inboxName.toLowerCase().indexOf("x")
    type HeaderItem = {
      kind: "task" | "separator" | "inbox"
      active: boolean
      value: string
      shortcutIndex: number
    }
    const headerItems: HeaderItem[] = [
      {
        kind: "inbox",
        active: inboxActive,
        value: inboxActive ? `[${inboxRaw}]` : inboxRaw,
        shortcutIndex: inboxActive && inboxShortcutOffset >= 0 ? inboxShortcutOffset + 1 : inboxShortcutOffset,
      },
      { kind: "separator", active: false, value: "|", shortcutIndex: -1 },
      ...filters.map(option => {
        const name = plain(label(option ?? "all"))
        const shortcut = shortcutFor(option)
        const active = viewMode === "tasks" && option === filter
        const shortcutIndex = shortcut ? name.toLowerCase().indexOf(shortcut) : -1
        const value = `${name}(${option === undefined ? matchingRows.length : (counts.get(option) ?? 0)})`
        return {
          kind: "task" as const,
          active,
          value: active ? `[${value}]` : value,
          shortcutIndex: active && shortcutIndex >= 0 ? shortcutIndex + 1 : shortcutIndex,
        }
      }),
    ]
    const tabSpan = (items: readonly HeaderItem[], gap: number) =>
      widthOf(items.map(tab => tab.value).join(" ".repeat(gap)))
    const tabGap = tabSpan(headerItems, 2) + widthOf(connection) + 3 <= width ? 2 : 1
    const summaryWidth = Math.min(widthOf(connection), Math.max(0, width - widthOf(headerItems[0].value) - 3))
    let tabSpace = width - (summaryWidth ? summaryWidth + 3 : 0)
    let tabRow = 0
    let x = 0
    for (const tab of headerItems) {
      const span = widthOf(tab.value)
      if (x > 0 && x + span > tabSpace) {
        tabRow++
        tabSpace = width
        x = 0
      }
      if (tabRow >= Math.max(1, height - 1)) break
      const value = truncate(tab.value, tabSpace - x)
      const style =
        tab.kind === "separator"
          ? frame.theme.muted
          : tab.active
            ? withFont(frame.theme.highlight, config.headingStyle)
            : tab.kind === "inbox" && hasUrgentUnread
              ? withFont(frame.theme.destructive, config.headingStyle)
              : tab.kind === "inbox" && unreadInboxCount > 0
                ? withFont(frame.theme.primary, config.headingStyle)
                : heading
      text(frame, left + x, top + tabRow, value, style)
      const shortcut = value[tab.shortcutIndex]
      if (shortcut && shortcut === tab.value[tab.shortcutIndex]) {
        const shortcutX = left + x + widthOf(value.slice(0, tab.shortcutIndex))
        const shortcutStyle = style.underline ? { ...style, bold: true } : { ...style, underline: true }
        text(frame, shortcutX, top + tabRow, shortcut, shortcutStyle)
      }
      x += span + tabGap
    }
    drawLine(
      frame,
      left + width - summaryWidth,
      top,
      summaryWidth,
      connection,
      update?.state === "reconnecting" ? frame.theme.destructive : frame.theme.muted,
    )
    const tableTop = tabRow + 2
    if (height >= tableTop + 2) draw(tabRow + 1, "─".repeat(width), frame.theme.muted)

    const bodyHeight = Math.max(0, height - tableTop - 2)
    const rowGap = Math.min(config.rowGap, Math.max(0, bodyHeight - 1))
    const stride = rowGap + 1
    const listHeight = Math.floor((bodyHeight + rowGap) / stride)

    const detailsWidth = detailsOpen ? (width < 50 ? width : Math.min(48, Math.round(width * 0.4))) : 0
    const panelGap = detailsWidth > 0 && detailsWidth < width ? 2 : 0
    const tableWidth = width - detailsWidth - panelGap
    const tableContentWidth = Math.max(0, tableWidth - rowInset * 2)
    const useAgentGraphics = config.showIcons && frame.graphics
    const agentWidth =
      sourceColumn && !sourceColumn.agentHidden
        ? Math.min(useAgentGraphics ? 2 : 6, Math.max(0, tableContentWidth - 2))
        : 0
    const agentSpace = agentWidth ? agentWidth + 1 : 0
    const tableSelection: StyleInput =
      useAgentGraphics && agentWidth && selectedStyle.inverse
        ? { ...selectedStyle, inverse: false, fg: selectedStyle.bg ?? 0, bg: selectedStyle.fg ?? 7 }
        : selectedStyle

    if (viewMode === "tasks") {
      const visible = visibleRows()
      const selected = visible.findIndex(row => row.task.id === selectedId)
      const pinnedCount = pinnedIds.size
      const pinnedSlots = Math.min(pinnedCount, Math.max(0, listHeight - Number(visible.length > pinnedCount)))
      const scrollHeight = listHeight - pinnedSlots
      const scrollSelection = selected - pinnedSlots
      scroll = Math.min(scroll, Math.max(0, visible.length - listHeight))
      if (scrollSelection >= 0 && scrollSelection < scroll) scroll = scrollSelection
      if (scrollHeight > 0 && scrollSelection >= scroll + scrollHeight) scroll = scrollSelection - scrollHeight + 1
      const displayedRows = [
        ...visible.slice(0, pinnedSlots),
        ...visible.slice(pinnedSlots + scroll, listHeight + scroll),
      ]
      const visibleColumns = configuredColumns.filter(column => column.id !== "age" || hasAge)
      const statusColumn = visibleColumns.findIndex(column => column.id === "status")
      const messageColumn = visibleColumns.findIndex(column => column.id === "message")
      const { widths, gaps, spare } = tableLayout(
        visibleColumns,
        Math.max(0, tableContentWidth - agentSpace),
        config.columnGap,
        { status: statusWidth, task: 44, message: narrowWidths.message, source: preferredHostWidth, age: 4 },
      )
      const statusVisible = statusColumn >= 0 && widths[statusColumn] > 1
      const ageColumn = visibleColumns.findIndex(column => column.id === "age")
      const ageWidth = widths[ageColumn] ?? 0
      const ageOffset = ageColumn === visibleColumns.length - 1 ? spare : 0

      if (tableWidth > 0) {
        if (visible.length === 0 && update?.state === "live" && listHeight > 0) {
          const emptyText = query
            ? "No matching tasks"
            : filter === undefined
              ? "No tasks reported"
              : "No tasks in this filter"
          drawLine(frame, left, top + tableTop, tableWidth, emptyText, frame.theme.muted)
        }
        displayedRows.forEach((item, index) => {
          const isSelected = item.task.id === selectedId
          const isPinned = pinnedIds.has(item.task.id)
          const style = isSelected ? tableSelection : item.unread ? changedStyle : rowStyle
          const metadataStyle = { ...style, dim: true }
          const y = tableTop + index * stride
          if (isSelected) {
            paint(frame, { x: left, y: top + y, columns: tableWidth, rows: 1 }, style)
          }
          if (isPinned) drawLine(frame, left, top + y, tableWidth, "*", style)
          const { task } = item
          const cells: Record<Exclude<ColumnId, "source" | "age">, string> = {
            status: statusText(task.state, config, statusVisible && !item.reconnecting ? frame : undefined),
            task: task.title,
            message: messageText(item, config, widths[messageColumn]),
          }
          const age = truncate(elapsedText(task.updatedAt, now) ?? "", ageWidth)
          const agePadding = age ? ageWidth - widthOf(age) : 0
          drawAgent(frame, left + rowInset, top + y, agentWidth, task, metadataStyle, isSelected)
          let colX = left + rowInset + agentSpace
          visibleColumns.forEach(({ id }, column) => {
            const colWidth = widths[column]
            if (colWidth > 0) {
              if (id === "source") {
                const nextToAge = column + 1 === ageColumn && ageWidth > 0
                const offset = nextToAge ? ageOffset : 0
                const host = plain(sourceText(task)).trim()
                drawLine(frame, colX + offset, top + y, colWidth, aliasesFor(colWidth).get(host) ?? "", metadataStyle)
              } else if (id === "age") {
                drawLine(frame, colX + ageOffset + agePadding, top + y, ageWidth, age, metadataStyle)
              } else drawLine(frame, colX, top + y, colWidth, cells[id], style)
            }
            colX += colWidth + (gaps[column] ?? 0)
          })
        })
      }

      if (detailsOpen) {
        const panelHeight = Math.max(0, height - tableTop - 2)
        drawDetails(
          frame,
          { x: left + width - detailsWidth, y: top + tableTop, columns: detailsWidth, rows: panelHeight },
          visible[selected],
          config,
          now,
        )
      }
    } else {
      const selected = visibleInbox.findIndex(entry => entry.id === selectedInboxId)
      inboxScroll = Math.min(inboxScroll, Math.max(0, visibleInbox.length - listHeight))
      if (selected >= 0 && selected < inboxScroll) inboxScroll = selected
      if (listHeight > 0 && selected >= inboxScroll + listHeight) inboxScroll = selected - listHeight + 1
      const displayedInbox = visibleInbox.slice(inboxScroll, inboxScroll + listHeight)
      const visibleColumns = configuredColumns
      const ageColumn = visibleColumns.findIndex(column => column.id === "age")
      const { widths, gaps, spare } = tableLayout(
        visibleColumns,
        Math.max(0, tableContentWidth - agentSpace),
        config.columnGap,
        { status: statusWidth, task: 44, message: narrowWidths.message, source: preferredHostWidth, age: 8 },
      )
      const ageWidth = widths[ageColumn] ?? 0
      const ageOffset = ageColumn === visibleColumns.length - 1 ? spare : 0
      if (tableWidth > 0) {
        if (visibleInbox.length === 0 && listHeight > 0) {
          const emptyText = query
            ? "No matching messages"
            : filteredTitle
              ? `No messages for ${filteredTitle}`
              : inboxVisibility !== "all"
                ? `No ${inboxVisibility} messages`
                : "No inbox messages yet"
          drawLine(frame, left, top + tableTop, tableWidth, emptyText, frame.theme.muted)
        }
        displayedInbox.forEach((entry, index) => {
          const isSelected = entry.id === selectedInboxId
          const unreadStyle =
            entry.priority === "high"
              ? withFont(frame.theme.destructive, config.rowStyle)
              : entry.priority === "normal"
                ? changedStyle
                : rowStyle
          const style = isSelected ? tableSelection : entry.read ? { ...rowStyle, dim: true } : unreadStyle
          const metadataStyle = { ...style, dim: true }
          const y = tableTop + index * stride
          if (isSelected) {
            paint(frame, { x: left, y: top + y, columns: tableWidth, rows: 1 }, style)
          }
          if (!entry.read) {
            const marker = entry.priority === "high" ? "!" : "●"
            drawLine(frame, left, top + y, 1, marker, style)
          }
          const cells: Record<Exclude<ColumnId, "source" | "age">, string> = {
            status: inboxStatusText(entry, config),
            task: entry.title,
            message: entry.message,
          }
          const clock = truncate(formatClock(entry.createdAt, true), ageWidth)
          const clockPadding = clock ? ageWidth - widthOf(clock) : 0
          drawAgent(
            frame,
            left + rowInset,
            top + y,
            agentWidth,
            { ...entry, reconnecting: false, state: entry.state ?? "" },
            metadataStyle,
            isSelected,
          )
          let colX = left + rowInset + agentSpace
          visibleColumns.forEach(({ id }, column) => {
            const colWidth = widths[column]
            if (colWidth > 0) {
              if (id === "source") {
                const nextToAge = column + 1 === ageColumn && ageWidth > 0
                const offset = nextToAge ? ageOffset : 0
                const host = plain(sourceText(entry)).trim()
                drawLine(frame, colX + offset, top + y, colWidth, aliasesFor(colWidth).get(host) ?? "", metadataStyle)
              } else if (id === "age") {
                drawLine(frame, colX + ageOffset + clockPadding, top + y, ageWidth, clock, metadataStyle)
              } else {
                drawLine(frame, colX, top + y, colWidth, cells[id], style)
              }
            }
            colX += colWidth + (gaps[column] ?? 0)
          })
        })
      }

      if (detailsOpen) {
        const panelHeight = Math.max(0, height - tableTop - 2)
        drawInboxDetails(
          frame,
          { x: left + width - detailsWidth, y: top + tableTop, columns: detailsWidth, rows: panelHeight },
          visibleInbox[selected],
          inboxEntries,
          config,
          now,
        )
      }
    }

    const offline = hosts?.find(host => host.state === "reconnecting")
    const offlineSource = update?.snapshot?.sources?.find(source => source.state === "reconnecting")
    const sourceError = offlineSource && `${offlineSource.label} reconnecting · ${offlineSource.error}`
    const hostError =
      (update?.state === "reconnecting" && `${label("Reconnecting")} · ${update.error}`) ||
      sourceError ||
      update?.snapshot?.hostDiscoveryError ||
      (offline && `${offline.label} reconnecting · ${offline.error}`)
    const activeToast = viewMode === "tasks" && toast && toast.expiresAt > now ? toast : undefined
    const toastMessage = activeToast
      ? `${activeToast.entry.priority === "high" ? "!" : "●"} [${activeToast.entry.state ?? activeToast.entry.reason}] ${activeToast.entry.title} · ${activeToast.entry.message} (x Inbox)`
      : ""
    const noticeText = error || (opening ? "Opening tab…" : hostError || toastMessage)
    const noticeStyle =
      error || opening || hostError || activeToast?.entry.priority === "high"
        ? frame.theme.destructive
        : frame.theme.primary
    draw(height - 2, noticeText, noticeStyle)
    if (queryBeforeEditing !== undefined && width > 1) {
      const y = top + height - 1
      draw(height - 1, "/", heading)
      Input.Root(
        frame,
        {
          id: "task-search",
          label: viewMode === "inbox" ? "Search inbox" : "Search tasks",
          value: query,
          onValueChange: value => applyQuery(plain(value)),
          onSubmit: () => {
            queryBeforeEditing = undefined
          },
        },
        root => Input.Field(root, { x: left + 1, y, columns: width - 1, rows: 1 }),
      )
    } else if (quitChoice) {
      draw(height - 1, "←→/hl/Tab Select  Enter Confirm  Esc Cancel", frame.theme.muted)
      drawQuitDialog(frame, quitChoice)
    } else if (viewMode === "inbox") {
      const moreShortcut = detailsOpen ? "m/Esc Close More" : "m More"
      const sessionHint = filteredTitle ? `s Session(${truncate(filteredTitle, 14)})` : "s Session"
      const focusHint = inboxTaskFilter ? "f All" : "f Only"
      draw(
        height - 1,
        `Search /${query}  Tab/hl Filter  ${sessionHint}  ${focusHint}  v ${inboxVisibility}  u Read  Bksp/⇧Bksp Clear  Enter Open  ${moreShortcut}  q Quit`,
        frame.theme.muted,
      )
    } else {
      const moreShortcut = detailsOpen ? "m/Esc Close More" : "m More"
      const hints = [
        `Search /${query}`,
        "Tab/hl Filter",
        "x Inbox",
        "↑↓/jk",
        "p Pin",
        "Enter Open",
        moreShortcut,
        "q Quit",
      ]
      const sessionHint = "Shift+Enter Session"
      if (width >= widthOf(hints.join("  ")) + widthOf(sessionHint) + 2) hints.splice(3, 0, sessionHint)
      draw(height - 1, hints.join("  "), frame.theme.muted)
    }
  }

  const keys: NonNullable<AppOptions["keys"]> = key => {
    const direction = key.ctrl || key.alt || key.shift ? undefined : (vimDirections.get(key.base) ?? key.name)
    if (quitChoice) {
      if (key.event !== "press") return true
      if (matchesShortcut(key, "escape")) quitChoice = undefined
      else if (matchesShortcut(key, "enter")) {
        const confirmed = quitChoice === "quit"
        quitChoice = undefined
        if (confirmed) options.quit()
      } else if (direction === "left") quitChoice = "cancel"
      else if (direction === "right") quitChoice = "quit"
      else if (matchesShortcut(key, "tab") || matchesShortcut(key, "shift+tab")) {
        quitChoice = quitChoice === "cancel" ? "quit" : "cancel"
      }
      return !matchesShortcut(key, "ctrl+c") && !matchesShortcut(key, "ctrl+z")
    }
    if (queryBeforeEditing !== undefined) {
      if (matchesShortcut(key, "escape")) {
        applyQuery(queryBeforeEditing)
        queryBeforeEditing = undefined
      } else if (matchesShortcut(key, "enter")) {
        queryBeforeEditing = undefined
      }
      return !matchesShortcut(key, "ctrl+c")
    }
    if (key.event === "press" && key.name === "char" && key.text === "/" && !key.ctrl && !key.alt) {
      queryBeforeEditing = query
      return true
    }
    if (matchesCommandKey(key, "q")) {
      quitChoice = "quit"
      return true
    }
    if (matchesCommandKey(key, "x")) {
      viewMode = viewMode === "inbox" ? "tasks" : "inbox"
      if (viewMode === "inbox") {
        toast = undefined
        keepInboxSelection(visibleInboxEntries())
      } else {
        keepSelection(visibleRows())
      }
      error = ""
      return true
    }
    if (matchesCommandKey(key, "m") || (key.event === "press" && detailsOpen && matchesShortcut(key, "escape"))) {
      detailsOpen = !detailsOpen
      return true
    }

    const back = matchesShortcut(key, "shift+tab") || direction === "left"
    if (back || matchesShortcut(key, "tab") || direction === "right") {
      const filters = availableFilters()
      const total = filters.length + 1
      const currentIndex = viewMode === "inbox" ? 0 : filters.indexOf(filter) + 1
      const nextIndex = (currentIndex + (back ? -1 : 1) + total) % total
      if (nextIndex === 0) {
        viewMode = "inbox"
        toast = undefined
        keepInboxSelection(visibleInboxEntries())
        error = ""
      } else {
        viewMode = "tasks"
        selectFilter(filters[nextIndex - 1])
      }
      return true
    }

    if (viewMode === "tasks" && isSessionInboxKey(key)) return openSessionInbox()

    if (viewMode === "inbox") {
      if (key.event === "press" && matchesShortcut(key, "escape")) {
        if (inboxTaskFilter !== undefined) {
          inboxTaskFilter = undefined
          keepInboxSelection(visibleInboxEntries())
          error = ""
          return true
        }
        viewMode = "tasks"
        keepSelection(visibleRows())
        error = ""
        return true
      }
      const visible = visibleInboxEntries()
      const index = visible.findIndex(entry => entry.id === selectedInboxId)
      const selectedEntry = visible[index]
      if (key.event === "press" && key.alone && matchesShortcut(key, "s")) {
        const taskKeys = availableInboxTasks()
        const currentIndex = taskKeys.indexOf(inboxTaskFilter)
        inboxTaskFilter = taskKeys[(currentIndex + 1) % taskKeys.length]
        keepInboxSelection(visibleInboxEntries())
        error = ""
        return true
      }
      if (key.event === "press" && key.alone && matchesShortcut(key, "f")) {
        if (selectedEntry) {
          const targetKey = inboxFilterKey(selectedEntry)
          inboxTaskFilter = inboxTaskFilter === targetKey ? undefined : targetKey
          keepInboxSelection(visibleInboxEntries())
          error = ""
        }
        return true
      }
      if (key.event === "press" && key.alone && matchesShortcut(key, "v")) {
        const nextIndex = (inboxVisibilities.indexOf(inboxVisibility) + 1) % inboxVisibilities.length
        inboxVisibility = inboxVisibilities[nextIndex]
        keepInboxSelection(visibleInboxEntries())
        error = ""
        return true
      }
      if (key.event === "press" && key.alone && matchesShortcut(key, "u")) {
        if (selectedEntry) {
          const input: InboxReadInput = { ids: [selectedEntry.id], read: !selectedEntry.read }
          setInboxReadLocal(input)
          runInboxAction(options.markInboxRead?.(input))
        }
        return true
      }
      if (key.event === "press" && key.alone && key.name === "char" && key.text === "U" && !key.ctrl && !key.alt) {
        const ids = visible.filter(entry => !entry.read).map(entry => entry.id)
        const input: InboxReadInput =
          inboxTaskFilter !== undefined || query || inboxVisibility !== "all"
            ? { ids, read: true }
            : { all: true, read: true }
        if (input.all || ids.length > 0) {
          setInboxReadLocal(input)
          runInboxAction(options.markInboxRead?.(input))
        }
        return true
      }
      if (key.event === "press" && (matchesShortcut(key, "shift+backspace") || matchesShortcut(key, "shift+delete"))) {
        const filtered = inboxTaskFilter !== undefined || Boolean(query) || inboxVisibility !== "all"
        const ids = visible.map(entry => entry.id)
        const input: InboxDismissInput = filtered ? { ids } : { all: true }
        if (input.all || ids.length > 0) {
          dismissInboxLocal(input)
          runInboxAction(options.dismissInbox?.(input))
        }
        return true
      }
      if (key.event === "press" && (matchesShortcut(key, "backspace") || matchesShortcut(key, "delete"))) {
        if (selectedEntry) {
          const input: InboxDismissInput = { ids: [selectedEntry.id] }
          dismissInboxLocal(input)
          runInboxAction(options.dismissInbox?.(input))
        }
        return true
      }
      if (key.event === "press" && key.alone && key.name === "char" && key.text === "C" && !key.ctrl && !key.alt) {
        const ids = visible.filter(entry => entry.read).map(entry => entry.id)
        const input: InboxDismissInput =
          inboxTaskFilter !== undefined || query || inboxVisibility !== "all" ? { ids } : { readOnly: true }
        if (input.readOnly || ids.length > 0) {
          dismissInboxLocal(input)
          runInboxAction(options.dismissInbox?.(input))
        }
        return true
      }
      if (key.event === "press" && key.alone && key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
        for (const state of availableFilters()) {
          if (key.base === shortcutFor(state)) {
            viewMode = "tasks"
            selectFilter(state)
            return true
          }
        }
      }
      if (direction === "up" || direction === "down") {
        const step = direction === "up" ? -1 : 1
        const next = Math.min(visible.length - 1, Math.max(0, index + step))
        selectedInboxId = visible[next]?.id
        error = ""
        return true
      }
      if (matchesShortcut(key, "enter") && key.event === "press") {
        if (!selectedEntry) return true
        if (!selectedEntry.read) {
          const readInput: InboxReadInput = { ids: [selectedEntry.id], read: true }
          setInboxReadLocal(readInput)
          runInboxAction(options.markInboxRead?.(readInput))
        }
        if (!selectedEntry.taskId || selectedEntry.openable === false) {
          error = "This message has no open target"
          return true
        }
        if (!opening) {
          error = ""
          opening = true
          void options
            .open(selectedEntry.taskId)
            .catch((cause: Error) => {
              error = `${cause.message} · ${pathOf({ ...selectedEntry, id: selectedEntry.taskId ?? "", state: selectedEntry.state ?? "", reconnecting: false })}`
            })
            .finally(() => {
              opening = false
              options.redraw()
            })
        }
        return true
      }
      return false
    }

    if (key.event === "press" && key.alone && key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
      for (const state of availableFilters()) {
        if (key.base === shortcutFor(state)) {
          selectFilter(state)
          return true
        }
      }
    }
    const visible = visibleRows()
    const index = visible.findIndex(row => row.task.id === selectedId)
    if (key.event === "press" && key.alone && matchesShortcut(key, "p")) {
      if (selectedId !== undefined) {
        if (!pinnedIds.delete(selectedId)) pinnedIds.add(selectedId)
        keepSelection(visibleRows())
      }
      return true
    }
    if (direction === "up" || direction === "down") {
      const step = direction === "up" ? -1 : 1
      const next = Math.min(visible.length - 1, Math.max(0, index + step))
      selectRow(visible[next])
      error = ""
      return true
    }
    if (matchesShortcut(key, "enter") && key.event === "press") {
      const row = visible[index]
      if (row?.task.openable === false) {
        error = "This task has no open target"
        return true
      }
      if (row && !opening) {
        error = ""
        opening = true
        void options
          .open(row.task.id)
          .catch((cause: Error) => {
            error = `${cause.message} · ${pathOf(row.task)}`
          })
          .finally(() => {
            opening = false
            options.redraw()
          })
      }
      return true
    }
    return false
  }

  return {
    view,
    keys,
    setCurrentSession(_session: string | undefined) {
      options.redraw()
    },
    update(next: BoardUpdate<BoardTask>) {
      const previous = new Map(rows.map(row => [row.task.id, row]))
      const hadSnapshot = Boolean(update?.snapshot)
      update = next
      const snapshot = next.snapshot
      if (snapshot) {
        const changedOwners = new Set(next.state === "live" ? next.ownerChangedIds : [])
        rows = snapshot.tasks
          .map(task => {
            const old = previous.get(task.id)
            const ownerChanged = changedOwners.has(task.id)
            return {
              task: task.source || !snapshot.source ? task : { ...task, source: snapshot.source.id },
              unread: Boolean(old?.unread) || ownerChanged || (hadSnapshot && statusChanged(old, task)),
              ownerChanged,
              reconnecting: task.reconnecting || next.state === "reconnecting",
            }
          })
          .sort((a, b) => priority(a.task.state) - priority(b.task.state))
        if (snapshot.inbox !== undefined) {
          inboxEntries = [...snapshot.inbox]
          if (!inboxInitialized) {
            inboxInitialized = true
            for (const entry of inboxEntries) knownInboxIds.add(entry.id)
          } else {
            const arrived = inboxEntries.filter(entry => !knownInboxIds.has(entry.id)).reverse()
            const now = Date.now()
            for (const entry of arrived) {
              knownInboxIds.add(entry.id)
              if (entry.read || !shouldNotify(entry.priority, config.notifications.minPriority)) continue
              toast = { entry, expiresAt: now + toastDurationMs }
              const cooldownKey = entry.taskId ?? entry.title
              const last = lastNotifiedAt.get(cooldownKey) ?? Number.NEGATIVE_INFINITY
              if (now - last >= notificationCooldownMs) {
                lastNotifiedAt.set(cooldownKey, now)
                options.notify?.(entry)
              }
            }
          }
        }
        const source = snapshot.source?.id ?? (snapshot.sources?.length === 1 ? snapshot.sources[0].id : undefined)
        hostLabels = new Set([
          ...(snapshot.hosts?.map(({ label }) => plain(sourceText({ host: label, source })).trim()) ?? []),
          ...rows.map(row => plain(sourceText(row.task)).trim()),
          ...inboxEntries.map(entry => plain(sourceText(entry)).trim()),
        ])
        hostAliases.clear()
        preferredHostWidth = 1
        for (const alias of aliasesFor(hostAliasWidth).values()) {
          preferredHostWidth = Math.max(preferredHostWidth, widthOf(alias))
        }
        const liveIds = new Set(rows.map(row => row.task.id))
        for (const id of pinnedIds) {
          if (!liveIds.has(id)) pinnedIds.delete(id)
        }
        applyQuery(query)
      }
      options.redraw()
    },
  }
}
