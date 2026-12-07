import { projectTasks, type BoardUpdate, type RexTarget, type Task, type TaskState } from "@rex-board/sdk"
import { matchesShortcut, paint, text, truncate, widthOf, type AppOptions, type Frame, type StyleInput } from "tui"
import { defaultConfig, type DashboardConfig, type FontStyle } from "./config.js"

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
  statusChanged: boolean
  ownerChanged: boolean
  reconnecting: boolean
}

const filterOrder = ["idle", "working", "blocked", "done", "error"]
type Filter = TaskState | undefined

const fields = [
  { label: "Status", weight: 25 },
  { label: "Task", weight: 25 },
  { label: "Location", weight: 20 },
  { label: "Agent", weight: 8 },
  { label: "Message", weight: 14 },
  { label: "Owner", weight: 8 },
]
const icons = new Map([["idle", "○"], ["working", "●"], ["blocked", "⊘"], ["done", "✓"], ["error", "×"]])
const agents = new Map([
  ["claude-code", "✳"], ["claude", "✳"], ["codex", "◈"], ["opencode", "▣"], ["gemini", "✦"], ["pi", "π"],
])

function agentIcon(app: string | undefined): string {
  return app ? agents.get(app.toLowerCase()) ?? "◇" : "—"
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

function plain(value: string): string {
  return value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
}

function statusChanged(before: Task | undefined, task: Task): boolean {
  const old = before?.program
  const current = task.program
  return !old || old.state !== current.state || old.title !== current.title || old.app !== current.app ||
    old.message !== current.message || old.kind !== current.kind || old.progress !== current.progress
}

function drawLine(
  frame: Frame, x: number, y: number, columns: number, value: string, style?: Parameters<typeof text>[4],
): void {
  if (columns > 0 && y >= 0 && y < frame.rect.rows) {
    text(frame, x, y, truncate(plain(value), columns), style)
  }
}

function cellsFor(row: Row, config: Readonly<DashboardConfig>): string[] {
  const { task } = row
  const { program } = task
  const icon = config.showIcons ? icons.get(task.state) : undefined
  const status = [
    (icon ? icon + " " : "") + applyCase(task.state, config.labelCase),
    row.reconnecting ? applyCase("Reconnecting", config.labelCase) : undefined,
    row.ownerChanged ? applyCase("Owner changed", config.labelCase) : undefined,
    row.statusChanged ? applyCase("Updated", config.labelCase) : undefined,
    program.kind,
    program.progress === undefined ? undefined : `${program.progress}%`,
  ].filter(Boolean).join(" · ")
  return [status, task.title, pathOf(task), agentIcon(program.app), program.message || "—", task.paneOwner || "—"]
}

export function createDashboard(options: DashboardOptions) {
  const config = options.config ?? defaultConfig
  const header = fields.map(field => applyCase(field.label, config.labelCase))
  let rows: Row[] = []
  let counts = new Map<TaskState, number>()
  let selectedId: string | undefined
  let scroll = 0
  let filter: Filter
  let update: BoardUpdate | undefined
  let error = ""
  let opening = false

  function availableFilters(): Filter[] {
    return [undefined, ...new Set([...filterOrder, ...counts.keys()])]
  }

  function visibleRows(): Row[] {
    return rows.filter(row => filter === undefined || row.task.state === filter)
  }

  function keepSelection(visible: Row[]) {
    if (!visible.some(row => row.task.id === selectedId)) selectedId = visible[0]?.task.id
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

    const tableColumns = Math.max(0, width - 2)
    const gaps = fields.length - 1
    const minCellSpace = 50
    const columnGap = Math.min(config.columnGap, Math.max(0, Math.floor((tableColumns - minCellSpace) / gaps)))
    const cellSpace = tableColumns - columnGap * gaps
    let weight = 0
    const widths = fields.map(field => {
      const start = Math.round(cellSpace * weight / 100)
      weight += field.weight
      return Math.round(cellSpace * weight / 100) - start
    })
    const drawTableLine = (y: number, values: string[], selected: boolean, style?: Parameters<typeof text>[4]) => {
      if (selected) {
        paint(frame, { x: left, y: top + y, columns: width, rows: 1 }, style)
        drawLine(frame, left, top + y, width, "›", style)
      }
      let x = left + 2
      values.forEach((value, index) => {
        drawLine(frame, x, top + y, widths[index], value, style)
        x += widths[index] + columnGap
      })
    }

    if (height >= tableTop + 3) drawTableLine(tableTop, header, false, heading)
    if (visible.length === 0 && update?.state === "live" && listHeight > 0) {
      draw(tableTop + 1, filter === undefined ? "No tasks reported" : "No tasks in this filter", frame.theme.muted)
    }

    visible.slice(scroll, scroll + listHeight).forEach((item, index) => {
      const isSelected = item.task.id === selectedId
      const style = isSelected ? selectedStyle : item.statusChanged || item.ownerChanged ? changedStyle : rowStyle
      drawTableLine(tableTop + 1 + index * stride, cellsFor(item, config), isSelected, style)
    })

    const offline = hosts?.find(host => host.state === "reconnecting")
    const hostError = (update?.state === "reconnecting" && `${label("Reconnecting")} · ${update.error}`) || update?.snapshot?.hostDiscoveryError ||
      (offline && `${offline.label} reconnecting · ${offline.error}`)
    draw(height - 2, error || (opening ? "Opening tab…" : hostError || ""), frame.theme.destructive)
    const shortcuts = "Tab Filter  ↑↓ Select  Enter Open  q Quit"
    const app = visible[selected]?.task.program.app
    draw(height - 1, app ? `${shortcuts}   ${agentIcon(app)} ${app}` : shortcuts, frame.theme.muted)
  }

  const keys: NonNullable<AppOptions["keys"]> = key => {
    if (matchesShortcut(key, "q") && key.alone) {
      options.quit()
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
      selectedId = visible[next]?.task.id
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
      const previous = new Map(rows.map(row => [row.task.id, row.task]))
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
          .map(task => ({
            task,
            statusChanged: hadSnapshot && statusChanged(previous.get(task.id), task),
            ownerChanged: changedOwners.has(JSON.stringify([task.target.server, task.target.blockId])),
            reconnecting: task.reconnecting || next.state === "reconnecting",
          }))
        counts = new Map()
        for (const { task } of rows) counts.set(task.state, (counts.get(task.state) ?? 0) + 1)
        if (filter !== undefined && !filterOrder.includes(filter) && !counts.has(filter)) filter = undefined
        keepSelection(visibleRows())
      }
      options.redraw()
    },
  }
}
