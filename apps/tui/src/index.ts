import { BoardClient, defaultBoardPort } from "@agent-board/sdk"
import { colorDepthOf, runApp } from "tui"
import { acceptsGraphicsQuery, graphicsQuery } from "./agent-icons.js"
import { type DashboardConfig, loadConfig } from "./config.js"
import { createDashboard } from "./dashboard.js"
import { layoutKeyInput, layoutKeyOutput } from "./terminal-keys.js"

async function main() {
  if (process.argv.includes("--help")) {
    process.stdout.write(
      `Usage: agent-board [--current-server]\nConnects to AGENT_BOARD_URL (default http://127.0.0.1:${defaultBoardPort}).\n`,
    )
    return
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("Open Agent Board inside an interactive terminal.\n")
    process.exitCode = 1
    return
  }
  let config: Readonly<DashboardConfig>
  try {
    config = loadConfig()
  } catch (error) {
    process.stderr.write(`Agent Board: ${(error as Error).message}\n`)
    process.exitCode = 1
    return
  }
  const controller = new AbortController()
  const onSignal = () => app.stop()
  const board = new BoardClient({
    url: process.env.AGENT_BOARD_URL,
    primaryOnly: process.argv.includes("--current-server"),
    origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT },
  })
  const dashboard = createDashboard({
    config,
    open: taskId => board.open(taskId, controller.signal),
    redraw: () => app.redraw(),
    quit: onSignal,
  })
  const probeGraphics =
    config.showIcons &&
    config.columns.some(column => column.id === "agent" && !column.hidden) &&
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
  process.once("SIGTERM", onSignal)
  process.once("SIGHUP", onSignal)
  const updates = (async () => {
    for await (const update of board.watch(controller.signal)) {
      dashboard.update(update)
    }
  })()
  try {
    process.exitCode = await app.done()
  } finally {
    controller.abort()
    await updates
    process.off("SIGTERM", onSignal)
    process.off("SIGHUP", onSignal)
  }
}

await main()
