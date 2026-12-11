import { join } from "node:path"
import { parseArgs } from "node:util"
import { defaultBoardPort } from "@agent-board/sdk"
import { configRoot, detectBoardSource, readBoardEnv, readBoardSettings, stateRoot } from "@agent-board/sdk/config"
import { RexBoard } from "./rex/index.js"
import { startBoardServer } from "./server.js"
import { createHerdrSource } from "./sources/herdr.js"
import { createRexSource } from "./sources/rex.js"

const usage = `Usage: agent-board-server [--current-server]\nStarts the Agent Board HTTP server (default http://127.0.0.1:${defaultBoardPort}).\n`

async function main() {
  const { values } = parseArgs({
    options: {
      "current-server": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  })
  if (values.help) {
    process.stdout.write(usage)
    return
  }
  const port = Number(readBoardEnv("PORT") ?? defaultBoardPort)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("AGENT_BOARD_PORT must be an integer from 0 to 65535")
  const { settings } = readBoardSettings()
  const refresh = readBoardEnv("REFRESH_INTERVAL_MS")
  const refreshIntervalMs = refresh === undefined ? settings.refreshIntervalMs : Number(refresh)
  if (
    refreshIntervalMs !== undefined &&
    (typeof refreshIntervalMs !== "number" ||
      !Number.isSafeInteger(refreshIntervalMs) ||
      refreshIntervalMs < 1 ||
      refreshIntervalMs > 2_147_483_647)
  )
    throw new RangeError("refreshIntervalMs must be an integer from 1 to 2147483647")
  const source =
    detectBoardSource() === "herdr"
      ? createHerdrSource(
          readBoardEnv("HERDR_SOCKET") || process.env.HERDR_SOCKET_PATH || join(configRoot(), "herdr", "herdr.sock"),
          refreshIntervalMs,
        )
      : createRexSource(
          new RexBoard({
            hosts: values["current-server"] ? undefined : "saved",
            includeConversation: true,
            refreshIntervalMs,
          }),
        )
  const inboxPath =
    readBoardEnv("INBOX_PATH") ||
    (typeof settings.inboxPath === "string" && settings.inboxPath.trim()
      ? settings.inboxPath.trim()
      : join(stateRoot(), "agent-board", "inbox.jsonl"))
  const maxInboxEntries = settings.maxInboxEntries
  if (
    maxInboxEntries !== undefined &&
    (typeof maxInboxEntries !== "number" || !Number.isSafeInteger(maxInboxEntries) || maxInboxEntries < 1)
  ) {
    throw new RangeError("maxInboxEntries must be a positive integer")
  }
  const service = await startBoardServer([source], port, { inboxPath, maxInboxEntries })
  const stop = () => void service.close()
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
  if (process.send) {
    process.once("disconnect", stop)
    if (!process.connected) {
      await service.close()
      return
    }
    process.send(service.url, undefined, undefined, error => {
      if (error && process.connected) stop()
    })
  }
  process.stdout.write(`${service.url}\n`)
}

try {
  await main()
} catch (error) {
  process.stderr.write(`Agent Board server: ${(error as Error).message}\n`)
  process.exitCode = 1
}
