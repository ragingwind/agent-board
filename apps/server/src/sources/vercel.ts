import { setTimeout as delay } from "node:timers/promises"
import type { BoardSnapshot, BoardTask } from "@agent-board/sdk"
import { type Board, board, type TasksPage, type ThreadSummaryView } from "@vercel/board"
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
  const links = new Map<string, string>()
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
      if (url) links.set(task.id, url)
    }
    if (page.tasks.length === 0 || seen.has(page.cursor)) break
    seen.add(page.cursor)
    after = page.cursor
  }
  return { snapshot: { tasks: [...tasks.values()], source: info }, links }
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

export function createVercelSource(
  options: { threadUrl?: string; createClient?: () => VercelClient } = {},
): BoardSource {
  const { threadUrl, createClient = board } = options
  let links = new Map<string, string>()

  return {
    info,
    async *watch(signal) {
      let snapshot: BoardSnapshot<BoardTask> | undefined
      let reconnecting = false
      while (!signal.aborted) {
        const connected = new AbortController()
        const connection = AbortSignal.any([signal, connected.signal])
        try {
          const client = createClient()
          // A task created or changed while any page is read must still be seen by the event feed.
          const { cursor } = await bounded(connection, signal => client.poll({ all: true, last: 1 }, signal))
          if (typeof cursor !== "string") throw new Error(connectionError)
          const nextEvent = watchEvents(client, cursor, connection, connected)
          while (!connection.aborted) {
            const current = await readTasks(client, threadUrl, connection)
            connection.throwIfAborted()
            const changed = reconnecting || JSON.stringify(snapshot) !== JSON.stringify(current.snapshot)
            links = current.links
            snapshot = current.snapshot
            reconnecting = false
            if (changed) yield { state: "live", snapshot, ownerChangedIds: [] }
            await nextEvent()
          }
          connection.throwIfAborted()
        } catch {
          connected.abort()
          if (signal.aborted) return
          if (!reconnecting) {
            reconnecting = true
            const stale = snapshot && {
              ...snapshot,
              tasks: snapshot.tasks.map(task => ({ ...task, reconnecting: true })),
            }
            yield { state: "reconnecting", snapshot: stale, error: connectionError }
          }
        } finally {
          connected.abort()
        }
        await delay(retryDelayMs, undefined, { signal }).catch(() => undefined)
      }
    },
    async open(id, _origin, _scope, signal) {
      signal.throwIfAborted()
      const url = links.get(id)
      if (!url) throw new Error("Vercel Board task link is unavailable")
      return { kind: "url", url }
    },
  }
}
