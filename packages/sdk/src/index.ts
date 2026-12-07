import { setTimeout as delay } from "node:timers/promises"
import type { BoardClientOptions, BoardSnapshot, BoardUpdate } from "./types.js"

export type { BoardClientOptions, BoardOrigin, BoardSnapshot, BoardUpdate, HostConnection, Task } from "./types.js"

export const defaultBoardPort = 4177

async function checkResponse(response: Response): Promise<Response> {
  if (response.ok) return response
  const body = await response.json().catch(() => undefined)
  throw new Error(typeof body?.error === "string" ? body.error : `Agent Board server returned HTTP ${response.status}`)
}

async function* readEvents(response: Response, connection: AbortController): AsyncGenerator<BoardUpdate> {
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
        if (line.startsWith("data: ")) yield JSON.parse(line.slice(6)) as BoardUpdate
      }
    }
  } finally {
    connection.abort()
    reader.releaseLock()
  }
}

export class BoardClient {
  private readonly url: URL

  constructor(private readonly options: BoardClientOptions = {}) {
    this.url = new URL(options.url ?? `http://127.0.0.1:${defaultBoardPort}`)
    if (this.url.protocol !== "http:" && this.url.protocol !== "https:") {
      throw new Error("Agent Board URL must use HTTP or HTTPS")
    }
  }

  private endpoint(path: string): URL {
    const url = new URL(path, this.url)
    if (this.options.primaryOnly) url.searchParams.set("scope", "primary")
    if (this.options.origin?.blockId) url.searchParams.set("originBlock", this.options.origin.blockId)
    return url
  }

  async snapshot(signal?: AbortSignal): Promise<BoardSnapshot> {
    return (await checkResponse(await fetch(this.endpoint("/v1/tasks"), { signal }))).json() as Promise<BoardSnapshot>
  }

  async *watch(signal?: AbortSignal): AsyncGenerator<BoardUpdate> {
    let snapshot: BoardSnapshot | undefined
    while (!signal?.aborted) {
      const connection = new AbortController()
      const streamSignal = signal ? AbortSignal.any([signal, connection.signal]) : connection.signal
      try {
        const response = await checkResponse(await fetch(this.endpoint("/v1/events"), { signal: streamSignal }))
        for await (const update of readEvents(response, connection)) {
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
    await checkResponse(
      await fetch(this.endpoint("/v1/open"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId, origin: this.options.origin }),
        signal,
      }),
    )
  }
}
