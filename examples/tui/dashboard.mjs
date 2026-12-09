import { BoardClient } from "@agent-board/sdk"
import { readBoardEnv } from "@agent-board/sdk/config"
import { matchesShortcut, runApp, text, truncate } from "tui"

const columns = [
  { name: "Status", value: row => row.state },
  { name: "Task", value: row => row.title },
  {
    name: "Message",
    value: row =>
      [row.subtaskTitle === row.message ? undefined : row.subtaskTitle, row.message, row.reconnecting && "Reconnecting"]
        .filter(Boolean)
        .join(" · "),
  },
  {
    name: "Source",
    value: row => {
      const host = row.host === "This Mac" || row.host === "Local" ? "local" : (row.host ?? row.source)
      return [row.agent, host].filter(Boolean).join(" ")
    },
  },
  { name: "Age", value: (row, now) => age(row.updatedAt, now) },
]

function age(updatedAt, now) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(updatedAt)) / 1_000))
  if (!Number.isFinite(seconds)) return ""
  if (seconds >= 86_400) return `${Math.floor(seconds / 86_400)}d`
  if (seconds >= 3_600) return `${Math.floor(seconds / 3_600)}h`
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m`
  return `${seconds}s`
}

const board = new BoardClient({
  url: readBoardEnv("URL"),
  source: "all",
  primaryOnly: process.argv.includes("--current-server"),
  origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT },
})
const format = (row, now) =>
  columns.map(column => String(column.value(row, now) ?? "").replace(/\p{Cc}+/gu, " ")).join("  ")
const header = columns.map(column => column.name).join("  ")

function connectionError(message) {
  return message === "fetch failed"
    ? "Cannot reach Agent Board. Run npm run start:server from the repository root or set AGENT_BOARD_URL."
    : message
}

function sourceError(snapshot) {
  const source = snapshot?.sources?.find(item => item.state === "reconnecting")
  return source && `${source.label}: ${source.error ?? "Disconnected"}`
}

function isStarting(snapshot) {
  const sources = snapshot.sources ?? []
  return sources.length > 0 && sources.every(source => source.state === "connecting")
}

async function readSnapshot() {
  const timeout = AbortSignal.timeout(5_000)
  const snapshot = await board.snapshot(timeout)
  if (!isStarting(snapshot)) return snapshot
  for await (const update of board.watch(timeout)) {
    if (update.state === "live" && !isStarting(update.snapshot)) return update.snapshot
  }
  throw new Error("Timed out waiting for the Agent Board server to report tasks.")
}

if (process.argv.includes("--snapshot")) {
  try {
    const snapshot = await readSnapshot()
    const message = sourceError(snapshot)
    if (!snapshot.tasks.length && message) throw new Error(message)
    const now = Date.now()
    process.stdout.write([header, ...snapshot.tasks.map(row => format(row, now))].join("\n") + "\n")
  } catch (cause) {
    process.stderr.write(`Agent Board example: ${connectionError(cause.message)}\n`)
    process.exitCode = 1
  }
} else if (!process.stdin.isTTY || !process.stdout.isTTY) {
  process.stderr.write("Run the Agent Board example in an interactive terminal or pass --snapshot.\n")
  process.exitCode = 1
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
      const now = Date.now()
      text(frame, 0, 0, truncate(header, width), frame.theme.heading)
      rows.slice(first, first + Math.max(0, height - 3)).forEach((row, index) => {
        text(
          frame,
          0,
          index + 1,
          truncate(format(row, now), width),
          row.id === selected ? frame.theme.highlight : undefined,
        )
      })
      if (height > 1) text(frame, 0, height - 2, truncate(error || connection, width), frame.theme.muted)
      text(frame, 0, height - 1, truncate("↑↓/jk Select   Enter Open   q Quit", width), frame.theme.muted)
    },
    keys(key) {
      if (matchesShortcut(key, "q") && key.alone) {
        app.stop()
        return true
      }
      const index = rows.findIndex(row => row.id === selected)
      const up = matchesShortcut(key, "up") || matchesShortcut(key, "k")
      const down = matchesShortcut(key, "down") || matchesShortcut(key, "j")
      if (up || down) {
        const next = Math.min(rows.length - 1, Math.max(0, index + (up ? -1 : 1)))
        selected = rows[next]?.id
        return true
      }
      if (matchesShortcut(key, "enter") && key.event === "press" && rows[index]) {
        error = ""
        void board.open(rows[index].id, controller.signal).catch(cause => {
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
      const problem = update.state === "reconnecting" ? connectionError(update.error) : sourceError(update.snapshot)
      if (problem) connection = `Reconnecting · ${problem}`
      else connection = isStarting(update.snapshot) ? "Connecting…" : "Connected"
      if (update.snapshot) rows = update.snapshot.tasks
      if (!rows.some(row => row.id === selected)) selected = rows[0]?.id
      app.redraw()
    }
  })()
  const clock = setInterval(app.redraw, 1_000)
  try {
    process.exitCode = await app.done()
  } finally {
    clearInterval(clock)
    controller.abort()
    await watching
  }
}
