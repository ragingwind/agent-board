import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { BoardClient, type BoardSourceId, defaultBoardPort } from "@agent-board/sdk"
import { colorDepthOf, runApp } from "tui"
import { acceptsGraphicsQuery, graphicsQuery } from "./agent-icons.js"
import { configureBoardSources } from "./board-command.js"
import { type DashboardConfig, loadConfig } from "./config.js"
import { createDashboard } from "./dashboard.js"
import { layoutKeyInput, layoutKeyOutput } from "./terminal-keys.js"

const execute = promisify(execFile)
const usage = `Usage: agent-board [rex|vercel|herdr] [--current-server]\n       agent-browser board <add|list|remove>\nConnects to AGENT_BOARD_URL (default http://127.0.0.1:${defaultBoardPort}).\n`

function parseArgs(args: readonly string[]) {
  let source: BoardSourceId | undefined
  let primaryOnly = false
  let help = false
  for (const arg of args) {
    if (arg === "--help" || arg === "-h") help = true
    else if (arg === "--current-server") primaryOnly = true
    else if (arg === "rex" || arg === "vercel" || arg === "herdr") {
      if (source) throw new Error("Select one board source")
      source = arg
    } else {
      throw new Error(`Unknown board source or option: ${arg}`)
    }
  }
  return { source, primaryOnly, help } as const
}

async function openUrl(value: string, signal: AbortSignal): Promise<void> {
  const url = new URL(value)
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("The task link must use HTTP or HTTPS")
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open"
  await execute(command, [url.href], { signal })
}

async function main() {
  if (process.argv[2] === "board") {
    try {
      configureBoardSources(process.argv.slice(3))
    } catch (error) {
      process.stderr.write(`Agent Board: ${(error as Error).message}\n`)
      process.exitCode = 2
    }
    return
  }
  let args: ReturnType<typeof parseArgs>
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`Agent Board: ${(error as Error).message}\n${usage}`)
    process.exitCode = 2
    return
  }
  if (args.help) {
    process.stdout.write(usage)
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
    source: "all",
    primaryOnly: args.primaryOnly,
    origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT },
  })
  const { signal } = controller
  const dashboard = createDashboard({
    config,
    aggregate: { initialSource: args.source },
    async open(taskId) {
      const action = await board.openAction(taskId, signal)
      if (!signal.aborted && action?.kind === "url") await openUrl(action.url, signal)
    },
    redraw: () => {
      if (!signal.aborted) app.redraw()
    },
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
  const watching = (async () => {
    for await (const update of board.watch(signal)) {
      if (signal.aborted) break
      dashboard.update(update)
    }
  })()
  try {
    process.exitCode = await app.done()
  } finally {
    controller.abort()
    await watching
    process.off("SIGTERM", onSignal)
    process.off("SIGHUP", onSignal)
  }
}

await main()
