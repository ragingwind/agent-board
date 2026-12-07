import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { type BoardOrigin, defaultBoardPort } from "@agent-board/sdk"
import { createBoardProjection, type ViewScope } from "./projection.js"
import type { RexBoard } from "./rex/index.js"

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  response.end(JSON.stringify(value))
}

function scopeOf(url: URL): ViewScope {
  return {
    primaryOnly: url.searchParams.get("scope") === "primary",
    originBlock: url.searchParams.get("originBlock") ?? undefined,
  }
}

async function openRequest(request: IncomingMessage): Promise<{ taskId: string; origin?: BoardOrigin }> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 8192) throw new Error("Open request is too large")
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  if (typeof body?.taskId !== "string" || !body.taskId) throw new Error("A task ID is required")
  const origin = body.origin
  if (origin !== undefined && (origin === null || typeof origin !== "object" || Array.isArray(origin))) {
    throw new Error("Invalid origin")
  }
  if (origin?.blockId !== undefined && (typeof origin.blockId !== "string" || !origin.blockId.startsWith("block:"))) {
    throw new Error("Invalid origin block ID")
  }
  if (origin?.clientId !== undefined && (typeof origin.clientId !== "string" || !origin.clientId)) {
    throw new Error("Invalid Rex client")
  }
  return { taskId: body.taskId, origin }
}

export async function startBoardServer(board: Pick<RexBoard, "watch" | "open">, port = defaultBoardPort) {
  const controller = new AbortController()
  const projection = createBoardProjection()
  const subscribers = new Map<ServerResponse, ViewScope>()

  function send(response: ServerResponse, scope: ViewScope): void {
    const update = projection.view(scope)
    if (response.writableLength > 1024 * 1024) response.destroy()
    else if (update) response.write(`data: ${JSON.stringify(update)}\n\n`)
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost")
      const scope = scopeOf(url)
      if (request.method === "GET" && url.pathname === "/v1/tasks") {
        const current = projection.view(scope)
        if (current?.snapshot) json(response, 200, current.snapshot)
        else json(response, 503, { error: current?.state === "reconnecting" ? current.error : "Waiting for Rex data" })
      } else if (request.method === "GET" && url.pathname === "/v1/events") {
        response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
        response.flushHeaders()
        subscribers.set(response, scope)
        response.once("close", () => subscribers.delete(response))
        send(response, scope)
      } else if (request.method === "POST" && url.pathname === "/v1/open") {
        if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
          json(response, 415, { error: "Expected application/json" })
          return
        }
        let payload: Awaited<ReturnType<typeof openRequest>>
        try {
          payload = await openRequest(request)
        } catch (error) {
          if (!response.destroyed) json(response, 400, { error: (error as Error).message })
          return
        }
        const target = projection.target(payload.taskId, scope)
        if (!target) {
          json(response, 404, { error: "Task is no longer available" })
          return
        }
        const disconnected = new AbortController()
        response.once("close", () => disconnected.abort())
        try {
          await board.open(target, AbortSignal.any([controller.signal, disconnected.signal]), {
            blockId: projection.originBlock(target.server, payload.origin?.blockId),
            clientId: payload.origin?.clientId,
          })
          response.writeHead(204).end()
        } catch (error) {
          if (!response.destroyed) json(response, 502, { error: (error as Error).message })
        }
      } else {
        json(response, 404, { error: "Unknown Agent Board endpoint" })
      }
    } catch (error) {
      if (response.headersSent) response.destroy()
      else json(response, 500, { error: (error as Error).message })
    }
  })

  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Agent Board server has no TCP address")

  const heartbeat = setInterval(() => {
    for (const response of subscribers.keys()) response.write(": keepalive\n\n")
  }, 15_000)
  const updates = (async () => {
    try {
      for await (const update of board.watch(controller.signal)) {
        projection.receive(update)
        for (const [response, scope] of subscribers) send(response, scope)
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        projection.receive({ state: "reconnecting", error: (error as Error).message })
        for (const [response, scope] of subscribers) send(response, scope)
      }
    }
  })()

  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      controller.abort()
      clearInterval(heartbeat)
      const closed = new Promise<void>(resolve => server.close(() => resolve()))
      server.closeAllConnections()
      await Promise.all([closed, updates])
    },
  }
}
