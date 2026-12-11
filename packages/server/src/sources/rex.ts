import type { BoardSource } from "../source.js"
import { createBoardProjection } from "../projection.js"
import type { RexBoard } from "../rex/index.js"

export function createRexSource(board: Pick<RexBoard, "watch" | "open">): BoardSource {
  const projection = createBoardProjection()
  return {
    info: {
      id: "rex",
      label: "Rex",
      states: [
        { id: "idle", shortcut: "i" },
        { id: "working", shortcut: "w" },
        { id: "blocked", shortcut: "b" },
        { id: "done", shortcut: "d" },
        { id: "error", shortcut: "e" },
      ],
    },
    async *watch(signal) {
      for await (const update of board.watch(signal)) {
        projection.receive(update)
        const view = projection.view()
        if (view) yield view
      }
    },
    view: scope => projection.view(scope),
    currentSession: scope => projection.sessionOf(scope.originBlock),
    async open(taskId, origin, scope, signal) {
      const target = projection.target(taskId, scope)
      if (!target) throw new Error("Task is no longer available")
      await board.open(target, signal, {
        blockId: projection.originBlock(target.server, origin?.blockId),
        clientId: origin?.clientId,
      })
      return undefined
    },
  }
}
