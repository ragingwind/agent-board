import { join } from "node:path"
import { defaultBoardPort } from "@terminal-board/sdk"
import { configRoot, detectBoardSource, readBoardEnv, readBoardSettings } from "@terminal-board/sdk/config"
import { RexBoard } from "./rex/index.js"
import { startBoardServer } from "./server.js"
import { createHerdrSource } from "./sources/herdr.js"
import { createRexSource } from "./sources/rex.js"

try {
  const port = Number(readBoardEnv("PORT") ?? defaultBoardPort)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("TERMINAL_BOARD_PORT must be an integer from 0 to 65535")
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
            hosts: process.argv.includes("--current-server") ? undefined : "saved",
            includeConversation: true,
            refreshIntervalMs,
          }),
        )
  const service = await startBoardServer([source], port)
  process.stdout.write(`${service.url}\n`)
  const stop = () => void service.close()
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
} catch (error) {
  process.stderr.write(`Terminal Board server: ${(error as Error).message}\n`)
  process.exitCode = 1
}
