import type { BoardUpdate, Task } from "@agent-board/sdk"
import {
  projectTasks,
  type BoardSnapshot as RexSnapshot,
  type BoardUpdate as RexUpdate,
  type Task as RexTask,
} from "./rex/index.js"
import type { SourceScope } from "./source.js"

interface ProjectedTask {
  source: RexTask
  task: Task
}

const rexAgentApps = new Set([
  "antigravity",
  "chatgpt",
  "claude",
  "claude-code",
  "claudecode",
  "codex",
  "copilot",
  "copilot-cli",
  "crush",
  "cursor",
  "cursor-agent",
  "fx",
  "gemini",
  "gemini-cli",
  "geminicli",
  "github-copilot",
  "githubcopilot",
  "grok",
  "grokbot",
  "openai-codex",
  "opencode",
  "open-code",
  "pi",
  "pi-coding-agent",
])

function latestMessage(source: RexTask, previous?: ProjectedTask): string | undefined {
  const reply = source.recentReply?.trim()
  const reported = source.program.message?.trim()
  if (source.state === "working" || source.state === "done") {
    if (reply) return reply
    if (reported === previous?.source.program.message?.trim()) return previous?.task.message
  }
  return reported || reply || previous?.task.message
}

function project(source: RexTask, previous?: ProjectedTask): ProjectedTask {
  const { id, state, session, window, pane } = source
  const { updatedAt } = source.program
  return {
    source,
    task: {
      id,
      state,
      session,
      window,
      pane,
      title: source.title,
      agent: source.program.app,
      message: latestMessage(source, previous),
      updatedAt: Number.isFinite(Date.parse(updatedAt)) ? updatedAt : undefined,
      kind: source.program.kind,
      progress: source.program.progress,
      host: source.host || source.target.server || "—",
      owner: source.paneOwner,
      reconnecting: source.reconnecting,
    },
  }
}

export function createBoardProjection() {
  let raw: RexSnapshot | undefined
  let update: BoardUpdate | undefined
  let tasks = new Map<string, ProjectedTask>()

  function receive(next: RexUpdate): void {
    if (next.snapshot) {
      raw = next.snapshot
      const agents = projectTasks(raw).filter(
        ({ program }) => program.id === "" && rexAgentApps.has(program.app?.trim().toLowerCase() ?? ""),
      )
      tasks = new Map(agents.map(source => [source.id, project(source, tasks.get(source.id))]))
    }
    const snapshot = raw && {
      tasks: [...tasks.values()].map(({ task }) => task),
      hosts: raw.hosts?.map(({ label, state, error }) => ({ label, state, error })),
      hostDiscoveryError: raw.hostDiscoveryError,
    }
    if (next.state === "live" && snapshot) {
      const changedPanes = new Set(
        next.changes
          .filter(change => change.ownerChanged)
          .map(change => JSON.stringify([change.server, change.blockId])),
      )
      const ownerChangedIds = [...tasks.values()]
        .filter(({ source }) => changedPanes.has(JSON.stringify([source.target.server, source.target.blockId])))
        .map(({ task }) => task.id)
      update = { state: "live", snapshot, ownerChangedIds }
    } else if (next.state === "reconnecting") {
      update = { state: "reconnecting", snapshot, error: next.error }
    }
  }

  function view(scope: SourceScope = {}): BoardUpdate | undefined {
    if (!update?.snapshot || (!scope.primaryOnly && !scope.originBlock)) return update
    const primary = raw?.hosts?.[0]
    const visible = [...tasks.values()].filter(
      ({ source }) =>
        (!scope.primaryOnly || source.target.server === primary?.server) && source.target.blockId !== scope.originBlock,
    )
    const snapshot = {
      ...update.snapshot,
      tasks: visible.map(({ task }) => task),
      hosts: scope.primaryOnly ? update.snapshot.hosts?.slice(0, 1) : update.snapshot.hosts,
    }
    if (scope.primaryOnly && primary?.state === "reconnecting") {
      return { state: "reconnecting", snapshot, error: primary.error ?? "Primary Rex host disconnected" }
    }
    if (update.state === "reconnecting") return { ...update, snapshot }
    const visibleIds = new Set(visible.map(({ task }) => task.id))
    return { ...update, snapshot, ownerChangedIds: update.ownerChangedIds.filter(id => visibleIds.has(id)) }
  }

  function target(id: string, scope: SourceScope) {
    const source = tasks.get(id)?.source
    if (!source || (scope.primaryOnly && source.target.server !== raw?.hosts?.[0]?.server)) return undefined
    return source.target
  }

  function originBlock(server: string | undefined, blockId?: string): string | undefined {
    if (!blockId) return undefined
    const known = raw?.sessions.some(
      session =>
        session.server === server && session.windows.some(window => window.panes.some(pane => pane.id === blockId)),
    )
    return known ? blockId : undefined
  }

  function sessionOf(blockId?: string): string | undefined {
    if (!blockId) return undefined
    const session = raw?.sessions.find(item =>
      item.windows.some(window => window.panes.some(pane => pane.id === blockId)),
    )
    return session ? session.label || session.id : undefined
  }

  return { receive, view, target, originBlock, sessionOf }
}
