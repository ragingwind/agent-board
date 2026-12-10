export interface RexBoardOptions {
  rexPath?: string
  server?: string
  client?: string
  hosts?: "saved" | readonly RexHost[]
  refreshIntervalMs?: number
  includeConversation?: boolean
  env?: NodeJS.ProcessEnv
}

export interface RexHost {
  server: string
  label?: string
}

export interface HostConnection {
  server?: string
  label: string
  state: "connecting" | "live" | "reconnecting"
  error?: string
}

export interface ProgramStatus {
  id: string
  state: string
  app?: string
  title?: string
  message?: string
  kind?: string
  progress?: number
  updatedAt: string
}

export interface Pane {
  id: string
  label: string
  owner?: string
  terminalTitle?: string
  recentReply?: string
  programs: readonly ProgramStatus[]
}

export interface Window {
  id: string
  label: string
  panes: readonly Pane[]
}

export interface Session {
  id: string
  server?: string
  host?: string
  label: string
  windows: readonly Window[]
}

export interface BoardSnapshot {
  sessions: readonly Session[]
  hosts?: readonly HostConnection[]
  hostDiscoveryError?: string
}

export interface RexTarget {
  server?: string
  sessionId: string
  windowId: string
  blockId: string
}

export interface PaneChange {
  server?: string
  blockId: string
  statusChanged: boolean
  ownerChanged: boolean
}

export type BoardUpdate =
  | { state: "live"; snapshot: BoardSnapshot; changes: readonly PaneChange[] }
  | { state: "reconnecting"; snapshot?: BoardSnapshot; error: string }
