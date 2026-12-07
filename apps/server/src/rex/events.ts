import { createInterface } from "node:readline"
import type { RexCli } from "./cli.js"

interface RexEvent {
  type?: string
  payload?: { event?: { type?: string; payload?: { name?: string } } }
}

const layoutEvents = new Set([
  "block_created",
  "block_closed",
  "block_owner_changed",
  "session_view_changed",
  "session_label_changed",
  "window_created",
  "window_closed",
  "window_label_changed",
])

function changed(event: RexEvent): boolean {
  if (event.type === "session_created" || event.type === "session_destroyed" || event.type === "session_moved")
    return true
  const nested = event.payload?.event
  if (!nested?.type) return false
  if (layoutEvents.has(nested.type)) return true
  if (nested.type !== "block_event") return false
  return nested.payload?.name === "program_status_changed" || nested.payload?.name === "program_status_removed"
}

export function watchEvents(cli: RexCli, signal?: AbortSignal) {
  const child = cli.events()
  const lines = createInterface({ input: child.stdout })
  let revision = 0
  let error: string | undefined
  let stderr = ""
  let wake: (() => void) | undefined
  let receivedEvent = false

  function invalidate() {
    revision++
    wake?.()
  }

  function close() {
    lines.close()
    child.kill()
    invalidate()
  }

  child.stderr.setEncoding("utf8").on("data", chunk => {
    stderr = (stderr + chunk).slice(-2048)
  })
  child.once("error", (cause: NodeJS.ErrnoException) => {
    error = cause.code === "ENOENT" ? "Rex CLI not found. Put rex on PATH or set REX_BIN." : cause.message
    invalidate()
  })
  child.once("close", code => {
    error ??= stderr.trim() || `Rex event stream closed (${code ?? "signal"})`
    invalidate()
  })
  lines.on("line", line => {
    let event: RexEvent | null
    try {
      event = JSON.parse(line) as RexEvent | null
    } catch {
      invalidate()
      return
    }
    if (event && (changed(event) || !receivedEvent)) invalidate()
    receivedEvent = true
  })

  signal?.addEventListener("abort", close, { once: true })
  if (signal?.aborted) close()

  return {
    get revision() {
      return revision
    },
    get error() {
      return error
    },
    async wait(current: number, refreshIntervalMs: number) {
      if (current !== revision || signal?.aborted) return
      await new Promise<void>(resolve => {
        const timer = setTimeout(finish, refreshIntervalMs)
        function finish() {
          clearTimeout(timer)
          wake = undefined
          resolve()
        }
        wake = finish
      })
    },
    close() {
      signal?.removeEventListener("abort", close)
      close()
    },
  }
}
