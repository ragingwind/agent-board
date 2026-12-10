import { fork } from "node:child_process"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { BoardClient, defaultBoardPort, type BoardView } from "@agent-board/sdk"
import { readBoardEnv } from "@agent-board/sdk/config"

interface BoardConnection {
  url: string
  stop?: () => Promise<void>
}

async function hasBoard(url: string, view: BoardView): Promise<boolean> {
  try {
    const sources = await new BoardClient({ url }).sources(AbortSignal.timeout(500))
    return (
      Array.isArray(sources) &&
      sources.some(source => (source?.id === "rex" || source?.id === "herdr") && (view === "all" || source.id === view))
    )
  } catch {
    return false
  }
}

async function startServer(primaryOnly: boolean): Promise<BoardConnection> {
  const entry = fileURLToPath(import.meta.resolve("@agent-board/server/cli"))
  const child = fork(entry, primaryOnly ? ["--current-server"] : [], {
    env: { ...process.env, AGENT_BOARD_PORT: "0" },
    execArgv: [],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  })
  let stderr = ""
  child.stderr?.setEncoding("utf8").on("data", chunk => {
    stderr = (stderr + chunk).slice(-4096)
  })
  const exited = new Promise<void>(resolve => {
    child.once("exit", () => resolve())
    child.on("error", error => {
      stderr = error.message
      if (child.pid === undefined) resolve()
    })
  })
  async function stop() {
    if (child.connected) child.disconnect()
    const force = setTimeout(() => child.kill("SIGKILL"), 2_000)
    try {
      await exited
    } finally {
      clearTimeout(force)
    }
  }

  const timeout = AbortSignal.timeout(5_000)
  try {
    const url: unknown = await Promise.race([
      once(child, "message", { signal: timeout }).then(([message]) => message),
      exited.then(() => {
        throw new Error("agent-board-server exited during startup")
      }),
    ])
    if (typeof url !== "string") throw new Error("agent-board-server did not report its address")
    return { url, stop }
  } catch (error) {
    await stop()
    const reason = timeout.aborted ? "agent-board-server did not start within 5 seconds" : (error as Error).message
    throw new Error(stderr.trim() || reason, { cause: error })
  }
}

export async function resolveBoardConnection(view: BoardView, primaryOnly: boolean): Promise<BoardConnection> {
  const configured = readBoardEnv("URL")
  if (configured !== undefined) return { url: configured }

  const port = Number(readBoardEnv("PORT") ?? defaultBoardPort)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("AGENT_BOARD_PORT must be an integer from 0 to 65535")
  const local = `http://127.0.0.1:${port}`
  if (port !== 0 && (await hasBoard(local, view))) return { url: local }
  return startServer(primaryOnly)
}
