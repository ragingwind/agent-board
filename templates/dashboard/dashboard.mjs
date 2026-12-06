import { RexBoard } from "@rex-board/sdk"
import { matchesShortcut, runApp, text, truncate } from "tui"

const columns = [
  { name: "Host", value: row => row.host ?? "Current" },
  { name: "Project", value: row => row.session },
  { name: "Program", value: row => row.program?.app ?? "unreported" },
  { name: "State", value: row => row.program?.state ?? "unreported" },
]

function list(snapshot) {
  const ownServer = snapshot.hosts ? process.env.REX_SERVER || undefined : undefined
  return snapshot.sessions.flatMap(session => session.windows.flatMap(window => window.panes
    .filter(pane => pane.id !== process.env.REX_BLOCK || session.server !== ownServer)
    .flatMap(pane => (pane.programs.length ? pane.programs : [undefined]).map(program => ({
      id: JSON.stringify([session.server, pane.id, program?.id]),
      host: session.host,
      session: session.label,
      program,
      target: { server: session.server, sessionId: session.id, windowId: window.id, blockId: pane.id },
    })))))
}

const board = new RexBoard({ hosts: process.argv.includes("--current-server") ? undefined : "saved" })
const format = row => columns.map(column => column.value(row)).join("  ")
const header = columns.map(column => column.name).join("  ")

if (process.argv.includes("--snapshot")) {
  process.stdout.write([header, ...list(await board.snapshot()).map(format)].join("\n") + "\n")
} else {
  const controller = new AbortController()
  let rows = []
  let selected
  let connection = "Connecting…"
  let error = ""

  const app = runApp({
    view(frame) {
      const { columns: width, rows: height } = frame.rect
      const first = Math.max(0, rows.findIndex(row => row.id === selected) - Math.max(0, height - 4))
      text(frame, 0, 0, truncate(header, width), frame.theme.heading)
      rows.slice(first, first + Math.max(0, height - 3)).forEach((row, index) => {
        text(frame, 0, index + 1, truncate(format(row), width), row.id === selected ? frame.theme.highlight : undefined)
      })
      if (height > 1) text(frame, 0, height - 2, truncate(error || connection, width), frame.theme.muted)
      text(frame, 0, height - 1, truncate("↑↓ Select   Enter Open   q Quit", width), frame.theme.muted)
    },
    keys(key) {
      if (matchesShortcut(key, "q") && key.alone) {
        app.stop()
        return true
      }
      const index = rows.findIndex(row => row.id === selected)
      if (key.name === "up" || key.name === "down") {
        const next = Math.min(rows.length - 1, Math.max(0, index + (key.name === "up" ? -1 : 1)))
        selected = rows[next]?.id
        return true
      }
      if (matchesShortcut(key, "enter") && key.event === "press" && rows[index]) {
        error = ""
        void board.open(rows[index].target, controller.signal).catch(cause => {
          error = cause.message
          app.redraw()
        })
        return true
      }
      return false
    },
  })
  const watching = (async () => {
    for await (const update of board.watch(controller.signal)) {
      connection = update.state === "live" ? "Connected" : `Reconnecting · ${update.error}`
      if (update.snapshot) rows = list(update.snapshot)
      if (!rows.some(row => row.id === selected)) selected = rows[0]?.id
      app.redraw()
    }
  })()
  process.exitCode = await app.done()
  controller.abort()
  await watching
}
