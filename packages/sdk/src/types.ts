export type BoardSourceId = "rex" | "herdr"
export type BoardView = BoardSourceId | "all"

export type InboxPriority = "high" | "normal" | "low"

export type InboxReason = "blocked" | "error" | "connection" | "done" | "owner" | "message" | "custom"

export interface InboxEntry {
  id: string
  taskId?: string
  source?: BoardSourceId
  priority: InboxPriority
  reason: InboxReason
  title: string
  agent?: string
  state?: string
  previousState?: string
  message: string
  host?: string
  session?: string
  window?: string
  pane?: string
  openable?: boolean
  createdAt: string
  read: boolean
}

export interface InboxMessageInput {
  taskId?: string
  source?: BoardSourceId
  priority?: InboxPriority
  reason?: InboxReason
  title: string
  agent?: string
  state?: string
  previousState?: string
  message: string
  host?: string
  session?: string
  window?: string
  pane?: string
  openable?: boolean
  createdAt?: string
}

export interface InboxReadInput {
  ids?: readonly string[]
  all?: boolean
  session?: string
  read?: boolean
}

export interface InboxDismissInput {
  ids?: readonly string[]
  all?: boolean
  readOnly?: boolean
  session?: string
}

export interface InboxResponse {
  entries: readonly InboxEntry[]
  currentSession?: string
}

export interface BoardState {
  id: string
  shortcut?: string
}

export interface BoardSourceInfo {
  id: BoardSourceId
  label: string
  states: readonly BoardState[]
}

export type BoardOpenAction = { kind: "url"; url: string }

export interface BoardTask {
  id: string
  source?: BoardSourceId
  title: string
  subtaskTitle?: string
  state: string
  agent?: string
  message?: string
  updatedAt?: string
  startedAt?: string
  finishedAt?: string
  kind?: string
  progress?: number
  host?: string
  session?: string
  window?: string
  pane?: string
  openable?: boolean
  owner?: string
  reconnecting: boolean
}

export interface SourcedBoardTask extends BoardTask {
  source: BoardSourceId
}

export interface Task extends BoardTask {
  host: string
  session: string
  window: string
  pane: string
}

export interface HostConnection {
  label: string
  state: "connecting" | "live" | "reconnecting"
  error?: string
}

export interface BoardSourceConnection extends BoardSourceInfo {
  state: HostConnection["state"]
  error?: string
}

export interface BoardSnapshot<Row extends BoardTask = Task> {
  tasks: readonly Row[]
  inbox?: readonly InboxEntry[]
  source?: BoardSourceInfo
  sources?: readonly BoardSourceConnection[]
  hosts?: readonly HostConnection[]
  hostDiscoveryError?: string
}

export type BoardUpdate<Row extends BoardTask = Task> =
  | { state: "live"; snapshot: BoardSnapshot<Row>; ownerChangedIds: readonly string[] }
  | { state: "reconnecting"; snapshot?: BoardSnapshot<Row>; error: string }

export interface BoardOrigin {
  blockId?: string
  clientId?: string
}

export interface BoardClientOptions<Source extends BoardView = "rex"> {
  url?: string
  source?: Source
  primaryOnly?: boolean
  origin?: BoardOrigin
}
