import type { BoardSourceId, BoardTask, BoardUpdate } from "@agent-board/sdk"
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
import { defaultConfig, type ColumnId, type DashboardConfig, type FontStyle } from "./config.js"

interface DashboardOptions {
  config?: Readonly<DashboardConfig>
  aggregate?: { initialSource?: BoardSourceId }
  open: (taskId: string) => Promise<void>
  redraw: () => void
  quit: () => void
}

interface Row {
  task: BoardTask
  unread: boolean
  ownerChanged: boolean
  reconnecting: boolean
}

const rexStates = [
  { id: "idle", shortcut: "i" },
  { id: "working", shortcut: "w" },
  { id: "blocked", shortcut: "b" },
  { id: "done", shortcut: "d" },
  { id: "error", shortcut: "e" },
]
const groupShortcuts = new Map([
  ...rexStates.map(({ id, shortcut }) => [id, shortcut] as const),
  ["waiting", "t"],
  ["ready", "r"],
  ["canceled", "x"],
  ["unknown", "u"],
])
const vercelGroups = new Map([
  ["claimed", "working"],
  ["completed", "done"],
  ["failed", "error"],
])
const sourceLabels: Record<BoardSourceId, string> = { rex: "Rex", herdr: "Herdr", vercel: "Vercel" }

function groupState(state: string, source?: BoardSourceId): string {
  return source === "vercel" ? (vercelGroups.get(state) ?? state) : state
}

type TaskState = BoardTask["state"]
type Filter = TaskState | undefined

const columnLabels: Record<ColumnId, string> = {
  status: "Status",
  task: "Task",
  message: "Message",
  agent: "Agent",
  source: "Source",
  location: "Host",
}
const flexibleColumnWeights: Partial<Record<ColumnId, number>> = { task: 2, message: 3 }
const maxHostWidth = 20
const maxTaskReduction = 20
const minTaskWidth = 10
const workingIcons = ["○", "◎", "◉", "●"] as const
const workingIconStepMs = 250
const commandKeys = { m: "ᅳ", q: "ᄇ" } as const
const vimDirections = new Map([
  ["h", "left"],
  ["j", "down"],
  ["k", "up"],
  ["l", "right"],
])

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
  return [task.host, task.session, task.window, task.pane].filter(Boolean).join(" / ")
}

function hostOf(task: BoardTask): string {
  return task.host ?? "—"
}

function agentLabel(app: string | undefined, source?: BoardSourceId): string {
  if (app?.toLowerCase() === "claude-code") return "claude"
  return truncate(plain(app ?? (source === "vercel" ? "미지정" : "")), 6)
}

function plain(value: string): string {
  return value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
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

function messageText(row: Row, config: Readonly<DashboardConfig>): string {
  const task = row.task
  return [
    task.subtaskTitle !== task.message ? task.subtaskTitle : undefined,
    task.message,
    row.reconnecting ? applyCase("Reconnecting", config.labelCase) : undefined,
    row.ownerChanged ? applyCase("Owner changed", config.labelCase) : undefined,
    task.kind,
    task.progress === undefined ? undefined : `${task.progress}%`,
  ]
    .filter(Boolean)
    .join(" · ")
}

function cellsFor(row: Row, config: Readonly<DashboardConfig>, frame?: Frame): Record<ColumnId, string> {
  const { task } = row
  return {
    status: statusText(task.state, config, frame),
    task: task.title,
    message: messageText(row, config),
    agent: agentLabel(task.agent, task.source),
    source: task.source ? sourceLabels[task.source] : "",
    location: truncate(plain(hostOf(task)), maxHostWidth),
  }
}

function tableLayout(
  columns: readonly { width?: number; weight: number }[],
  availableWidth: number,
  gapPreference: number,
) {
  const gaps = Math.max(0, columns.length - 1)
  const minCellSpace = 36
  const gap = gaps ? Math.min(gapPreference, Math.max(0, Math.floor((availableWidth - minCellSpace) / gaps))) : 0
  const cellSpace = availableWidth - gap * gaps
  const minimumWidths = columns.map(column => Math.min(cellSpace, column.width ?? 1))
  const minimumTotal = minimumWidths.reduce((sum, width) => sum + width, 0)
  if (minimumTotal > cellSpace) {
    let minimumWidthSoFar = 0
    const widths = minimumWidths.map(width => {
      const start = Math.round((minimumWidthSoFar * cellSpace) / minimumTotal)
      minimumWidthSoFar += width
      return Math.round((minimumWidthSoFar * cellSpace) / minimumTotal) - start
    })
    return { widths, gap }
  }
  let remainingWidth = cellSpace - minimumTotal
  let remainingWeight = columns.reduce((sum, column) => sum + column.weight, 0)
  const widths = minimumWidths.map((width, index) => {
    const { weight } = columns[index]
    if (weight === 0) return width
    const extra = Math.round((remainingWidth * weight) / remainingWeight)
    remainingWidth -= extra
    remainingWeight -= weight
    return width + extra
  })
  return { widths, gap }
}

function drawDetails(
  frame: Frame,
  bounds: { x: number; y: number; columns: number; rows: number },
  row: Row | undefined,
  config: Readonly<DashboardConfig>,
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
  const fields = [
    { name: "Task", value: task.title },
    { name: "Status", value: statusText(task.state, config, rows > 1 && !row.reconnecting ? frame : undefined) },
    ...(task.source ? [{ name: "Source", value: sourceLabels[task.source] }] : []),
    { name: "Host", value: hostOf(task), multiline: true },
    { name: "Agent", value: task.agent ?? (task.source === "vercel" ? "미지정" : undefined), multiline: true },
    { name: "Owner", value: task.owner, multiline: true },
    {
      name: task.source === "herdr" ? "Pane" : "Rex",
      value: [task.session, task.window, task.pane].filter(Boolean).join(" / "),
      multiline: true,
    },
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

export function createDashboard(options: DashboardOptions) {
  const config = options.config ?? defaultConfig
  const agentIcon = agentIconLookup(config.agentIcons)
  let rows: Row[] = []
  let sourceRows: Row[] = []
  let matchingRows: Row[] = []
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
  let sourceFilter = options.aggregate?.initialSource
  let sourceChoice: number | undefined
  let query = ""
  let queryBeforeEditing: string | undefined

  function connections() {
    return update?.snapshot?.sources
  }

  function activeConnections() {
    return connections()?.filter(source => !sourceFilter || source.id === sourceFilter)
  }

  function sourceChoices() {
    return [{ id: undefined, label: "All sources" }, ...(connections() ?? [])]
  }

  function sourceStates() {
    const active = activeConnections()
    if (active) return active.flatMap(source => source.states)
    return update?.snapshot?.source?.states ?? (sourceFilter && sourceFilter !== "rex" ? [] : rexStates)
  }

  function filterState(task: BoardTask) {
    return options.aggregate ? groupState(task.state, task.source) : task.state
  }

  function availableFilters(): Filter[] {
    const active = activeConnections()
    const known = active
      ? active.flatMap(source => source.states.map(state => groupState(state.id, source.id)))
      : sourceStates().map(state => state.id)
    const states = new Set([...known, ...sourceRows.map(row => filterState(row.task))])
    if (!options.aggregate) return [undefined, ...states]
    return [undefined, ...[...groupShortcuts.keys()].filter(state => states.delete(state)), ...states]
  }

  function shortcutFor(state: Filter): string | undefined {
    if (state === undefined) return "a"
    return options.aggregate ? groupShortcuts.get(state) : sourceStates().find(item => item.id === state)?.shortcut
  }

  function visibleRows(): Row[] {
    const matches = matchingRows.filter(
      row => !pinnedIds.has(row.task.id) && (filter === undefined || filterState(row.task) === filter),
    )
    return pinnedIds.size ? [...sourceRows.filter(row => pinnedIds.has(row.task.id)), ...matches] : matches
  }

  function selectRow(row: Row | undefined) {
    selectedId = row?.task.id
    if (row) row.unread = false
  }

  function keepSelection(visible: Row[]) {
    selectRow(visible.find(row => row.task.id === selectedId) ?? visible[0])
  }

  function applyQuery(value: string): void {
    query = value
    sourceRows = sourceFilter ? rows.filter(row => row.task.source === sourceFilter) : rows
    if (!availableFilters().includes(filter)) filter = undefined
    const terms = searchText(value).trim().split(/\s+/).filter(Boolean)
    matchingRows =
      terms.length === 0
        ? sourceRows
        : sourceRows.filter(row => {
            const { task } = row
            const data = searchText(
              [
                task.title,
                task.state,
                task.agent,
                task.source ? sourceLabels[task.source] : "",
                hostOf(task),
                messageText(row, config),
              ].join(" "),
            )
            return terms.every(term => containsSubsequence(data, term))
          })
    counts = new Map()
    for (const { task } of matchingRows) {
      const state = filterState(task)
      counts.set(state, (counts.get(state) ?? 0) + 1)
    }
    keepSelection(visibleRows())
  }

  function selectFilter(next: Filter): void {
    filter = next
    keepSelection(visibleRows())
    error = ""
  }

  const view: AppOptions["view"] = frame => {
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
    const active = activeConnections()
    const count =
      active && (connections()?.length ?? 0) > 1
        ? ` · ${active.filter(source => source.state === "live").length}/${active.length} sources`
        : hosts?.length
          ? ` · ${hosts.filter(host => host.state === "live").length}/${hosts.length} hosts`
          : ""
    const sourceName = sourceFilter ? `${sourceLabels[sourceFilter]} · ` : ""
    const taskCount = `${sourceName}${sourceRows.length} task${sourceRows.length === 1 ? "" : "s"}`
    const connection =
      update?.state === "live"
        ? taskCount + count
        : update?.state === "reconnecting"
          ? label("Reconnecting")
          : label("Connecting…")
    const tabs = availableFilters().map(option => {
      const name = label(option ?? "all")
      const shortcut = shortcutFor(option)
      const value = `${name}${shortcut ? `(${shortcut})` : ""} ${option === undefined ? matchingRows.length : (counts.get(option) ?? 0)}`
      return { active: option === filter, value: option === filter ? `[${value}]` : value }
    })
    const tabSpan = (items: typeof tabs, gap: number) => widthOf(items.map(tab => tab.value).join(" ".repeat(gap)))
    const tabGap = tabSpan(tabs, 2) + widthOf(connection) + 3 <= width ? 2 : 1
    const summaryWidth = Math.min(widthOf(connection), Math.max(0, width - widthOf(tabs[0].value) - 3))
    let tabSpace = width - (summaryWidth ? summaryWidth + 3 : 0)
    let tabRow = 0
    let x = 0
    for (const tab of tabs) {
      const span = widthOf(tab.value)
      if (x > 0 && x + span > tabSpace) {
        tabRow++
        tabSpace = width
        x = 0
      }
      if (tabRow >= Math.max(1, height - 1)) break
      drawLine(
        frame,
        left + x,
        top + tabRow,
        tabSpace - x,
        tab.value,
        tab.active ? withFont(frame.theme.highlight, config.headingStyle) : heading,
      )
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
    if (height >= tableTop + 3) draw(tabRow + 1, "─".repeat(width), frame.theme.muted)

    const visible = visibleRows()
    const selected = visible.findIndex(row => row.task.id === selectedId)
    const bodyHeight = Math.max(0, height - tableTop - 3)
    const rowGap = Math.min(config.rowGap, Math.max(0, bodyHeight - 1))
    const stride = rowGap + 1
    const listHeight = Math.floor((bodyHeight + rowGap) / stride)
    const pinnedCount = sourceRows.filter(row => pinnedIds.has(row.task.id)).length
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

    const detailsWidth = detailsOpen ? (width < 50 ? width : Math.min(48, Math.round(width * 0.4))) : 0
    const panelGap = detailsWidth > 0 && detailsWidth < width ? 2 : 0
    const tableWidth = width - detailsWidth - panelGap
    let statusWidth = Math.max(
      widthOf(columnLabels.status),
      ...sourceStates().map(state => widthOf(statusText(state.id, config))),
    )
    const displayedStates = new Set(sourceRows.map(row => row.task.state))
    for (const state of displayedStates) {
      statusWidth = Math.max(statusWidth, Math.min(Math.floor(tableWidth / 3), widthOf(statusText(state, config))))
    }
    const hostWidth = Math.min(maxHostWidth, Math.max(widthOf(columnLabels.location), Math.floor(tableWidth / 4)))
    const agentWidth = Math.min(6, Math.max(widthOf(columnLabels.agent), Math.floor(tableWidth / 7)))
    const defaultWidths: Partial<Record<ColumnId, number>> = {
      status: statusWidth,
      agent: agentWidth,
      source: widthOf("Vercel"),
      location: hostWidth,
    }
    const mixed = (connections()?.length ?? 0) > 1 && !sourceFilter
    const visibleColumns = config.columns.filter(column => !column.hidden && (column.id !== "source" || mixed))
    const statusColumn = visibleColumns.findIndex(column => column.id === "status")
    const autoTaskColumn = visibleColumns.findIndex(column => column.id === "task" && column.width === undefined)
    const autoMessageColumn = visibleColumns.findIndex(column => column.id === "message" && column.width === undefined)
    const header = visibleColumns.map(column => applyCase(columnLabels[column.id], config.labelCase))
    const columnSizes = visibleColumns.map(column => {
      const width = column.width ?? defaultWidths[column.id]
      const weight = width === undefined ? (flexibleColumnWeights[column.id] ?? 0) : 0
      return { width, weight }
    })
    const { widths, gap } = tableLayout(columnSizes, Math.max(0, tableWidth - 2), config.columnGap)
    if (autoTaskColumn >= 0 && autoMessageColumn >= 0) {
      const reduction = Math.min(maxTaskReduction, Math.max(0, widths[autoTaskColumn] - minTaskWidth))
      widths[autoTaskColumn] -= reduction
      widths[autoMessageColumn] += reduction
    }
    const statusVisible = statusColumn >= 0 && widths[statusColumn] > 1
    const drawTableLine = (y: number, values: string[], style: StyleInput, task?: BoardTask) => {
      let x = left + 2
      values.forEach((value, index) => {
        const width = widths[index]
        const column = visibleColumns[index].id
        const showAgentIcon = column === "agent" && config.showIcons && task !== undefined
        const agent = showAgentIcon ? agentIcon(task.agent, width >= 2 && frame.graphics) : undefined
        const cell = truncate(plain(showAgentIcon && !agent && task.source !== "vercel" ? "⁕" : value), width)
        const space = width - (agent?.image ? 2 : widthOf(cell))
        const padding = column === "agent" ? Math.floor(space / 2) : column === "location" ? space : 0
        if (agent?.image) drawImage(frame, { x: x + padding, y: top + y, columns: 2, rows: 1 }, agent.image)
        else text(frame, x + padding, top + y, cell, style)
        x += width + gap
      })
    }

    if (tableWidth > 0) {
      if (height >= tableTop + 3) drawTableLine(tableTop, header, heading)
      if (visible.length === 0 && update?.state === "live" && listHeight > 0) {
        const emptyText = query
          ? "No matching tasks"
          : filter === undefined
            ? "No tasks reported"
            : "No tasks in this filter"
        drawLine(frame, left, top + tableTop + 1, tableWidth, emptyText, frame.theme.muted)
      }
      displayedRows.forEach((item, index) => {
        const isSelected = item.task.id === selectedId
        const isPinned = pinnedIds.has(item.task.id)
        const style = isSelected ? selectedStyle : item.unread ? changedStyle : rowStyle
        const y = tableTop + 1 + index * stride
        if (isSelected) {
          paint(frame, { x: left, y: top + y, columns: tableWidth, rows: 1 }, style)
        }
        if (isPinned || isSelected) drawLine(frame, left, top + y, tableWidth, isPinned ? "*" : "›", style)
        const cells = cellsFor(item, config, statusVisible && !item.reconnecting ? frame : undefined)
        drawTableLine(
          y,
          visibleColumns.map(column => cells[column.id]),
          style,
          item.task,
        )
      })
    }

    if (detailsOpen) {
      const panelHeight = Math.max(0, height - tableTop - 2)
      drawDetails(
        frame,
        { x: left + width - detailsWidth, y: top + tableTop, columns: detailsWidth, rows: panelHeight },
        visible[selected],
        config,
      )
    }

    const offline = hosts?.find(host => host.state === "reconnecting")
    const offlineSource = active?.find(source => source.state === "reconnecting")
    const sourceError =
      active?.length === 0
        ? sourceFilter
          ? `Board source ${sourceLabels[sourceFilter]} is not configured`
          : "No board sources configured"
        : offlineSource && `${offlineSource.label} reconnecting · ${offlineSource.error}`
    const hostError =
      (update?.state === "reconnecting" && `${label("Reconnecting")} · ${update.error}`) ||
      sourceError ||
      update?.snapshot?.hostDiscoveryError ||
      (offline && `${offline.label} reconnecting · ${offline.error}`)
    draw(height - 2, error || (opening ? "Opening tab…" : hostError || ""), frame.theme.destructive)
    if (queryBeforeEditing !== undefined && width > 1) {
      const y = top + height - 1
      draw(height - 1, "/", heading)
      Input.Root(
        frame,
        {
          id: "task-search",
          label: "Search tasks",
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
    } else if (sourceChoice !== undefined) {
      const sources = sourceChoices()
      const bounds = center(frame.rect, 28, sources.length + 2)
      paint(frame, bounds)
      const content = drawBox(frame.cells, bounds, {
        title: "Board Source",
        style: frame.styles.style(frame.theme.border),
        titleStyle: frame.styles.style(frame.theme.heading),
      })
      sources.slice(0, content.rows).forEach((source, index) => {
        const selected = index === sourceChoice
        drawLine(
          frame,
          content.x + 1,
          content.y + index,
          content.columns - 1,
          selected ? `› ${source.label}` : `  ${source.label}`,
          selected ? frame.theme.highlight : rowStyle,
        )
      })
      draw(height - 1, "↑↓/jk Select  Enter Filter  Esc Cancel", frame.theme.muted)
    } else {
      const moreShortcut = detailsOpen ? "m/Esc Close More" : "m More"
      draw(
        height - 1,
        `Search /${query}${options.aggregate ? "  s Source" : ""}  Tab/hl Filter  ↑↓/jk  p Pin  Enter Open  ${moreShortcut}  q Quit`,
        frame.theme.muted,
      )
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
    if (sourceChoice !== undefined) {
      const sources = sourceChoices()
      if (matchesShortcut(key, "escape")) sourceChoice = undefined
      else if (key.event === "press" && matchesShortcut(key, "enter")) {
        const source = sources[sourceChoice]
        sourceChoice = undefined
        if (source && source.id !== sourceFilter) {
          sourceFilter = source.id
          scroll = 0
          error = ""
          applyQuery(query)
        }
      } else if (direction === "up" || direction === "down") {
        sourceChoice = Math.min(sources.length - 1, Math.max(0, sourceChoice + (direction === "up" ? -1 : 1)))
      }
      return !matchesShortcut(key, "ctrl+c") && !matchesShortcut(key, "ctrl+z")
    }
    if (options.aggregate && key.event === "press" && key.alone && matchesShortcut(key, "s")) {
      sourceChoice = Math.max(
        0,
        sourceChoices().findIndex(source => source.id === sourceFilter),
      )
      return true
    }
    if (key.event === "press" && key.name === "char" && key.text === "/" && !key.ctrl && !key.alt) {
      queryBeforeEditing = query
      return true
    }
    if (matchesCommandKey(key, "q")) {
      quitChoice = "quit"
      return true
    }
    if (matchesCommandKey(key, "m") || (key.event === "press" && detailsOpen && matchesShortcut(key, "escape"))) {
      detailsOpen = !detailsOpen
      return true
    }
    if (key.event === "press" && key.alone && key.name === "char" && !key.ctrl && !key.alt && !key.shift) {
      for (const state of availableFilters()) {
        if (key.base === shortcutFor(state)) {
          selectFilter(state)
          return true
        }
      }
    }
    const back = matchesShortcut(key, "shift+tab") || direction === "left"
    if (back || matchesShortcut(key, "tab") || direction === "right") {
      const available = availableFilters()
      const index = available.indexOf(filter)
      selectFilter(available[(index + (back ? -1 : 1) + available.length) % available.length])
      return true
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
    update(next: BoardUpdate<BoardTask>) {
      const previous = new Map(rows.map(row => [row.task.id, row]))
      const hadSnapshot = Boolean(update?.snapshot)
      update = next
      const snapshot = next.snapshot
      if (snapshot) {
        const changedOwners = new Set(next.state === "live" ? next.ownerChangedIds : [])
        rows = [...snapshot.tasks]
          .sort((a, b) => priority(filterState(a)) - priority(filterState(b)))
          .map(task => {
            const old = previous.get(task.id)
            const ownerChanged = changedOwners.has(task.id)
            return {
              task,
              unread: Boolean(old?.unread) || ownerChanged || (hadSnapshot && statusChanged(old, task)),
              ownerChanged,
              reconnecting: task.reconnecting || next.state === "reconnecting",
            }
          })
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
