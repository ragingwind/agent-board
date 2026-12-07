export interface Task {
  id: string
  title: string
  subtaskTitle?: string
  state: string
  agent?: string
  message?: string
  kind?: string
  progress?: number
  host: string
  session: string
  window: string
  pane: string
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
  primaryOnly?: boolean
  origin?: BoardOrigin
}
