import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { defaultBoardPort } from "@agent-board/sdk"
import { RexBoard } from "./rex/index.js"
import { startBoardServer } from "./server.js"
import { createHerdrSource } from "./sources/herdr.js"
import { createRexSource } from "./sources/rex.js"
import { createVercelSource } from "./sources/vercel.js"

function refreshInterval(): number | undefined {
  const env = process.env
  if (env.AGENT_BOARD_REFRESH_INTERVAL_MS !== undefined) return Number(env.AGENT_BOARD_REFRESH_INTERVAL_MS)
  const root = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(homedir(), ".config")
  for (const directory of ["agent-board", "rex-board"]) {
    const path = join(root, directory, "config.json")
    try {
      const settings = JSON.parse(readFileSync(path, "utf8"))
      return settings.refreshIntervalMs
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(`${path}: ${(error as Error).message}`, { cause: error })
      }
    }
  }
}

try {
  const port = Number(process.env.AGENT_BOARD_PORT ?? defaultBoardPort)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("AGENT_BOARD_PORT must be an integer from 0 to 65535")
  const refreshIntervalMs = refreshInterval()
  const board = new RexBoard({
    hosts: process.argv.includes("--current-server") ? undefined : "saved",
    includeConversation: true,
    refreshIntervalMs,
  })
  const sources = [createRexSource(board)]
  if (process.env.BOARD_URL?.trim() || process.env.AGENT_BOARD_VERCEL === "1") {
    sources.push(createVercelSource({ threadUrl: process.env.AGENT_BOARD_VERCEL_THREAD_URL }))
  }
  const herdrSocket =
    process.env.AGENT_BOARD_HERDR_SOCKET || (process.env.HERDR_ENV === "1" ? process.env.HERDR_SOCKET_PATH : undefined)
  if (herdrSocket) sources.push(createHerdrSource(herdrSocket, refreshIntervalMs))
  const service = await startBoardServer(sources, port)
  process.stdout.write(`${service.url}\n`)
  const stop = () => void service.close()
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
} catch (error) {
  process.stderr.write(`Agent Board server: ${(error as Error).message}\n`)
  process.exitCode = 1
}
