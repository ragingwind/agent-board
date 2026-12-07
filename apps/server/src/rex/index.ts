import { setTimeout as delay } from "node:timers/promises"
import { rexCli } from "./cli.js"
import { watchEvents } from "./events.js"
import { defaultHostLabel, discoverSources, hostCli, mergeSnapshots, type Source } from "./hosts.js"
import { normalizeSnapshot, snapshotScript } from "./snapshot.js"
import type { BoardSnapshot, BoardUpdate, Pane, PaneChange, RexBoardOptions, RexTarget } from "./types.js"

export { projectTasks, type Task, type TaskState } from "./tasks.js"

export type {
  BoardSnapshot,
  BoardUpdate,
  HostConnection,
  Pane,
  PaneChange,
  ProgramStatus,
  RexBoardOptions,
  RexHost,
  RexTarget,
  Session,
  Window,
} from "./types.js"

function listPanes(snapshot: BoardSnapshot) {
  return snapshot.sessions.flatMap(session =>
    session.windows.flatMap(window => window.panes.map(pane => ({ server: session.server, pane }))),
  )
}

function paneKey(server: string | undefined, blockId: string): string {
  return JSON.stringify([server, blockId])
}

function describeStatus(pane?: Pane): string {
  return JSON.stringify((pane?.programs ?? []).map(({ updatedAt: _timestamp, ...program }) => program))
}

function changesSince(before: BoardSnapshot, after: BoardSnapshot): PaneChange[] {
  const previous = new Map(listPanes(before).map(({ server, pane }) => [paneKey(server, pane.id), pane]))
  return listPanes(after).flatMap(({ server, pane }) => {
    const old = previous.get(paneKey(server, pane.id))
    const statusChanged = describeStatus(old) !== describeStatus(pane)
    const ownerChanged = old?.owner !== pane.owner
    if (!statusChanged && !ownerChanged) return []
    return [
      {
        ...(server === undefined ? {} : { server }),
        blockId: pane.id,
        statusChanged,
        ownerChanged,
      },
    ]
  })
}

async function readSnapshot(source: Source, script: string, signal?: AbortSignal): Promise<BoardSnapshot> {
  return normalizeSnapshot(await source.cli.json(["do", "-e", script, "--json"], signal), source.label)
}

async function* watchSource(
  source: Source,
  script: string,
  refreshIntervalMs: number,
  signal?: AbortSignal,
): AsyncGenerator<BoardUpdate> {
  let snapshot: BoardSnapshot | undefined
  let retry = 300
  while (!signal?.aborted) {
    const events = watchEvents(source.cli, signal)
    try {
      let first = true
      while (!signal?.aborted && !events.error) {
        const revision = events.revision
        const current = await readSnapshot(source, script, signal)
        if (signal?.aborted || events.error) break
        if (first || JSON.stringify(snapshot) !== JSON.stringify(current)) {
          const changes = snapshot ? changesSince(snapshot, current) : []
          snapshot = current
          first = false
          retry = 300
          yield { state: "live", snapshot, changes }
        }
        await events.wait(revision, refreshIntervalMs)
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

interface RexClient {
  client_id: string
  info?: { kind?: string }
  connection_state?: string
}

interface SessionInspection {
  session_id: string
  clients?: RexClient[]
  windows?: {
    window_id: string
    layers?: { blocks?: { block_id: string; owner?: string }[] }[]
  }[]
}

function appClients(clients: RexClient[]): RexClient[] {
  return clients.filter(client => client.info?.kind === "app" && client.connection_state !== "lost")
}

export class RexBoard {
  private readonly primary: Source
  private readonly client?: string
  private readonly refreshIntervalMs: number
  private readonly script: string

  constructor(private readonly options: RexBoardOptions = {}) {
    const cli = rexCli(options)
    const server = (options.server ?? cli.env.REX_SERVER) || undefined
    this.primary = { server, label: defaultHostLabel(server), cli }
    this.client = (options.client ?? cli.env.REX_CLIENT) || undefined
    this.refreshIntervalMs = options.refreshIntervalMs ?? 10_000
    this.script = snapshotScript(options.includeConversation ?? false)
    if (
      !Number.isSafeInteger(this.refreshIntervalMs) ||
      this.refreshIntervalMs < 1 ||
      this.refreshIntervalMs > 2_147_483_647
    ) {
      throw new RangeError("refreshIntervalMs must be an integer from 1 to 2147483647")
    }
  }

  async snapshot(signal?: AbortSignal): Promise<BoardSnapshot> {
    if (!this.options.hosts) return readSnapshot(this.primary, this.script, signal)
    const { sources, warning } = await discoverSources(this.options, this.primary, signal)
    const updates = await Promise.all(
      sources.map(async (source): Promise<[Source, BoardUpdate]> => {
        try {
          return [source, { state: "live", snapshot: await readSnapshot(source, this.script, signal), changes: [] }]
        } catch (error) {
          if (signal?.aborted) throw error
          return [source, { state: "reconnecting", error: (error as Error).message }]
        }
      }),
    )
    return mergeSnapshots(sources, new Map(updates), warning)
  }

  async *watch(signal?: AbortSignal): AsyncGenerator<BoardUpdate> {
    if (!this.options.hosts) {
      yield* watchSource(this.primary, this.script, this.refreshIntervalMs, signal)
      return
    }

    const controller = new AbortController()
    const runSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    if (runSignal.aborted) return
    let discovery: Awaited<ReturnType<typeof discoverSources>>
    try {
      discovery = await discoverSources(this.options, this.primary, runSignal)
    } catch (error) {
      if (runSignal.aborted) return
      throw error
    }
    const { sources, warning } = discovery
    const updates = new Map<Source, BoardUpdate>()
    let dirty = false
    let wake: (() => void) | undefined
    let previous: BoardSnapshot | undefined
    const notify = () => {
      dirty = true
      wake?.()
    }
    runSignal.addEventListener("abort", notify, { once: true })
    const watchers = sources.map(async source => {
      for await (const update of watchSource(source, this.script, this.refreshIntervalMs, runSignal)) {
        updates.set(source, update)
        notify()
      }
    })

    try {
      while (!runSignal.aborted) {
        if (!dirty)
          await new Promise<void>(resolve => {
            wake = resolve
          })
        wake = undefined
        if (runSignal.aborted) break
        dirty = false
        const snapshot = mergeSnapshots(sources, updates, warning)
        if (JSON.stringify(snapshot) === JSON.stringify(previous)) continue
        const changes = previous ? changesSince(previous, snapshot) : []
        previous = snapshot
        const failure = snapshot.hosts?.find(host => host.state === "reconnecting")
        if (failure && !snapshot.hosts?.some(host => host.state === "live")) {
          yield { state: "reconnecting", snapshot, error: `${failure.label} · ${failure.error}` }
        } else {
          yield { state: "live", snapshot, changes }
        }
      }
    } finally {
      runSignal.removeEventListener("abort", notify)
      controller.abort()
      await Promise.all(watchers)
    }
  }

  async open(target: RexTarget, signal?: AbortSignal, caller?: { blockId?: string; clientId?: string }): Promise<void> {
    const { sessionId, windowId, blockId } = target
    if (!sessionId.startsWith("session:") || !windowId.startsWith("window:") || !blockId.startsWith("block:")) {
      throw new Error("A full Rex session, window and block ID is required")
    }

    const origin = this.primary.cli
    const remote = target.server && target.server !== this.primary.server ? target.server : undefined
    const cli = remote ? hostCli(this.options, origin, remote) : origin
    const currentBlock = caller ? caller.blockId : remote ? undefined : origin.env.REX_BLOCK
    const configuredClient = caller?.clientId ?? this.client
    const current = currentBlock
      ? ((await cli.json(["session", "inspect", currentBlock, "--json"], signal)) as SessionInspection)
      : undefined
    const originApps = appClients(current?.clients ?? [])
    const originPane = current?.windows
      ?.flatMap(tab =>
        (tab.layers ?? []).flatMap(layer => (layer.blocks ?? []).map(block => ({ ...block, windowId: tab.window_id }))),
      )
      .find(block => block.block_id === currentBlock)

    if (
      current?.session_id === sessionId &&
      (originPane?.windowId === windowId || (!configuredClient && originApps.length === 0))
    ) {
      await cli.json(
        ["api", "call", "-s", sessionId, "session.focus_block", JSON.stringify({ block_id: blockId })],
        signal,
      )
      return
    }

    let client = configuredClient ?? originApps.find(app => app.client_id === originPane?.owner)?.client_id
    if (!client) {
      let apps = originApps
      if (apps.length === 0) {
        const { clients } = (await cli.json(["client", "ls", "--json"], signal)) as { clients: RexClient[] }
        apps = appClients(clients)
      }
      if (apps.length !== 1) {
        const reason = apps.length > 1 ? "Multiple Rex apps are connected" : "No Rex app is connected"
        throw new Error(`${reason}. Set REX_CLIENT to choose the app that should open the tab.`)
      }
      client = apps[0].client_id
    }
    await cli.run(
      ["-C", client, "do", "session.select", `session_id=${sessionId}`, `window_id=${windowId}`, "--json"],
      signal,
    )
  }
}
