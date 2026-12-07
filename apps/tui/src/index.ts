import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { BoardClient, type BoardSourceId, type BoardSourceInfo, defaultBoardPort } from "@agent-board/sdk"
import { colorDepthOf, runApp } from "tui"
import { acceptsGraphicsQuery, graphicsQuery } from "./agent-icons.js"
import { type DashboardConfig, loadConfig } from "./config.js"
import { createDashboard } from "./dashboard.js"
import { layoutKeyInput, layoutKeyOutput } from "./terminal-keys.js"

const execute = promisify(execFile)
const usage = `Usage: agent-board [rex|vercel|herdr] [--current-server]\nConnects to AGENT_BOARD_URL (default http://127.0.0.1:${defaultBoardPort}).\n`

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
  return { source: source ?? "rex", primaryOnly, help } as const
}

async function openUrl(value: string, signal: AbortSignal): Promise<void> {
  const url = new URL(value)
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("The task link must use HTTP or HTTPS")
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open"
  await execute(command, [url.href], { signal })
}

async function main() {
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
  const clientOptions = {
    url: process.env.AGENT_BOARD_URL,
    primaryOnly: args.primaryOnly,
    origin: { blockId: process.env.REX_BLOCK, clientId: process.env.REX_CLIENT },
  }
  let catalog: readonly BoardSourceInfo[] = []
  let requestingCatalog = false
  function loadSources() {
    if (requestingCatalog || controller.signal.aborted) return
    requestingCatalog = true
    void new BoardClient(clientOptions)
      .sources(controller.signal)
      .then(sources => {
        catalog = sources
        if (!controller.signal.aborted) app.redraw()
      })
      .catch(() => {})
      .finally(() => {
        requestingCatalog = false
      })
  }

  function createSession(source: BoardSourceId) {
    const board = new BoardClient({ ...clientOptions, source })
    const viewing = new AbortController()
    const signal = AbortSignal.any([controller.signal, viewing.signal])
    const dashboard = createDashboard({
      config,
      sources: { current: source, list: () => catalog, select: selectSource },
      async open(taskId) {
        const action = await board.openAction(taskId, signal)
        if (!signal.aborted && action?.kind === "url") await openUrl(action.url, signal)
      },
      redraw: () => {
        if (!signal.aborted) app.redraw()
      },
      quit: onSignal,
    })
    return {
      dashboard,
      abort: () => viewing.abort(),
      async watch() {
        for await (const update of board.watch(signal)) {
          if (signal.aborted) return
          dashboard.update(update)
          if (catalog.length === 0) loadSources()
        }
      },
    }
  }

  let session = createSession(args.source)
  const watchers = new Set<Promise<void>>()
  function watchSession(current: typeof session) {
    const watching = current.watch().finally(() => watchers.delete(watching))
    watchers.add(watching)
  }
  function selectSource(source: BoardSourceId) {
    session.abort()
    session = createSession(source)
    app.redraw()
    watchSession(session)
  }
  const probeGraphics =
    config.showIcons &&
    config.columns.some(column => column.id === "agent" && !column.hidden) &&
    colorDepthOf(process.env) === "truecolor" &&
    process.env.TERM?.toLowerCase() !== "dumb"
  const app = runApp({
    view: frame => session.dashboard.view(frame),
    keys(key, frame) {
      if (probeGraphics && acceptsGraphicsQuery(key)) {
        frame.graphics = true
        return true
      }
      return session.dashboard.keys(key, frame)
    },
    input: layoutKeyInput(process.stdin),
    output: layoutKeyOutput(process.stdout),
  })
  if (probeGraphics && !app.frame.graphics) process.stdout.write(graphicsQuery)
  process.once("SIGTERM", onSignal)
  process.once("SIGHUP", onSignal)
  loadSources()
  watchSession(session)
  try {
    process.exitCode = await app.done()
  } finally {
    controller.abort()
    await Promise.all(watchers)
    process.off("SIGTERM", onSignal)
    process.off("SIGHUP", onSignal)
  }
}

await main()
