import type { BoardOpenAction, BoardOrigin, BoardSourceInfo, BoardUpdate } from "@agent-board/sdk"

export interface SourceScope {
  primaryOnly?: boolean
  originBlock?: string
}

export interface BoardSource {
  info: BoardSourceInfo
  watch(signal: AbortSignal): AsyncIterable<BoardUpdate>
  view?(scope: SourceScope): BoardUpdate | undefined
  open?(
    taskId: string,
    origin: BoardOrigin | undefined,
    scope: SourceScope,
    signal: AbortSignal,
  ): Promise<BoardOpenAction | undefined>
}
