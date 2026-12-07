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

export interface Task {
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

export interface HostConnection {
  label: string
  state: "connecting" | "live" | "reconnecting"
  error?: string
}

export interface BoardSnapshot {
  tasks: readonly Task[]
  source?: BoardSourceInfo
  hosts?: readonly HostConnection[]
  hostDiscoveryError?: string
}

export type BoardUpdate =
  | { state: "live"; snapshot: BoardSnapshot; ownerChangedIds: readonly string[] }
  | { state: "reconnecting"; snapshot?: BoardSnapshot; error: string }

export interface BoardOrigin {
  blockId?: string
  clientId?: string
}

export interface BoardClientOptions {
  url?: string
  source?: BoardSourceId
  primaryOnly?: boolean
  origin?: BoardOrigin
}
