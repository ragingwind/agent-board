import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { type BoardOrigin, type BoardTask, type BoardUpdate, defaultBoardPort } from "@agent-board/sdk"
import type { BoardSource, SourceScope } from "./source.js"

interface SourceState {
  source: BoardSource
  update?: BoardUpdate<BoardTask>
  subscribers: Map<ServerResponse, SourceScope>
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  response.end(JSON.stringify(value))
}

function scopeOf(url: URL): SourceScope {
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

export async function startBoardServer(sources: readonly BoardSource[], port = defaultBoardPort) {
  const controller = new AbortController()
  const states = new Map<string, SourceState>(
    sources.map(source => [source.info.id, { source, subscribers: new Map() }]),
  )

  function current(state: SourceState, scope: SourceScope): BoardUpdate<BoardTask> | undefined {
    const scoped = state.source.view?.(scope)
    const update =
      scoped && state.update?.state === "reconnecting"
        ? { ...state.update, snapshot: scoped.snapshot }
        : (scoped ?? state.update)
    if (!update?.snapshot) return update
    return { ...update, snapshot: { ...update.snapshot, source: state.source.info } }
  }

  function send(state: SourceState, response: ServerResponse, scope: SourceScope): void {
    const update = current(state, scope)
    if (response.writableLength > 1024 * 1024) response.destroy()
    else if (update) response.write(`data: ${JSON.stringify(update)}\n\n`)
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost")
      if (request.method === "GET" && url.pathname === "/v1/sources") {
        json(response, 200, { sources: sources.map(source => source.info) })
        return
      }
      const id = url.searchParams.get("source") ?? "rex"
      const state = states.get(id)
      if (!state) {
        json(response, 404, { error: `Board source ${JSON.stringify(id)} is not configured` })
        return
      }
      const scope = id === "rex" ? scopeOf(url) : {}
      if (request.method === "GET" && url.pathname === "/v1/tasks") {
        const view = current(state, scope)
        if (view?.snapshot) json(response, 200, view.snapshot)
        else
          json(response, 503, {
            error: view?.state === "reconnecting" ? view.error : `Waiting for ${state.source.info.label} data`,
          })
      } else if (request.method === "GET" && url.pathname === "/v1/events") {
        response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
        response.flushHeaders()
        state.subscribers.set(response, scope)
        response.once("close", () => state.subscribers.delete(response))
        send(state, response, scope)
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
        const task = current(state, { primaryOnly: scope.primaryOnly })?.snapshot?.tasks.find(
          task => task.id === payload.taskId,
        )
        if (!task) {
          json(response, 404, { error: "Task is no longer available" })
          return
        }
        if (task.openable === false || !state.source.open) {
          json(response, 409, { error: "This task has no open target" })
          return
        }
        const disconnected = new AbortController()
        response.once("close", () => disconnected.abort())
        try {
          const action = await state.source.open(
            payload.taskId,
            id === "rex" ? payload.origin : undefined,
            scope,
            AbortSignal.any([controller.signal, disconnected.signal]),
          )
          if (action) json(response, 200, action)
          else response.writeHead(204).end()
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
    for (const state of states.values()) {
      for (const response of state.subscribers.keys()) response.write(": keepalive\n\n")
    }
  }, 15_000)
  const updates = [...states.values()].map(async state => {
    try {
      for await (const update of state.source.watch(controller.signal)) {
        state.update = update
        for (const [response, scope] of state.subscribers) send(state, response, scope)
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        state.update = { state: "reconnecting", snapshot: state.update?.snapshot, error: (error as Error).message }
        for (const [response, scope] of state.subscribers) send(state, response, scope)
      }
    }
  })

  return {
    url: `http://127.0.0.1:${address.port}`,
    async close() {
      controller.abort()
      clearInterval(heartbeat)
      const closed = new Promise<void>(resolve => server.close(() => resolve()))
      server.closeAllConnections()
      await Promise.all([closed, ...updates])
    },
  }
}
