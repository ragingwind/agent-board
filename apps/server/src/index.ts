import { join } from "node:path"
import { type BoardSourceId, defaultBoardPort } from "@agent-board/sdk"
import { type BoardSourceSetting, configRoot, parseBoardSources, readBoardSettings } from "@agent-board/sdk/config"
import { RexBoard } from "./rex/index.js"
import { startBoardServer } from "./server.js"
import { createHerdrSource } from "./sources/herdr.js"
import { createRexSource } from "./sources/rex.js"
import { createVercelSource } from "./sources/vercel.js"

try {
  const port = Number(process.env.AGENT_BOARD_PORT ?? defaultBoardPort)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("AGENT_BOARD_PORT must be an integer from 0 to 65535")
  const { settings } = readBoardSettings()
  const refresh = process.env.AGENT_BOARD_REFRESH_INTERVAL_MS
  const refreshIntervalMs = refresh === undefined ? settings.refreshIntervalMs : Number(refresh)
  if (
    refreshIntervalMs !== undefined &&
    (typeof refreshIntervalMs !== "number" ||
      !Number.isSafeInteger(refreshIntervalMs) ||
      refreshIntervalMs < 1 ||
      refreshIntervalMs > 2_147_483_647)
  )
    throw new RangeError("refreshIntervalMs must be an integer from 1 to 2147483647")
  const herdrSocket =
    process.env.AGENT_BOARD_HERDR_SOCKET || (process.env.HERDR_ENV === "1" ? process.env.HERDR_SOCKET_PATH : undefined)
  const legacySources: BoardSourceId[] = ["rex"]
  if (process.env.BOARD_URL?.trim() || process.env.AGENT_BOARD_VERCEL === "1") legacySources.push("vercel")
  if (herdrSocket) legacySources.push("herdr")
  const registered = parseBoardSources(settings.boardSources === undefined ? legacySources : settings.boardSources)
  const adapters = {
    rex: () =>
      createRexSource(
        new RexBoard({
          hosts: process.argv.includes("--current-server") ? undefined : "saved",
          includeConversation: true,
          refreshIntervalMs,
        }),
      ),
    herdr: () => createHerdrSource(herdrSocket ?? join(configRoot(), "herdr", "herdr.sock"), refreshIntervalMs),
    vercel: ({ url }: BoardSourceSetting) =>
      createVercelSource({
        threadUrl: process.env.AGENT_BOARD_VERCEL_THREAD_URL,
        boardUrl: url,
      }),
  }
  const service = await startBoardServer(
    registered.map(source => adapters[source.id](source)),
    port,
  )
  process.stdout.write(`${service.url}\n`)
  const stop = () => void service.close()
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
} catch (error) {
  process.stderr.write(`Agent Board server: ${(error as Error).message}\n`)
  process.exitCode = 1
}
