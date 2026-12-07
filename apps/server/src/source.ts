import type { BoardOpenAction, BoardOrigin, BoardSourceInfo, BoardTask, BoardUpdate } from "@terminal-board/sdk"

export interface SourceScope {
  primaryOnly?: boolean
  originBlock?: string
}

export interface BoardSource {
  info: BoardSourceInfo
  watch(signal: AbortSignal): AsyncIterable<BoardUpdate<BoardTask>>
  view?(scope: SourceScope): BoardUpdate<BoardTask> | undefined
  open?(
    taskId: string,
    origin: BoardOrigin | undefined,
    scope: SourceScope,
    signal: AbortSignal,
  ): Promise<BoardOpenAction | undefined>
}
