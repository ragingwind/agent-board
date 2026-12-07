import { rexCli, type RexCli } from "./cli.js"
import type { BoardSnapshot, BoardUpdate, RexBoardOptions, Session } from "./types.js"

export interface Source {
  server?: string
  label: string
  cli: RexCli
}

interface RexHostsReply {
  hosts: { host: { label: string; endpoints: string[] } }[] | null
  warnings?: string[]
}

export function defaultHostLabel(server: string | undefined): string {
  if (server && !server.startsWith("unix:") && !server.startsWith("/")) {
    return URL.parse(server)?.hostname || server
  }
  return process.platform === "darwin" ? "This Mac" : "Local"
}

export function hostCli(options: RexBoardOptions, origin: RexCli, server: string): RexCli {
  const { REX_BLOCK: _block, REX_SESSION: _session, ...env } = origin.env
  return rexCli({ ...options, server, env })
}

export async function discoverSources(options: RexBoardOptions, primary: Source, signal?: AbortSignal) {
  const sources = [primary]
  try {
    let configured = options.hosts
    let warning: string | undefined
    if (configured === "saved") {
      const reply = (await primary.cli.json(["hosts", "--json"], signal)) as RexHostsReply
      const saved = reply.hosts ?? []
      const current = saved.find(
        ({ host }) =>
          host.label === primary.server || (primary.server !== undefined && host.endpoints.includes(primary.server)),
      )
      if (current) sources[0] = { ...primary, label: current.host.label }
      configured = saved
        .filter(entry => entry !== current)
        .map(({ host }) => ({ server: host.label, label: host.label }))
      warning = reply.warnings?.join(" · ") || undefined
    }
    const known = new Set([primary.server])
    for (const host of configured ?? []) {
      if (known.has(host.server)) continue
      known.add(host.server)
      sources.push({
        server: host.server,
        label: host.label ?? host.server,
        cli: hostCli(options, primary.cli, host.server),
      })
    }
    return { sources, warning }
  } catch (error) {
    if (signal?.aborted) throw error
    return { sources, warning: (error as Error).message }
  }
}

export function mergeSnapshots(
  sources: readonly Source[],
  updates: ReadonlyMap<Source, BoardUpdate>,
  warning?: string,
): BoardSnapshot {
  const sessions: Session[] = []
  const hosts = sources.map(source => {
    const update = updates.get(source)
    for (const session of update?.snapshot?.sessions ?? []) {
      sessions.push({ ...session, server: source.server })
    }
    return {
      server: source.server,
      label: source.label,
      state: update?.state ?? "connecting",
      error: update?.state === "reconnecting" ? update.error : undefined,
    } as const
  })
  return { sessions, hosts, hostDiscoveryError: warning }
}
