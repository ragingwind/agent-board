import { BoardClient, defaultBoardPort, type BoardView } from "@agent-board/sdk"
import { detectBoardSource } from "@agent-board/sdk/config"
import { colorDepthOf, runApp } from "tui"
import { acceptsGraphicsQuery, graphicsQuery } from "./agent-icons.js"
import { type DashboardConfig, loadConfig } from "./config.js"
import { resolveBoardConnection } from "./connection.js"
import { createDashboard, formatTerminalNotification } from "./dashboard.js"
import { layoutKeyInput, layoutKeyOutput } from "./terminal-keys.js"

const usage = `Usage: agent-board [--current-server] [--version]\nConnects to AGENT_BOARD_URL or a local Agent Board server (default port ${defaultBoardPort}). Starts a local server when needed.\n`

function parseArgs(args: readonly string[]) {
  let primaryOnly = false
  let help = false
  let version = false
  for (const arg of args) {
    if (arg === "--help" || arg === "-h") help = true
    else if (arg === "--version") version = true
    else if (arg === "--current-server") primaryOnly = true
    else throw new Error(`Unknown option: ${arg}`)
  }
  return { primaryOnly, help, version } as const
}

async function main() {
  let args: ReturnType<typeof parseArgs>
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`agent-board: ${(error as Error).message}\n${usage}`)
    process.exitCode = 2
    return
  }
  if (args.help) {
    process.stdout.write(usage)
    return
  }
  if (args.version) {
    process.stdout.write(`${process.env.AGENT_BOARD_VERSION ?? "unknown"}\n`)
    return
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("Run agent-board inside an interactive terminal.\n")
    process.exitCode = 1
    return
  }
  try {
    const config = loadConfig()
    const source = detectBoardSource() ?? "all"
    const connection = await resolveBoardConnection(source, args.primaryOnly)
    try {
      const board = new BoardClient({
        url: connection.url,
        source,
        primaryOnly: args.primaryOnly,
        origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT },
      })
      await runDashboard(config, board)
    } finally {
      await connection.stop?.()
    }
  } catch (error) {
    process.stderr.write(`agent-board: ${(error as Error).message}\n`)
    process.exitCode = 1
  }
}

async function runDashboard(config: Readonly<DashboardConfig>, board: BoardClient<BoardView>) {
  const controller = new AbortController()
  const onSignal = () => app.stop()
  const { signal } = controller
  const dashboard = createDashboard({
    config,
    open: taskId => board.open(taskId, signal),
    markInboxRead: input => board.markInboxRead(input, signal),
    dismissInbox: input => board.dismissInbox(input, signal),
    notify(entry) {
      const sequence = formatTerminalNotification(entry, config.notifications)
      if (sequence) process.stdout.write(sequence)
    },
    redraw: () => {
      if (!signal.aborted) app.redraw()
    },
    quit: onSignal,
  })
  const probeGraphics =
    config.showIcons &&
    config.columns.some(column => column.id === "source" && !column.hidden && !column.agentHidden) &&
    colorDepthOf(process.env) === "truecolor" &&
    process.env.TERM?.toLowerCase() !== "dumb"
  const app = runApp({
    view: dashboard.view,
    keys(key, frame) {
      if (probeGraphics && acceptsGraphicsQuery(key)) {
        frame.graphics = true
        return true
      }
      return dashboard.keys(key, frame)
    },
    input: layoutKeyInput(process.stdin),
    output: layoutKeyOutput(process.stdout),
  })
  if (probeGraphics && !app.frame.graphics) process.stdout.write(graphicsQuery)
  const clock = setInterval(app.redraw, 1_000)
  process.once("SIGTERM", onSignal)
  process.once("SIGHUP", onSignal)
  const watching = (async () => {
    let resolvedSession = false
    for await (const update of board.watch(signal)) {
      if (signal.aborted) break
      dashboard.update(update)
      if (!resolvedSession && update.state === "live") {
        resolvedSession = true
        void board
          .inbox(signal)
          .then(({ currentSession }) => {
            if (!signal.aborted && currentSession) dashboard.setCurrentSession(currentSession)
          })
          .catch(() => undefined)
      }
    }
  })()
  try {
    process.exitCode = await app.done()
  } finally {
    clearInterval(clock)
    controller.abort()
    await watching
    process.off("SIGTERM", onSignal)
    process.off("SIGHUP", onSignal)
  }
}

await main()
