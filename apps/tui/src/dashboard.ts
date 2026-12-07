import { projectTasks, type BoardUpdate, type RexTarget, type Task, type TaskState } from "@rex-board/sdk"
import { matchesShortcut, paint, text, truncate, widthOf, wrap, type AppOptions, type Frame, type Key, type StyleInput } from "tui"
import { defaultConfig, type ColumnId, type DashboardConfig, type FontStyle } from "./config.js"

interface DashboardOptions {
  config?: Readonly<DashboardConfig>
  ownBlock?: string
  ownServer?: string
  open: (target: RexTarget) => Promise<void>
  redraw: () => void
  quit: () => void
}

interface Row {
  task: Task
  unread: boolean
  ownerChanged: boolean
  reconnecting: boolean
  lastMessage?: string
}

const filterOrder = ["idle", "working", "blocked", "done", "error"]
type Filter = TaskState | undefined

const columnLabels: Record<ColumnId, string> = {
  status: "Status", task: "Task", message: "Message", agent: "Agent", location: "Host",
}
const flexibleColumnWeights: Partial<Record<ColumnId, number>> = { task: 2, message: 3 }
const maxHostWidth = 20
const workingIcons = ["○", "◎", "◉", "●"] as const
const workingIconStepMs = 250
const commandKeys = { d: { hangul: "ᄋ", fallback: "f2" }, q: { hangul: "ᄇ", fallback: "f10" } } as const

function matchesCommandKey(key: Key, letter: keyof typeof commandKeys): boolean {
  if (!key.alone || key.event !== "press") return false
  const { hangul, fallback } = commandKeys[letter]
  if (matchesShortcut(key, fallback)) return true
  if (key.name !== "char" || key.ctrl || key.alt || key.shift) return false
  const typed = key.text.normalize("NFKC")
  return key.base === letter || typed === letter || typed === hangul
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

function applyCase(label: string, mode: DashboardConfig["labelCase"]): string {
  if (mode === "upper") return label.toUpperCase()
  return mode === "lower" ? label.toLowerCase() : label
}
const priorities = new Map([["blocked", 0], ["error", 1], ["done", 2], ["working", 3], ["idle", 4]])

function priority(state: TaskState): number {
  return priorities.get(state) ?? priorities.size
}

function pathOf(task: Task): string {
  return [task.host, task.session, task.window, task.pane].filter(Boolean).join(" / ")
}

function hostOf(task: Task): string {
  return task.host || task.target.server || "—"
}

function plain(value: string): string {
  return value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
}

function statusChanged(before: Row | undefined, task: Task, lastMessage: string | undefined): boolean {
  const old = before?.task.program
  const current = task.program
  return !old || old.state !== current.state || old.title !== current.title || old.app !== current.app ||
    before?.lastMessage !== lastMessage || old.kind !== current.kind || old.progress !== current.progress
}

function drawLine(
  frame: Frame, x: number, y: number, columns: number, value: string, style?: Parameters<typeof text>[4],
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
  const { program } = row.task
  return [
    row.lastMessage,
    row.reconnecting ? applyCase("Reconnecting", config.labelCase) : undefined,
    row.ownerChanged ? applyCase("Owner changed", config.labelCase) : undefined,
    program.kind,
    program.progress === undefined ? undefined : `${program.progress}%`,
  ].filter(Boolean).join(" · ")
}

function cellsFor(row: Row, config: Readonly<DashboardConfig>, frame?: Frame): Record<ColumnId, string> {
  const { task } = row
  return {
    status: statusText(task.state, config, frame),
    task: task.title,
    message: messageText(row, config),
    agent: task.program.app ?? "",
    location: truncate(plain(hostOf(task)), maxHostWidth),
  }
}

function tableLayout(columns: readonly { width?: number; weight: number }[], availableWidth: number, gapPreference: number) {
  const gaps = Math.max(0, columns.length - 1)
  const minCellSpace = 36
  const gap = gaps ? Math.min(gapPreference, Math.max(0, Math.floor((availableWidth - minCellSpace) / gaps))) : 0
  const cellSpace = availableWidth - gap * gaps
  const minimumWidths = columns.map(column => Math.min(cellSpace, column.width ?? 1))
  const minimumTotal = minimumWidths.reduce((sum, width) => sum + width, 0)
  if (minimumTotal > cellSpace) {
    let minimumWidthSoFar = 0
    const widths = minimumWidths.map(width => {
      const start = Math.round(minimumWidthSoFar * cellSpace / minimumTotal)
      minimumWidthSoFar += width
      return Math.round(minimumWidthSoFar * cellSpace / minimumTotal) - start
    })
    return { widths, gap }
  }
  let remainingWidth = cellSpace - minimumTotal
  let remainingWeight = columns.reduce((sum, column) => sum + column.weight, 0)
  const widths = minimumWidths.map((width, index) => {
    const { weight } = columns[index]
    if (weight === 0) return width
    const extra = Math.round(remainingWidth * weight / remainingWeight)
    remainingWidth -= extra
    remainingWeight -= weight
    return width + extra
  })
  return { widths, gap }
}

function drawDetails(
  frame: Frame, bounds: { x: number; y: number; columns: number; rows: number }, row: Row | undefined,
  config: Readonly<DashboardConfig>,
): void {
  const { x, y, columns, rows } = bounds
  if (columns <= 0 || rows <= 0) return
  const label = (name: string) => applyCase(name, config.labelCase)
  drawLine(frame, x, y, columns, label("Details"), withFont(frame.theme.heading, config.headingStyle))
  if (!row) {
    if (rows > 1) drawLine(frame, x, y + 1, columns, "No task selected", frame.theme.muted)
    return
  }
  const { task } = row
  const message = messageText(row, config)
  const fields = [
    { name: "Task", value: task.title },
    { name: "Status", value: statusText(task.state, config, rows > 2 && !row.reconnecting ? frame : undefined) },
    { name: "Host", value: hostOf(task), multiline: true },
    { name: "Agent", value: task.program.app, multiline: true },
    { name: "Owner", value: task.paneOwner, multiline: true },
    { name: "Rex", value: [task.session, task.window, task.pane].filter(Boolean).join(" / "), multiline: true },
    ...(message ? [{ name: "Message", value: message, multiline: true }] : []),
  ]
  let offset = 1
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

export function createDashboard(options: DashboardOptions) {
  const config = options.config ?? defaultConfig
  const visibleColumns = config.columns.filter(column => !column.hidden)
  const statusColumn = visibleColumns.findIndex(column => column.id === "status")
  const header = visibleColumns.map(column => applyCase(columnLabels[column.id], config.labelCase))
  const defaultStatusWidth = Math.max(widthOf(columnLabels.status), ...filterOrder.map(state => widthOf(statusText(state, config))))
  let rows: Row[] = []
  let counts = new Map<TaskState, number>()
  let selectedId: string | undefined
  let scroll = 0
  let filter: Filter
  let update: BoardUpdate | undefined
  let error = ""
  let opening = false
  let detailsOpen = false

  function availableFilters(): Filter[] {
    return [undefined, ...new Set([...filterOrder, ...counts.keys()])]
  }

  function visibleRows(): Row[] {
    return rows.filter(row => filter === undefined || row.task.state === filter)
  }

  function selectRow(row: Row | undefined) {
    selectedId = row?.task.id
    if (row) row.unread = false
  }

  function keepSelection(visible: Row[]) {
    selectRow(visible.find(row => row.task.id === selectedId) ?? visible[0])
  }

  const view: AppOptions["view"] = frame => {
    const { columns, rows: screenRows } = frame.rect
    const left = Math.min(config.marginX, Math.max(0, Math.floor((columns - 12) / 2)))
    const top = Math.min(config.marginY, Math.max(0, Math.floor((screenRows - 7) / 2)))
    const width = columns - left * 2
    const height = screenRows - top * 2
    const heading = withFont(frame.theme.heading, config.headingStyle)
    const selectedStyle = withFont(frame.theme.highlight, config.selectedStyle)
    const changedStyle = withFont(frame.theme.primary, config.rowStyle)
    const rowStyle = withFont({}, config.rowStyle)
    const label = (value: string) => applyCase(value, config.labelCase)
    const draw = (y: number, value: string, style: Parameters<typeof text>[4]) =>
      drawLine(frame, left, top + y, width, value, style)
    const hosts = update?.snapshot?.hosts
    const count = hosts ? ` · ${hosts.filter(host => host.state === "live").length}/${hosts.length} hosts` : ""
    const taskCount = `${rows.length} task${rows.length === 1 ? "" : "s"}`
    const connection = update?.state === "live"
      ? taskCount + count
      : update?.state === "reconnecting" ? label("Reconnecting") : label("Connecting…")
    const tabs = availableFilters().map(option => {
      const name = label(option ?? "All")
      const value = `${name} ${option === undefined ? rows.length : counts.get(option) ?? 0}`
      return { active: option === filter, value: option === filter ? `[${value}]` : value }
    })
    const tabSpan = (items: typeof tabs, gap: number) => widthOf(items.map(tab => tab.value).join(" ".repeat(gap)))
    const tabGap = tabSpan(tabs, 2) + widthOf(connection) + 3 <= width ? 2 : 1
    const summary = tabSpan(tabs, tabGap) + widthOf(connection) + 3 > width && update?.state === "live" ? taskCount : connection
    const summaryWidth = Math.min(widthOf(summary), Math.max(0, width - widthOf(tabs[0].value) - 3))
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
      drawLine(frame, left + x, top + tabRow, tabSpace - x, tab.value,
        tab.active ? withFont(frame.theme.highlight, config.headingStyle) : heading)
      x += span + tabGap
    }
    drawLine(frame, left + width - summaryWidth, top, summaryWidth, summary,
      update?.state === "reconnecting" ? frame.theme.destructive : frame.theme.muted)
    const tableTop = tabRow + 2
    if (height >= tableTop + 3) draw(tabRow + 1, "─".repeat(width), frame.theme.muted)

    const visible = visibleRows()
    const selected = visible.findIndex(row => row.task.id === selectedId)
    const bodyHeight = Math.max(0, height - tableTop - 3)
    const rowGap = Math.min(config.rowGap, Math.max(0, bodyHeight - 1))
    const stride = rowGap + 1
    const listHeight = Math.floor((bodyHeight + rowGap) / stride)
    scroll = Math.min(scroll, Math.max(0, visible.length - listHeight))
    if (selected >= 0 && selected < scroll) scroll = selected
    if (listHeight > 0 && selected >= scroll + listHeight) scroll = selected - listHeight + 1

    const detailsWidth = detailsOpen ? (width < 50 ? width : Math.min(48, Math.round(width * 0.4))) : 0
    const panelGap = detailsWidth > 0 && detailsWidth < width ? 2 : 0
    const tableWidth = width - detailsWidth - panelGap
    let statusWidth = defaultStatusWidth
    for (const state of counts.keys()) {
      statusWidth = Math.max(statusWidth, Math.min(Math.floor(tableWidth / 3), widthOf(statusText(state, config))))
    }
    const hostWidth = Math.min(maxHostWidth, Math.max(widthOf(columnLabels.location), Math.floor(tableWidth / 4)))
    const agentWidth = Math.min(11, Math.max(widthOf(columnLabels.agent), Math.floor(tableWidth / 7)))
    const defaultWidths: Partial<Record<ColumnId, number>> = { status: statusWidth, agent: agentWidth, location: hostWidth }
    const columnSizes = visibleColumns.map(column => {
      const width = column.width ?? defaultWidths[column.id]
      const weight = width === undefined ? flexibleColumnWeights[column.id] ?? 0 : 0
      return { width, weight }
    })
    const { widths, gap } = tableLayout(columnSizes, Math.max(0, tableWidth - 2), config.columnGap)
    const statusVisible = statusColumn >= 0 && widths[statusColumn] > 1
    const drawTableLine = (y: number, values: string[], style: StyleInput) => {
      let x = left + 2
      values.forEach((value, index) => {
        const width = widths[index]
        const cell = truncate(plain(value), width)
        const padding = visibleColumns[index].id === "location" ? width - widthOf(cell) : 0
        text(frame, x + padding, top + y, cell, style)
        x += width + gap
      })
    }

    if (tableWidth > 0) {
      if (height >= tableTop + 3) drawTableLine(tableTop, header, heading)
      if (visible.length === 0 && update?.state === "live" && listHeight > 0) {
        drawLine(frame, left, top + tableTop + 1, tableWidth,
          filter === undefined ? "No tasks reported" : "No tasks in this filter", frame.theme.muted)
      }
      visible.slice(scroll, scroll + listHeight).forEach((item, index) => {
        const isSelected = item.task.id === selectedId
        const style = isSelected ? selectedStyle : item.unread ? changedStyle : rowStyle
        const y = tableTop + 1 + index * stride
        if (isSelected) {
          paint(frame, { x: left, y: top + y, columns: tableWidth, rows: 1 }, style)
          drawLine(frame, left, top + y, tableWidth, "›", style)
        }
        const cells = cellsFor(item, config, statusVisible && !item.reconnecting ? frame : undefined)
        drawTableLine(y, visibleColumns.map(column => cells[column.id]), style)
      })
    }

    if (detailsOpen) {
      const panelHeight = Math.max(0, height - tableTop - 2)
      for (let index = 0; panelGap > 0 && index < panelHeight; index++) {
        drawLine(frame, left + tableWidth, top + tableTop + index, 1, "│", frame.theme.muted)
      }
      drawDetails(frame, { x: left + width - detailsWidth, y: top + tableTop, columns: detailsWidth, rows: panelHeight },
        visible[selected], config)
    }

    const offline = hosts?.find(host => host.state === "reconnecting")
    const hostError = (update?.state === "reconnecting" && `${label("Reconnecting")} · ${update.error}`) || update?.snapshot?.hostDiscoveryError ||
      (offline && `${offline.label} reconnecting · ${offline.error}`)
    draw(height - 2, error || (opening ? "Opening tab…" : hostError || ""), frame.theme.destructive)
    const detailsShortcut = detailsOpen ? "d/F2/Esc Close details" : "d/F2 Details"
    draw(height - 1, `Tab Filter  ↑↓ Select  Enter Open  ${detailsShortcut}  q/F10 Quit`, frame.theme.muted)
  }

  const keys: NonNullable<AppOptions["keys"]> = key => {
    if (matchesCommandKey(key, "q")) {
      options.quit()
      return true
    }
    if (matchesCommandKey(key, "d") || (key.event === "press" && detailsOpen && matchesShortcut(key, "escape"))) {
      detailsOpen = !detailsOpen
      return true
    }
    const back = matchesShortcut(key, "shift+tab") || matchesShortcut(key, "left")
    if (back || matchesShortcut(key, "tab") || matchesShortcut(key, "right")) {
      const available = availableFilters()
      const index = available.indexOf(filter)
      filter = available[(index + (back ? -1 : 1) + available.length) % available.length]
      keepSelection(visibleRows())
      error = ""
      return true
    }
    const visible = visibleRows()
    const index = visible.findIndex(row => row.task.id === selectedId)
    if (matchesShortcut(key, "up") || matchesShortcut(key, "down")) {
      const step = key.name === "up" ? -1 : 1
      const next = Math.min(visible.length - 1, Math.max(0, index + step))
      selectRow(visible[next])
      error = ""
      return true
    }
    if (matchesShortcut(key, "enter") && key.event === "press") {
      const row = visible[index]
      if (row && !opening) {
        error = ""
        opening = true
        void options.open(row.task.target).catch((cause: Error) => {
          error = `${cause.message} · ${pathOf(row.task)}`
        }).finally(() => {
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
    update(next: BoardUpdate) {
      const previous = new Map(rows.map(row => [row.task.id, row]))
      const hadSnapshot = Boolean(update?.snapshot)
      update = next
      const snapshot = next.snapshot
      if (snapshot) {
        const ownServer = snapshot.hosts ? options.ownServer : undefined
        const changedOwners = new Set(next.state === "live" ? next.changes.filter(change => change.ownerChanged)
          .map(change => JSON.stringify([change.server, change.blockId])) : [])
        rows = projectTasks(snapshot)
          .filter(task => task.target.blockId !== options.ownBlock || task.target.server !== ownServer)
          .sort((a, b) => priority(a.state) - priority(b.state))
          .map(task => {
            const old = previous.get(task.id)
            const ownerChanged = changedOwners.has(JSON.stringify([task.target.server, task.target.blockId]))
            const lastMessage = task.program.message ?? task.recentReply ?? old?.lastMessage
            return {
              task,
              unread: Boolean(old?.unread) || ownerChanged || (hadSnapshot && statusChanged(old, task, lastMessage)),
              ownerChanged,
              reconnecting: task.reconnecting || next.state === "reconnecting",
              lastMessage,
            }
          })
        counts = new Map()
        for (const { task } of rows) counts.set(task.state, (counts.get(task.state) ?? 0) + 1)
        if (filter !== undefined && !filterOrder.includes(filter) && !counts.has(filter)) filter = undefined
        keepSelection(visibleRows())
      }
      options.redraw()
    },
  }
}
