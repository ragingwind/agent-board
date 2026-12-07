import { on } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { Worker } from "node:worker_threads"
import type { BoardSnapshot, BoardTask } from "@agent-board/sdk"
import type { Board, BoardEventView, TasksPage, ThreadSummaryView } from "@vercel/board"
import type { BoardSource } from "../source.js"

type VercelClient = Pick<Board, "request" | "poll" | "events">
export interface VercelDisplay {
  threadUrl?: string
  host: string
}

interface Settlement {
  state: "completed" | "failed"
  epoch: number
  profile: string | null
}

const pageSize = 50
const historySize = 100
const settlementLimit = 1_000
const readTimeoutMs = 10_000
const retryDelayMs = 1_000
const connectionError = "Unable to read Vercel Board. Check its server connection and credentials."
const info = {
  id: "vercel",
  label: "Vercel Board",
  states: [
    { id: "waiting", shortcut: "w" },
    { id: "ready", shortcut: "r" },
    { id: "claimed", shortcut: "c" },
    { id: "blocked", shortcut: "b" },
    { id: "completed", shortcut: "d" },
    { id: "failed", shortcut: "e" },
    { id: "canceled", shortcut: "x" },
  ],
} as const satisfies BoardSource["info"]

function httpUrl(value: string): URL | undefined {
  const url = URL.parse(value)
  if (url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url
}

function threadLink(pattern: string | undefined, id: string): string | undefined {
  if (!pattern?.includes("{id}")) return
  const sample = httpUrl(pattern.replaceAll("{id}", "agent-board-task"))
  const link = httpUrl(pattern.replaceAll("{id}", encodeURIComponent(id)))
  if (sample && link?.origin === sample.origin) return link.href
}

function hostLabel(boardUrl: string | undefined): string {
  if (!boardUrl?.trim()) return "Vercel team"
  const host = httpUrl(boardUrl)?.hostname
  return host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host ?? "")
    ? "Vercel local"
    : "Vercel remote"
}

function rememberSettlement(settlements: Map<string, Settlement>, event: BoardEventView): void {
  if (event.type !== "task.completed" && event.type !== "task.failed") return
  const { id, epoch, by } = event.payload
  settlements.delete(id)
  settlements.set(id, { state: event.type === "task.completed" ? "completed" : "failed", epoch, profile: by.profile })
  if (settlements.size > settlementLimit) {
    const oldest = settlements.keys().next()
    if (!oldest.done) settlements.delete(oldest.value)
  }
}

function toTask(
  { message, last }: ThreadSummaryView,
  display: VercelDisplay,
  settlement?: Settlement,
): BoardTask | undefined {
  const task = message.task
  if (!task) return
  const activity =
    task.result || task.blocked?.reason || task.reason || (last?.id !== message.id ? last?.text : undefined)
  const assigned = task.claim?.actor ?? task.for
  const worker = settlement?.epoch === task.epoch && settlement.state === task.state ? settlement.profile : undefined
  return {
    id: message.id,
    title: message.text.trim().split(/\r?\n/, 1)[0] || message.id,
    state: task.state,
    agent: assigned ? assigned.slice(assigned.lastIndexOf("+") + 1) : (worker ?? undefined),
    message: activity?.trim() || undefined,
    owner: task.owner,
    host: display.host,
    openable: threadLink(display.threadUrl, message.id) !== undefined,
    reconnecting: false,
  }
}

async function bounded<T>(parent: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(readTimeoutMs)])
  signal.throwIfAborted()
  let abort: () => void = () => {}
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener("abort", abort, { once: true })
      read(signal).then(resolve, reject)
    })
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

async function readTasks(
  client: VercelClient,
  display: VercelDisplay,
  settlements: ReadonlyMap<string, Settlement>,
  signal: AbortSignal,
): Promise<BoardSnapshot<BoardTask>> {
  const tasks = new Map<string, BoardTask>()
  const seen = new Set<string>()
  let after: string | undefined
  while (true) {
    const query = new URLSearchParams({ state: "all", limit: String(pageSize) })
    if (after !== undefined) query.set("after", after)
    // The SDK's tasks.list helper does not expose cancellation. Its authenticated request API does.
    const page = await bounded(signal, async signal => {
      const response = await client.request(`/tasks?${query}`, { signal })
      if (!response.ok) throw new Error(connectionError)
      return (await response.json()) as TasksPage
    })
    if (!Array.isArray(page.tasks) || typeof page.cursor !== "string") throw new Error(connectionError)
    for (const thread of page.tasks) {
      const task = toTask(thread, display, settlements.get(thread.message.id))
      if (!task) continue
      tasks.set(task.id, task)
    }
    if (page.tasks.length === 0 || seen.has(page.cursor)) break
    seen.add(page.cursor)
    after = page.cursor
  }
  return { tasks: [...tasks.values()], source: info, hosts: [{ label: display.host, state: "live" }] }
}

function watchEvents(
  client: VercelClient,
  after: string,
  settlements: Map<string, Settlement>,
  signal: AbortSignal,
  stop: AbortController,
) {
  let wake: (() => void) | undefined
  let pending = false
  const notify = () => {
    pending = true
    wake?.()
  }
  signal.addEventListener("abort", notify, { once: true })
  const change = async () => {
    try {
      for await (const event of client.events(
        { all: true, after },
        {
          signal,
          onState: state => {
            if (state === "retrying") stop.abort()
          },
        },
      )) {
        rememberSettlement(settlements, event)
        notify()
      }
    } catch {
      // Restart with a fresh cursor and full read after an unexpected end to the feed.
    } finally {
      stop.abort()
    }
  }
  void change()
  return async () => {
    if (!pending && !signal.aborted)
      await new Promise<void>(resolve => {
        wake = resolve
      })
    wake = undefined
    pending = false
    signal.throwIfAborted()
  }
}

export async function* watchVercelConnection(
  client: VercelClient,
  display: VercelDisplay,
  signal: AbortSignal,
): AsyncGenerator<BoardSnapshot<BoardTask>> {
  const connected = new AbortController()
  const connection = AbortSignal.any([signal, connected.signal])
  try {
    // Capture the event cursor before reading so changes during pagination can be replayed.
    const { cursor, events } = await bounded(connection, signal =>
      client.poll({ all: true, last: historySize }, signal),
    )
    if (typeof cursor !== "string") throw new Error(connectionError)
    const settlements = new Map<string, Settlement>()
    for (const event of events ?? []) rememberSettlement(settlements, event)
    const nextEvent = watchEvents(client, cursor, settlements, connection, connected)
    while (!connection.aborted) {
      const snapshot = await readTasks(client, display, settlements, connection)
      connection.throwIfAborted()
      yield snapshot
      await nextEvent()
    }
    connection.throwIfAborted()
  } finally {
    connected.abort()
  }
}

async function* watchWorker(display: VercelDisplay, boardUrl: string | undefined, signal: AbortSignal) {
  // The SDK's credential discovery can issue requests outside the operation's AbortSignal.
  const worker = new Worker(new URL("./vercel-worker.js", import.meta.url), {
    env: { ...process.env, BOARD_URL: boardUrl ?? "" },
    workerData: display,
  })
  try {
    for await (const [snapshot] of on(worker, "message", { signal, close: ["exit"] })) {
      if (snapshot === null) break
      yield snapshot as BoardSnapshot<BoardTask>
    }
  } finally {
    await worker.terminate()
  }
}

export function createVercelSource({
  threadUrl,
  boardUrl = process.env.BOARD_URL,
  createClient,
}: {
  threadUrl?: string
  boardUrl?: string
  createClient?: () => VercelClient
} = {}): BoardSource {
  const display = { host: hostLabel(boardUrl), threadUrl }
  let openable = new Set<string>()

  return {
    info,
    async *watch(signal) {
      let snapshot: BoardSnapshot<BoardTask> | undefined
      let reconnecting = false
      while (!signal.aborted) {
        try {
          const snapshots = createClient
            ? watchVercelConnection(createClient(), display, signal)
            : watchWorker(display, boardUrl, signal)
          for await (const current of snapshots) {
            const changed = reconnecting || JSON.stringify(snapshot) !== JSON.stringify(current)
            openable = new Set(current.tasks.filter(task => task.openable).map(task => task.id))
            snapshot = current
            reconnecting = false
            if (changed) yield { state: "live", snapshot, ownerChangedIds: [] }
          }
        } catch {
          // The next connection starts from a new cursor and reads the complete list.
        }
        if (signal.aborted) return
        if (!reconnecting) {
          reconnecting = true
          const stale = snapshot && {
            ...snapshot,
            tasks: snapshot.tasks.map(task => ({ ...task, reconnecting: true })),
            hosts: [{ label: display.host, state: "reconnecting" as const, error: connectionError }],
          }
          yield { state: "reconnecting", snapshot: stale, error: connectionError }
        }
        await delay(retryDelayMs, undefined, { signal }).catch(() => undefined)
      }
    },
    async open(id, _origin, _scope, signal) {
      signal.throwIfAborted()
      const url = openable.has(id) && threadLink(threadUrl, id)
      if (!url) throw new Error("Vercel Board task link is unavailable")
      return { kind: "url", url }
    },
  }
}
