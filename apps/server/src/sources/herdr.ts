import { createHash } from "node:crypto"
import { createConnection } from "node:net"
import { setTimeout as sleep } from "node:timers/promises"
import type { BoardSnapshot, BoardSourceInfo, BoardTask } from "@terminal-board/sdk"
import type { BoardSource } from "../source.js"

type JsonObject = Record<string, unknown>

const info: BoardSourceInfo = {
  id: "herdr",
  label: "Herdr",
  states: [
    { id: "idle", shortcut: "i" },
    { id: "working", shortcut: "w" },
    { id: "blocked", shortcut: "b" },
    { id: "done", shortcut: "d" },
    { id: "unknown", shortcut: "u" },
  ],
}

const topologyEvents = [
  "workspace.closed",
  "workspace.renamed",
  "tab.closed",
  "tab.moved",
  "tab.renamed",
  "pane.created",
  "pane.updated",
  "pane.closed",
  "pane.moved",
  "pane.exited",
  "pane.agent_detected",
].map(type => ({ type }))

const requestId = "terminal-board"
const requestTimeoutMs = 5_000
const maxLineLength = 8 * 1024 * 1024

function object(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined
}

function displayText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function records(value: unknown): JsonObject[] {
  if (!Array.isArray(value) || !value.every(item => object(item))) throw new Error("Invalid Herdr snapshot")
  return value as JsonObject[]
}

interface Subscription {
  event: () => void
  disconnected: (error: Error) => void
}

function connect(path: string, method: string, params: JsonObject, signal: AbortSignal, subscription?: Subscription) {
  signal.throwIfAborted()
  const socket = createConnection(path)
  socket.setEncoding("utf8")
  const result = Promise.withResolvers<JsonObject>()
  let buffer = ""
  let acknowledged = false
  let closed = false
  const timeout = setTimeout(() => close(new Error("Herdr request timed out")), requestTimeoutMs)
  const abort = () => close(new Error("Herdr request aborted"))

  function close(error?: Error) {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    signal.removeEventListener("abort", abort)
    socket.destroy()
    if (!acknowledged) result.reject(error ?? new Error("Herdr connection closed"))
    else if (error) subscription?.disconnected(error)
  }

  function receive(line: string): void {
    const message = object(JSON.parse(line))
    if (typeof message?.event === "string" && acknowledged && subscription) {
      subscription.event()
      return
    }
    if (message?.id !== requestId) throw new Error("Invalid Herdr response")
    const error = object(message.error)
    if (error) {
      throw new Error(error.code === "events_lost" ? "Herdr event history expired" : "Herdr rejected the request")
    }
    const response = object(message.result)
    if (!response || acknowledged || (subscription && response.type !== "subscription_started")) {
      throw new Error("Invalid Herdr response")
    }
    acknowledged = true
    clearTimeout(timeout)
    result.resolve(response)
    if (!subscription) close()
  }

  signal.addEventListener("abort", abort, { once: true })
  socket.once("connect", () => socket.write(`${JSON.stringify({ id: requestId, method, params })}\n`))
  socket.once("error", () => close(new Error("Cannot connect to Herdr")))
  socket.once("close", () => close(new Error("Herdr connection closed")))
  socket.on("data", chunk => {
    buffer += chunk
    try {
      while (!closed) {
        const newline = buffer.indexOf("\n")
        if (newline > maxLineLength || (newline === -1 && buffer.length > maxLineLength)) {
          throw new Error("Herdr response is too large")
        }
        if (newline === -1) break
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        receive(line)
      }
    } catch (error) {
      close(error instanceof SyntaxError ? new Error("Invalid Herdr response") : (error as Error))
    }
  })
  return { result: result.promise, close }
}

async function readSnapshot(path: string, signal: AbortSignal) {
  const result = await connect(path, "session.snapshot", {}, signal).result
  const snapshot = object(result.snapshot)
  if (result.type !== "session_snapshot" || !snapshot) throw new Error("Invalid Herdr snapshot")
  return {
    agents: records(snapshot.agents),
    panes: records(snapshot.panes),
    tabs: records(snapshot.tabs),
    workspaces: records(snapshot.workspaces),
  }
}

function agentId(agent: JsonObject): string | undefined {
  if (typeof agent.terminal_id !== "string" || !agent.terminal_id) return undefined
  const session = object(agent.agent_session)
  const identity = [agent.terminal_id, agent.agent, session?.kind, session?.value]
  return `herdr:${createHash("sha256").update(JSON.stringify(identity)).digest("base64url")}`
}

function tasksOf(snapshot: Awaited<ReturnType<typeof readSnapshot>>): BoardTask[] {
  const tabs = new Map(snapshot.tabs.map(tab => [tab.tab_id, displayText(tab.label)]))
  const workspaces = new Map(
    snapshot.workspaces.map(workspace => [workspace.workspace_id, displayText(workspace.label)]),
  )
  return snapshot.agents.flatMap(agent => {
    const id = agentId(agent)
    const pane = typeof agent.pane_id === "string" ? agent.pane_id : undefined
    const state = displayText(agent.agent_status)
    if (!id || !pane || !state) return []
    const kind = displayText(agent.agent)
    const window = tabs.get(agent.tab_id)
    const title =
      displayText(agent.title) ??
      displayText(agent.name) ??
      displayText(agent.terminal_title_stripped) ??
      window ??
      kind ??
      pane
    const message = displayText(object(agent.tokens)?.summary) ?? displayText(object(agent.state_labels)?.[state])
    return [
      {
        id,
        title,
        state,
        agent: kind ?? displayText(agent.display_agent),
        message,
        host: info.label,
        session: workspaces.get(agent.workspace_id),
        window,
        pane,
        reconnecting: false,
      },
    ]
  })
}

export function createHerdrSource(socketPath: string, refreshIntervalMs = 5_000): BoardSource {
  return {
    info,
    async *watch(signal) {
      let snapshot: BoardSnapshot<BoardTask> | undefined
      let previousTasks: string | undefined
      let retryMs = 250
      let reportedError: string | undefined
      while (!signal.aborted) {
        let topology: ReturnType<typeof connect> | undefined
        let statuses: ReturnType<typeof connect> | undefined
        let subscribedPanes = ""
        let failure: Error | undefined
        let dirty = true
        let wake: (() => void) | undefined

        const event = () => {
          dirty = true
          wake?.()
        }
        const subscription = {
          event,
          disconnected(error: Error) {
            failure = error
            event()
          },
        }
        const refresh = setInterval(event, refreshIntervalMs)
        signal.addEventListener("abort", event, { once: true })
        try {
          topology = connect(socketPath, "events.subscribe", { subscriptions: topologyEvents }, signal, subscription)
          await topology.result
          while (!signal.aborted && !failure) {
            if (!dirty) await new Promise<void>(resolve => (wake = resolve))
            wake = undefined
            if (signal.aborted || failure) break
            dirty = false
            const current = await readSnapshot(socketPath, signal)
            if (signal.aborted || failure) break
            const panes = [
              ...new Set(current.panes.flatMap(pane => (typeof pane.pane_id === "string" ? [pane.pane_id] : []))),
            ].sort()
            const paneKey = panes.join("\n")
            if (paneKey !== subscribedPanes) {
              statuses?.close()
              statuses = undefined
              if (panes.length) {
                const params = {
                  subscriptions: panes.map(pane_id => ({ type: "pane.agent_status_changed", pane_id })),
                }
                statuses = connect(socketPath, "events.subscribe", params, signal, subscription)
                await statuses.result
              }
              subscribedPanes = paneKey
              dirty = true
              continue
            }
            const tasks = tasksOf(current)
            const taskKey = JSON.stringify(tasks)
            if (reportedError !== undefined || previousTasks !== taskKey) {
              previousTasks = taskKey
              reportedError = undefined
              snapshot = { source: info, tasks, hosts: [{ label: info.label, state: "live" }] }
              retryMs = 250
              yield { state: "live", snapshot, ownerChangedIds: [] }
            }
          }
          if (failure) throw failure
        } catch (error) {
          if (!signal.aborted && reportedError !== (error as Error).message) {
            reportedError = (error as Error).message
            yield { state: "reconnecting", snapshot, error: reportedError }
          }
        } finally {
          clearInterval(refresh)
          signal.removeEventListener("abort", event)
          statuses?.close()
          topology?.close()
        }
        await sleep(retryMs, undefined, { signal }).catch(() => undefined)
        retryMs = Math.min(retryMs * 2, 5_000)
      }
    },
    async open(taskId, _origin, _scope, signal) {
      const current = await readSnapshot(socketPath, signal)
      const agent = current.agents.find(item => agentId(item) === taskId)
      const paneId = agent?.pane_id
      if (
        typeof paneId !== "string" ||
        !current.panes.some(pane => pane.pane_id === paneId && pane.terminal_id === agent?.terminal_id)
      ) {
        throw new Error("Task is no longer available")
      }
      const result = await connect(socketPath, "agent.focus", { target: paneId }, signal).result
      const focused = object(result.agent)
      if (result.type !== "agent_info" || !focused || agentId(focused) !== taskId) {
        throw new Error("Task is no longer available")
      }
      return undefined
    },
  }
}
