import { setTimeout as delay } from "node:timers/promises"
import { rexCli, type RexCli } from "./cli.js"
import { watchEvents } from "./events.js"
import { normalizeSnapshot, snapshotScript } from "./snapshot.js"
import type { BoardSnapshot, BoardUpdate, Pane, PaneChange, RexBoardOptions, RexTarget } from "./types.js"

export type { BoardSnapshot, BoardUpdate, Pane, PaneChange, ProgramStatus, RexBoardOptions, RexTarget, Session, Window } from "./types.js"

function listPanes(snapshot: BoardSnapshot): Pane[] {
  return snapshot.sessions.flatMap(session => session.windows.flatMap(window => window.panes))
}

function describeStatus(pane?: Pane): string {
  return JSON.stringify((pane?.programs ?? []).map(({ updatedAt: _timestamp, ...program }) => program))
}

function changesSince(before: BoardSnapshot, after: BoardSnapshot): PaneChange[] {
  const previous = new Map(listPanes(before).map(pane => [pane.id, pane]))
  return listPanes(after).flatMap(pane => {
    const old = previous.get(pane.id)
    const statusChanged = describeStatus(old) !== describeStatus(pane)
    const ownerChanged = old?.owner !== pane.owner
    return statusChanged || ownerChanged ? [{ blockId: pane.id, statusChanged, ownerChanged }] : []
  })
}

export class RexBoard {
  private readonly cli: RexCli
  private readonly client?: string

  constructor(options: RexBoardOptions = {}) {
    this.cli = rexCli(options)
    this.client = options.client ?? this.cli.env.REX_CLIENT
  }

  async snapshot(signal?: AbortSignal): Promise<BoardSnapshot> {
    const response = await this.cli.json(["do", "-e", snapshotScript, "--json"], signal)
    return normalizeSnapshot(response)
  }

  async *watch(signal?: AbortSignal): AsyncGenerator<BoardUpdate> {
    let snapshot: BoardSnapshot | undefined
    let retry = 300
    while (!signal?.aborted) {
      const events = watchEvents(this.cli, signal)
      try {
        let first = true
        while (!signal?.aborted && !events.error) {
          const revision = events.revision
          const current = await this.snapshot(signal)
          if (signal?.aborted || events.error) break
          if (first || JSON.stringify(snapshot) !== JSON.stringify(current)) {
            const changes = snapshot ? changesSince(snapshot, current) : []
            snapshot = current
            first = false
            retry = 300
            yield { state: "live", snapshot, changes }
          }
          await events.wait(revision)
        }
        if (events.error && !signal?.aborted) {
          yield { state: "reconnecting", snapshot, error: events.error }
        }
      } catch (error) {
        if (!signal?.aborted) {
          yield { state: "reconnecting", snapshot, error: (error as Error).message }
        }
      } finally {
        events.close()
      }
      if (signal?.aborted) return
      try {
        await delay(retry, undefined, { signal })
      } catch (error) {
        if (!signal?.aborted) throw error
        return
      }
      retry = Math.min(retry * 2, 5_000)
    }
  }

  async open(target: RexTarget, signal?: AbortSignal): Promise<void> {
    const { sessionId, windowId, blockId } = target
    if (!sessionId.startsWith("session:") || !windowId.startsWith("window:") || !blockId.startsWith("block:")) {
      throw new Error("A full Rex session, window and block ID is required")
    }
    const currentBlock = this.cli.env.REX_BLOCK
    if (currentBlock) {
      const current = await this.cli.json(["session", "inspect", currentBlock, "--json"], signal) as { session_id: string }
      if (current.session_id === sessionId) {
        await this.cli.json(["api", "call", "-s", sessionId, "session.focus_block", JSON.stringify({ block_id: blockId })], signal)
        return
      }
    }

    let client = this.client
    if (!client) {
      const { clients } = await this.cli.json(["client", "ls", "--json"], signal) as {
        clients: { client_id: string; info?: { kind?: string }; connection_state?: string }[]
      }
      const apps = clients.filter(entry => entry.info?.kind === "app" && entry.connection_state !== "lost")
      if (apps.length !== 1) {
        const reason = apps.length > 1 ? "Multiple Rex apps are connected" : "No Rex app is connected"
        throw new Error(`${reason}. Set REX_CLIENT to choose the app that should open the tab.`)
      }
      client = apps[0].client_id
    }
    await this.cli.json(["-C", client, "do", "session.select", `session_id=${sessionId}`, `window_id=${windowId}`, "--json"], signal)
  }
}
