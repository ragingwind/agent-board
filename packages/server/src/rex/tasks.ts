import type { BoardSnapshot, ProgramStatus, RexTarget } from "./types.js"

export type TaskState = ProgramStatus["state"]

export interface Task {
  id: string
  title: string
  rootTitle?: string
  state: TaskState
  program: ProgramStatus
  target: RexTarget
  host?: string
  session: string
  window: string
  pane: string
  paneOwner?: string
  recentReply?: string
  reconnecting: boolean
}

export function projectTasks(snapshot: BoardSnapshot): Task[] {
  const offline = new Set(snapshot.hosts?.filter(host => host.state === "reconnecting").map(host => host.server))
  return snapshot.sessions.flatMap(session =>
    session.windows.flatMap(window =>
      window.panes.flatMap(pane => {
        const root = pane.programs.find(program => program.id === "")
        const reportedTitle = root?.title
        const rootTitle =
          (reportedTitle?.trim() && reportedTitle) ||
          pane.terminalTitle ||
          window.label ||
          pane.label ||
          root?.app ||
          pane.id
        return pane.programs.map(program => ({
          id: JSON.stringify([session.server, pane.id, program.id]),
          title: program.id ? program.title || program.id : rootTitle,
          rootTitle: program.id ? rootTitle : undefined,
          state: program.state,
          program,
          target: { server: session.server, sessionId: session.id, windowId: window.id, blockId: pane.id },
          host: session.host,
          session: session.label || session.id,
          window: window.label || window.id,
          pane: pane.label,
          paneOwner: pane.owner,
          recentReply: program.id === "" ? pane.recentReply : undefined,
          reconnecting: offline.has(session.server),
        }))
      }),
    ),
  )
}
