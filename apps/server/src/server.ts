import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import {
  type BoardOrigin,
  type BoardSourceConnection,
  type BoardTask,
  type BoardUpdate,
  type HostConnection,
  type SourcedBoardTask,
  defaultBoardPort,
} from "@terminal-board/sdk"
import type { BoardSource, SourceScope } from "./source.js"
import { trackTaskTiming } from "./task-timing.js"

interface SourceState {
  source: BoardSource
  update?: BoardUpdate<BoardTask>
  timedTasks: ReadonlyMap<string, BoardTask>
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
    sources.map(source => [source.info.id, { source, timedTasks: new Map(), subscribers: new Map() }]),
  )
  const allSubscribers = new Map<ServerResponse, SourceScope>()

  function current(state: SourceState, scope: SourceScope): BoardUpdate<BoardTask> | undefined {
    const scoped = state.source.view?.(scope)
    const update =
      scoped && state.update?.state === "reconnecting"
        ? { ...state.update, snapshot: scoped.snapshot }
        : (scoped ?? state.update)
    if (!update?.snapshot) return update
    const tasks = update.snapshot.tasks.map(task => {
      const timing = state.timedTasks.get(task.id)
      if (!timing) return task
      const { updatedAt, startedAt, finishedAt } = timing
      return { ...task, updatedAt, startedAt, finishedAt }
    })
    return { ...update, snapshot: { ...update.snapshot, tasks, source: state.source.info } }
  }

  function combined(scope: SourceScope, changed?: SourceState): BoardUpdate<SourcedBoardTask> {
    const tasks: SourcedBoardTask[] = []
    const connections: BoardSourceConnection[] = []
    const hosts: HostConnection[] = []
    const ownerChangedIds: string[] = []
    let hostDiscoveryError: string | undefined
    for (const state of states.values()) {
      const id = state.source.info.id
      const update = current(state, id === "rex" ? scope : {})
      const reconnecting = update?.state === "reconnecting"
      connections.push({
        ...state.source.info,
        state: update?.state ?? "connecting",
        error: reconnecting ? update.error : undefined,
      })
      hostDiscoveryError ??= update?.snapshot?.hostDiscoveryError
      hosts.push(...(update?.snapshot?.hosts ?? []))
      for (const task of update?.snapshot?.tasks ?? []) {
        tasks.push({ ...task, id: `${id}:${task.id}`, source: id, reconnecting: reconnecting || task.reconnecting })
      }
      if (state === changed && update?.state === "live") {
        ownerChangedIds.push(...update.ownerChangedIds.map(taskId => `${id}:${taskId}`))
      }
    }
    return { state: "live", snapshot: { tasks, sources: connections, hosts, hostDiscoveryError }, ownerChangedIds }
  }

  function send(response: ServerResponse, update: BoardUpdate<BoardTask> | undefined): void {
    if (response.writableLength > 1024 * 1024) response.destroy()
    else if (update) response.write(`data: ${JSON.stringify(update)}\n\n`)
  }

  function publish(state: SourceState): void {
    for (const [response, scope] of state.subscribers) send(response, current(state, scope))
    for (const [response, scope] of allSubscribers) send(response, combined(scope, state))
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
      if (id !== "all" && !state) {
        json(response, 404, { error: `Board source ${JSON.stringify(id)} is not configured` })
        return
      }
      const scope = id === "rex" || id === "all" ? scopeOf(url) : {}
      if (request.method === "GET" && url.pathname === "/v1/tasks") {
        const view = state ? current(state, scope) : combined(scope)
        if (view?.snapshot) json(response, 200, view.snapshot)
        else
          json(response, 503, {
            error: view?.state === "reconnecting" ? view.error : `Waiting for ${state?.source.info.label} data`,
          })
      } else if (request.method === "GET" && url.pathname === "/v1/events") {
        response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" })
        response.flushHeaders()
        const subscribers = state?.subscribers ?? allSubscribers
        subscribers.set(response, scope)
        response.once("close", () => subscribers.delete(response))
        send(response, state ? current(state, scope) : combined(scope))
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
        const separator = payload.taskId.indexOf(":")
        const target = state ?? (separator > 0 ? states.get(payload.taskId.slice(0, separator)) : undefined)
        const taskId = state ? payload.taskId : payload.taskId.slice(separator + 1)
        const targetScope = target?.source.info.id === "rex" ? scope : {}
        const task =
          target &&
          current(target, { primaryOnly: targetScope.primaryOnly })?.snapshot?.tasks.find(task => task.id === taskId)
        if (!target || !task) {
          json(response, 404, { error: "Task is no longer available" })
          return
        }
        if (task.openable === false || !target.source.open) {
          json(response, 409, { error: "This task has no open target" })
          return
        }
        const disconnected = new AbortController()
        response.once("close", () => disconnected.abort())
        try {
          const action = await target.source.open(
            taskId,
            target.source.info.id === "rex" ? payload.origin : undefined,
            targetScope,
            AbortSignal.any([controller.signal, disconnected.signal]),
          )
          if (action) json(response, 200, action)
          else response.writeHead(204).end()
        } catch (error) {
          if (!response.destroyed) json(response, 502, { error: (error as Error).message })
        }
      } else {
        json(response, 404, { error: "Unknown Terminal Board endpoint" })
      }
    } catch (error) {
      if (response.headersSent) response.destroy()
      else json(response, 500, { error: (error as Error).message })
    }
  })

  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Terminal Board server has no TCP address")

  const heartbeat = setInterval(() => {
    for (const response of allSubscribers.keys()) response.write(": keepalive\n\n")
    for (const state of states.values()) {
      for (const response of state.subscribers.keys()) response.write(": keepalive\n\n")
    }
  }, 15_000)
  const updates = [...states.values()].map(async state => {
    try {
      for await (const update of state.source.watch(controller.signal)) {
        if (update.state === "live") {
          state.timedTasks = trackTaskTiming(update.snapshot.tasks, state.timedTasks, state.update)
        }
        state.update =
          update.state === "reconnecting" && !update.snapshot ? { ...update, snapshot: state.update?.snapshot } : update
        publish(state)
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        state.update = { state: "reconnecting", snapshot: state.update?.snapshot, error: (error as Error).message }
        publish(state)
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
