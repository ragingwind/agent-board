import type { BoardTask, BoardUpdate } from "@terminal-board/sdk"

function isActive(task: BoardTask | undefined): boolean {
  return task?.state === "working" || task?.state === "blocked"
}

function isStopped(task: BoardTask): boolean {
  return task.state === "idle" || task.state === "done" || task.state === "error"
}

function hasSameActivity(previous: BoardTask | undefined, task: BoardTask): boolean {
  return (
    previous?.state === task.state &&
    previous.title === task.title &&
    previous.subtaskTitle === task.subtaskTitle &&
    previous.agent === task.agent &&
    previous.kind === task.kind &&
    previous.progress === task.progress &&
    previous.message === task.message
  )
}

export function trackTaskTiming(
  tasks: readonly BoardTask[],
  previousTasks: ReadonlyMap<string, BoardTask>,
  previousUpdate: BoardUpdate<BoardTask> | undefined,
): Map<string, BoardTask> {
  const observedAt = new Date().toISOString()
  const hosts = previousUpdate?.snapshot?.hosts
  const liveHosts = hosts && new Set(hosts.filter(host => host.state === "live").map(host => host.label))
  return new Map(
    tasks.map(task => {
      const previous = previousTasks.get(task.id)
      if (task.reconnecting) {
        return [task.id, { ...previous, ...task, updatedAt: task.updatedAt ?? previous?.updatedAt }]
      }
      const continuous =
        previousUpdate?.state === "live" &&
        !previous?.reconnecting &&
        (!liveHosts || !task.host || liveHosts.has(task.host))
      const sameActivity = hasSameActivity(previous, task)
      const updatedAt = task.updatedAt ?? (sameActivity ? previous?.updatedAt : continuous ? observedAt : undefined)
      let startedAt: string | undefined
      let finishedAt: string | undefined
      if (isActive(task)) {
        if (continuous && isActive(previous)) startedAt = previous?.startedAt
        else if (continuous && task.state === "working" && (!previous || isStopped(previous))) startedAt = observedAt
      } else if (isStopped(task)) {
        if (continuous && isActive(previous) && previous?.startedAt) {
          startedAt = previous.startedAt
          finishedAt = observedAt
        } else if (
          previous?.state === task.state &&
          previous.title === task.title &&
          previous.subtaskTitle === task.subtaskTitle
        ) {
          startedAt = previous.startedAt
          finishedAt = previous.finishedAt
        }
      }
      return [task.id, { ...task, updatedAt, startedAt, finishedAt }]
    }),
  )
}
