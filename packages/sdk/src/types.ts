export type BoardSourceId = "rex" | "vercel" | "herdr"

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
  title: string
  subtaskTitle?: string
  state: string
  agent?: string
  message?: string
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

export interface BoardSnapshot<Row extends BoardTask = Task> {
  tasks: readonly Row[]
  source?: BoardSourceInfo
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

export interface BoardClientOptions<Source extends BoardSourceId = "rex"> {
  url?: string
  source?: Source
  primaryOnly?: boolean
  origin?: BoardOrigin
}
