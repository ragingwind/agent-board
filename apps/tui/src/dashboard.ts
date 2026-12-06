import type { BoardUpdate, RexTarget, ProgramStatus } from "@rex-board/sdk"
import { matchesShortcut, text, truncate, type AppOptions } from "tui"

interface DashboardOptions {
  ownBlock?: string
  open: (target: RexTarget) => Promise<void>
  redraw: () => void
  quit: () => void
}

interface Row {
  target: RexTarget
  session: string
  window: string
  block: string
  owner?: string
  programs: readonly ProgramStatus[]
}

const priority = ["blocked", "error", "done", "working", "idle"]

function rank(state?: string): number {
  const index = priority.indexOf(state ?? "")
  return index < 0 ? priority.length : index
}

function pathOf(row: Row): string {
  return [row.session, row.window, row.block].filter(Boolean).join(" / ")
}

function plain(value: string): string {
  return value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
}

export function createDashboard(options: DashboardOptions) {
  let rows: Row[] = []
  let selectedId: string | undefined
  let scroll = 0
  let update: BoardUpdate | undefined
  let error = ""
  let opening = false

  const view: AppOptions["view"] = frame => {
    const { columns: width, rows: height } = frame.rect
    const draw = (x: number, y: number, value: string, style: Parameters<typeof text>[4]) => {
      if (x < width && y < height) text(frame, x, y, truncate(plain(value), width - x), style)
    }
    draw(0, 0, "Rex Board", frame.theme.heading)
    const connection = update?.state === "live"
      ? `${update.snapshot.sessions.length} sessions   ${rows.length} panes`
      : update?.state === "reconnecting" ? `Reconnecting · ${update.error}` : "Connecting…"
    draw(0, 1, connection, update?.state === "reconnecting" ? frame.theme.destructive : frame.theme.muted)
    const visible = Math.max(0, height - 5)
    const selected = rows.findIndex(row => row.target.blockId === selectedId)
    scroll = Math.min(scroll, Math.max(0, rows.length - visible))
    if (selected >= 0 && selected < scroll) scroll = selected
    if (visible > 0 && selected >= scroll + visible) scroll = selected - visible + 1

    if (rows.length === 0 && update?.state === "live" && visible > 0) {
      draw(0, 3, "No Rex panes", frame.theme.muted)
    }

    rows.slice(scroll, scroll + visible).forEach((row, index) => {
      const id = row.target.blockId
      const change = update?.state === "live" ? update.changes.find(item => item.blockId === id) : undefined
      const selectedMark = id === selectedId ? "›" : " "
      const marks = `${change?.statusChanged ? "S" : " "}${change?.ownerChanged ? "C" : " "}`
      const program = row.programs[0]
      const status = program?.state ?? "unreported"
      const agent = program?.app ? `  ${program.app}` : ""
      const extra = row.programs.length > 1 ? ` +${row.programs.length - 1}` : ""
      const style = id === selectedId ? frame.theme.highlight : change ? frame.theme.primary : undefined
      draw(0, 2 + index, `${selectedMark}${marks} ${status.padEnd(10)}  ${pathOf(row)}${agent}${extra}`, style)
    })

    const row = rows[selected]
    if (row) {
      const program = row.programs[0]
      const summary = [program?.title, program?.message, row.owner && `Owner: ${row.owner}`].filter(Boolean).join(" · ")
      draw(0, height - 3, summary, frame.theme.muted)
    }
    draw(0, height - 2, error || (opening ? "Opening tab…" : ""), frame.theme.destructive)
    draw(0, height - 1, "↑↓ Select   Enter Open   q Quit   S Status changed   C Owner changed", frame.theme.muted)
  }

  const keys: NonNullable<AppOptions["keys"]> = key => {
    if (matchesShortcut(key, "q") && key.alone) {
      options.quit()
      return true
    }
    const index = rows.findIndex(row => row.target.blockId === selectedId)
    if (matchesShortcut(key, "up") || matchesShortcut(key, "down")) {
      const step = key.name === "up" ? -1 : 1
      const next = Math.min(rows.length - 1, Math.max(0, index + step))
      selectedId = rows[next]?.target.blockId
      error = ""
      return true
    }
    if (matchesShortcut(key, "enter") && key.event === "press") {
      const row = rows[index]
      if (row && !opening) {
        error = ""
        opening = true
        void options.open(row.target).catch((cause: Error) => {
          error = `${cause.message} · ${pathOf(row)}`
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
      update = next
      if (next.snapshot) {
        rows = next.snapshot.sessions.flatMap(session => session.windows.flatMap(window => window.panes
          .filter(pane => pane.id !== options.ownBlock)
          .map(pane => ({
            target: { sessionId: session.id, windowId: window.id, blockId: pane.id },
            session: session.label || session.id,
            window: window.label || window.id,
            block: pane.label,
            owner: pane.owner,
            programs: [...pane.programs].sort((a, b) => rank(a.state) - rank(b.state)),
          }))).sort((a, b) => rank(a.programs[0]?.state) - rank(b.programs[0]?.state)))
        if (!rows.some(row => row.target.blockId === selectedId)) {
          selectedId = rows[0]?.target.blockId
        }
      }
      options.redraw()
    },
  }
}
