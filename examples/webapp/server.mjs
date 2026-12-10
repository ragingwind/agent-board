import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import { once } from "node:events"
import { pipeline } from "node:stream/promises"
import { BoardClient } from "@agent-board/sdk"
import { detectBoardSource } from "@agent-board/sdk/config"
import { resolveBoardConnection } from "../../apps/terminal-board/dist/connection.js"

const port = Number(process.env.AGENT_BOARD_WEB_PORT ?? 4180)
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("AGENT_BOARD_WEB_PORT must be an integer from 1 to 65535")
}
const host = "127.0.0.1"
const connection = await resolveBoardConnection(detectBoardSource() ?? "all", false)
const board = new BoardClient({ url: connection.url, source: "all" })
const files = new Map([
  ["/", ["index.html", "text/html"]],
  ["/styles.css", ["styles.css", "text/css"]],
  ["/dashboard.mjs", ["dashboard.mjs", "text/javascript"]],
])

function event(data) {
  return `data: ${JSON.stringify(data)}\n\n`
}

async function stream(response) {
  response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
  response.flushHeaders()

  const controller = new AbortController()
  response.once("close", () => controller.abort())
  async function* updates() {
    for await (const update of board.watch(controller.signal)) yield event(update)
  }
  await pipeline(updates(), response, { signal: controller.signal })
}

const server = createServer(async (request, response) => {
  if (request.headers.host !== `${host}:${port}` && request.headers.host !== `localhost:${port}`) {
    response.writeHead(403).end()
    return
  }
  const path = request.url.split("?", 1)[0]
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET" }).end()
    return
  }

  try {
    if (path === "/events") {
      await stream(response)
    } else if (files.has(path)) {
      const [file, type] = files.get(path)
      const body = await readFile(new URL(`./public/${file}`, import.meta.url))
      response.writeHead(200, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store" }).end(body)
    } else {
      response.writeHead(404).end()
    }
  } catch (error) {
    if (response.destroyed) return
    if (response.headersSent) response.destroy(error)
    else response.writeHead(500).end("Cannot serve the dashboard")
  }
})

try {
  server.listen(port, host)
  await once(server, "listening")
} catch (error) {
  await connection.stop?.()
  throw error
}

async function stop() {
  server.close()
  server.closeAllConnections()
  await connection.stop?.()
}

process.once("SIGINT", stop)
process.once("SIGTERM", stop)
console.log(`http://${host}:${port}`)
