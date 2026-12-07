import { BoardClient, defaultBoardPort } from "@terminal-board/sdk"
import { detectBoardSource, readBoardEnv } from "@terminal-board/sdk/config"
import { colorDepthOf, runApp } from "tui"
import { acceptsGraphicsQuery, graphicsQuery } from "./agent-icons.js"
import { type DashboardConfig, loadConfig } from "./config.js"
import { createDashboard } from "./dashboard.js"
import { layoutKeyInput, layoutKeyOutput } from "./terminal-keys.js"

const usage = `Usage: terminal-board [--current-server]\nConnects to TERMINAL_BOARD_URL (default http://127.0.0.1:${defaultBoardPort}).\n`

function parseArgs(args: readonly string[]) {
  let primaryOnly = false
  let help = false
  for (const arg of args) {
    if (arg === "--help" || arg === "-h") help = true
    else if (arg === "--current-server") primaryOnly = true
    else throw new Error(`Unknown option: ${arg}`)
  }
  return { primaryOnly, help } as const
}

async function main() {
  let args: ReturnType<typeof parseArgs>
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`Terminal Board: ${(error as Error).message}\n${usage}`)
    process.exitCode = 2
    return
  }
  if (args.help) {
    process.stdout.write(usage)
    return
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("Open Terminal Board inside an interactive terminal.\n")
    process.exitCode = 1
    return
  }
  let config: Readonly<DashboardConfig>
  try {
    config = loadConfig()
  } catch (error) {
    process.stderr.write(`Terminal Board: ${(error as Error).message}\n`)
    process.exitCode = 1
    return
  }
  const controller = new AbortController()
  const onSignal = () => app.stop()
  const board = new BoardClient({
    url: readBoardEnv("URL"),
    source: detectBoardSource() ?? "all",
    primaryOnly: args.primaryOnly,
    origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT },
  })
  const { signal } = controller
  const dashboard = createDashboard({
    config,
    open: taskId => board.open(taskId, signal),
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
    for await (const update of board.watch(signal)) {
      if (signal.aborted) break
      dashboard.update(update)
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
