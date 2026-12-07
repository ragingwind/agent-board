import { on } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { Worker } from "node:worker_threads"
import type { BoardSnapshot, BoardTask } from "@agent-board/sdk"
import type { Board, TasksPage, ThreadSummaryView } from "@vercel/board"
import type { BoardSource } from "../source.js"

type VercelClient = Pick<Board, "request" | "poll" | "events">

const pageSize = 50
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

function toTask({ message, last }: ThreadSummaryView, openable: boolean): BoardTask | undefined {
  const task = message.task
  if (!task) return
  const activity =
    task.result || task.blocked?.reason || task.reason || (last?.id !== message.id ? last?.text : undefined)
  return {
    id: message.id,
    title: message.text.trim().split(/\r?\n/, 1)[0] || message.id,
    state: task.state,
    agent: task.claim?.actor ?? task.for ?? undefined,
    message: activity?.trim() || undefined,
    owner: task.owner,
    openable,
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

async function readTasks(client: VercelClient, pattern: string | undefined, signal: AbortSignal) {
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
      const url = threadLink(pattern, thread.message.id)
      const task = toTask(thread, url !== undefined)
      if (!task) continue
      tasks.set(task.id, task)
    }
    if (page.tasks.length === 0 || seen.has(page.cursor)) break
    seen.add(page.cursor)
    after = page.cursor
  }
  return { tasks: [...tasks.values()], source: info }
}

function watchEvents(client: VercelClient, after: string, signal: AbortSignal, stop: AbortController) {
  let wake: (() => void) | undefined
  let pending = false
  const notify = () => {
    pending = true
    wake?.()
  }
  signal.addEventListener("abort", notify, { once: true })
  const change = async () => {
    try {
      for await (const _event of client.events(
        { all: true, after },
        {
          signal,
          onState: state => {
            if (state === "retrying") stop.abort()
          },
        },
      )) {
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
  threadUrl: string | undefined,
  signal: AbortSignal,
): AsyncGenerator<BoardSnapshot<BoardTask>> {
  const connected = new AbortController()
  const connection = AbortSignal.any([signal, connected.signal])
  try {
    // Capture the event cursor before reading so changes during pagination can be replayed.
    const { cursor } = await bounded(connection, signal => client.poll({ all: true, last: 1 }, signal))
    if (typeof cursor !== "string") throw new Error(connectionError)
    const nextEvent = watchEvents(client, cursor, connection, connected)
    while (!connection.aborted) {
      const snapshot = await readTasks(client, threadUrl, connection)
      connection.throwIfAborted()
      yield snapshot
      await nextEvent()
    }
    connection.throwIfAborted()
  } finally {
    connected.abort()
  }
}

async function* watchWorker(threadUrl: string | undefined, signal: AbortSignal) {
  // The SDK's credential discovery can issue requests outside the operation's AbortSignal.
  const worker = new Worker(new URL("./vercel-worker.js", import.meta.url), { workerData: threadUrl })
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
  createClient,
}: {
  threadUrl?: string
  createClient?: () => VercelClient
} = {}): BoardSource {
  let openable = new Set<string>()

  return {
    info,
    async *watch(signal) {
      let snapshot: BoardSnapshot<BoardTask> | undefined
      let reconnecting = false
      while (!signal.aborted) {
        try {
          const snapshots = createClient
            ? watchVercelConnection(createClient(), threadUrl, signal)
            : watchWorker(threadUrl, signal)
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
