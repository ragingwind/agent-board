import { RexBoard } from "@rex-board/sdk"
import { runApp } from "tui"
import { loadConfig } from "./config.js"
import { createDashboard } from "./dashboard.js"
import { layoutKeyInput, layoutKeyOutput } from "./terminal-keys.js"

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("Open Rex Board inside an interactive terminal.\n")
    process.exitCode = 1
    return
  }
  let config
  try {
    config = loadConfig()
  } catch (error) {
    process.stderr.write(`Rex Board: ${(error as Error).message}\n`)
    process.exitCode = 1
    return
  }
  const controller = new AbortController()
  const onSignal = () => app.stop()
  const board = new RexBoard({
    hosts: process.argv.includes("--current-server") ? undefined : "saved",
    refreshIntervalMs: config.refreshIntervalMs,
    includeConversation: true,
  })
  const dashboard = createDashboard({
    config,
    ownBlock: process.env.REX_BLOCK,
    ownServer: process.env.REX_SERVER || undefined,
    open: target => board.open(target, controller.signal),
    redraw: () => app.redraw(),
    quit: onSignal,
  })
  const app = runApp({
    view: dashboard.view,
    keys: dashboard.keys,
    input: layoutKeyInput(process.stdin),
    output: layoutKeyOutput(process.stdout),
  })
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
