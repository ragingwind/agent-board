export interface RexBoardOptions {
  rexPath?: string
  server?: string
  client?: string
  env?: NodeJS.ProcessEnv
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
  programs: readonly ProgramStatus[]
}

export interface Window {
  id: string
  label: string
  panes: readonly Pane[]
}

export interface Session {
  id: string
  label: string
  windows: readonly Window[]
}

export interface BoardSnapshot {
  sessions: readonly Session[]
}

export interface RexTarget {
  sessionId: string
  windowId: string
  blockId: string
}

export interface PaneChange {
  blockId: string
  statusChanged: boolean
  ownerChanged: boolean
}

export type BoardUpdate =
  | { state: "live"; snapshot: BoardSnapshot; changes: readonly PaneChange[] }
  | { state: "reconnecting"; snapshot?: BoardSnapshot; error: string }
