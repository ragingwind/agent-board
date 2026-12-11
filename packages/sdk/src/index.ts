import { setTimeout as delay } from "node:timers/promises"
import type {
  BoardClientOptions,
  BoardOpenAction,
  BoardSnapshot,
  BoardSourceInfo,
  BoardTask,
  BoardUpdate,
  BoardView,
  InboxDismissInput,
  InboxEntry,
  InboxMessageInput,
  InboxReadInput,
  InboxResponse,
  SourcedBoardTask,
  Task,
} from "./types.js"

export type {
  BoardClientOptions,
  BoardOpenAction,
  BoardOrigin,
  BoardSnapshot,
  BoardSourceConnection,
  BoardSourceId,
  BoardSourceInfo,
  BoardState,
  BoardTask,
  BoardUpdate,
  BoardView,
  HostConnection,
  InboxDismissInput,
  InboxEntry,
  InboxMessageInput,
  InboxPriority,
  InboxReadInput,
  InboxReason,
  InboxResponse,
  SourcedBoardTask,
  Task,
} from "./types.js"

export const defaultBoardPort = 4177

async function checkResponse(response: Response): Promise<Response> {
  if (response.ok) return response
  const body = await response.json().catch(() => undefined)
  throw new Error(typeof body?.error === "string" ? body.error : `Agent Board server returned HTTP ${response.status}`)
}

type TaskFor<Source extends BoardView> = Source extends "rex"
  ? Task
  : Source extends "all"
    ? SourcedBoardTask
    : BoardTask

async function* readEvents<Row extends BoardTask>(
  response: Response,
  connection: AbortController,
): AsyncGenerator<BoardUpdate<Row>> {
  if (!response.body) throw new Error("Agent Board event stream is empty")
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ""
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      const lines = (pending + decoder.decode(value, { stream: true })).split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) {
        if (line.startsWith("data: ")) yield JSON.parse(line.slice(6)) as BoardUpdate<Row>
      }
    }
  } finally {
    connection.abort()
    reader.releaseLock()
  }
}

export class BoardClient<Source extends BoardView = "rex"> {
  private readonly url: URL

  constructor(private readonly options: BoardClientOptions<Source> = {}) {
    this.url = new URL(options.url ?? `http://127.0.0.1:${defaultBoardPort}`)
    if (this.url.protocol !== "http:" && this.url.protocol !== "https:") {
      throw new Error("Agent Board URL must use HTTP or HTTPS")
    }
  }

  private get supportsRexScope(): boolean {
    return !this.options.source || this.options.source === "rex" || this.options.source === "all"
  }

  private endpoint(path: string): URL {
    const url = new URL(path, this.url)
    if (this.options.source) url.searchParams.set("source", this.options.source)
    if (this.supportsRexScope) {
      if (this.options.primaryOnly) url.searchParams.set("scope", "primary")
      if (this.options.origin?.blockId) url.searchParams.set("originBlock", this.options.origin.blockId)
    }
    return url
  }

  async sources(signal?: AbortSignal): Promise<readonly BoardSourceInfo[]> {
    const response = await checkResponse(await fetch(new URL("/v1/sources", this.url), { signal }))
    return ((await response.json()) as { sources: BoardSourceInfo[] }).sources
  }

  async snapshot(signal?: AbortSignal): Promise<BoardSnapshot<TaskFor<Source>>> {
    const response = await checkResponse(await fetch(this.endpoint("/v1/tasks"), { signal }))
    return response.json() as Promise<BoardSnapshot<TaskFor<Source>>>
  }

  async *watch(signal?: AbortSignal): AsyncGenerator<BoardUpdate<TaskFor<Source>>> {
    let snapshot: BoardSnapshot<TaskFor<Source>> | undefined
    while (!signal?.aborted) {
      const connection = new AbortController()
      const streamSignal = signal ? AbortSignal.any([signal, connection.signal]) : connection.signal
      try {
        const response = await checkResponse(await fetch(this.endpoint("/v1/events"), { signal: streamSignal }))
        for await (const update of readEvents<TaskFor<Source>>(response, connection)) {
          const hadSnapshot = Boolean(snapshot)
          snapshot = update.snapshot ?? snapshot
          if (update.state === "live") {
            yield hadSnapshot ? update : { ...update, ownerChangedIds: [] }
          } else {
            yield { ...update, snapshot }
          }
        }
        throw new Error("Agent Board event stream disconnected")
      } catch (error) {
        if (signal?.aborted) return
        yield { state: "reconnecting", snapshot, error: (error as Error).message }
      } finally {
        connection.abort()
      }
      await delay(1_000, undefined, { signal }).catch(error => {
        if (!signal?.aborted) throw error
      })
    }
  }

  async open(taskId: string, signal?: AbortSignal): Promise<void> {
    await this.openAction(taskId, signal)
  }

  async openAction(taskId: string, signal?: AbortSignal): Promise<BoardOpenAction | undefined> {
    const origin = this.supportsRexScope ? this.options.origin : undefined
    const response = await checkResponse(
      await fetch(this.endpoint("/v1/open"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId, origin }),
        signal,
      }),
    )
    if (response.status !== 204) return response.json() as Promise<BoardOpenAction>
  }

  async inbox(signal?: AbortSignal): Promise<InboxResponse> {
    const response = await checkResponse(await fetch(this.endpoint("/v1/inbox"), { signal }))
    return response.json() as Promise<InboxResponse>
  }

  async pushInbox(entry: InboxMessageInput, signal?: AbortSignal): Promise<InboxEntry> {
    const response = await checkResponse(
      await fetch(this.endpoint("/v1/inbox"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
        signal,
      }),
    )
    return response.json() as Promise<InboxEntry>
  }

  async markInboxRead(input: InboxReadInput, signal?: AbortSignal): Promise<void> {
    await checkResponse(
      await fetch(this.endpoint("/v1/inbox/read"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal,
      }),
    )
  }

  async dismissInbox(input: InboxDismissInput, signal?: AbortSignal): Promise<void> {
    await checkResponse(
      await fetch(this.endpoint("/v1/inbox/dismiss"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal,
      }),
    )
  }
}
