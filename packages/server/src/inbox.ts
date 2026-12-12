import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type {
  BoardSourceId,
  BoardTask,
  BoardUpdate,
  HostConnection,
  InboxDismissInput,
  InboxEntry,
  InboxMessageInput,
  InboxPriority,
  InboxReadInput,
  InboxReason,
} from "@agent-board/sdk"

export interface InboxStoreOptions {
  path?: string
  maxEntries?: number
}

interface SourceTracker {
  initialized: boolean
  sourceState?: "live" | "reconnecting"
  tasks: Map<string, BoardTask>
  hosts: Map<string, HostConnection["state"]>
}

interface InboxScopeFilter {
  source?: BoardSourceId
  combined?: boolean
  primaryHost?: string
}

const priorities = new Set<InboxPriority>(["high", "normal", "low"])
const reasons = new Set<InboxReason>(["blocked", "error", "connection", "done", "owner", "message", "custom"])
const sources = new Set<BoardSourceId>(["rex", "herdr"])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function taskActivity(task: BoardTask): string {
  const first = task.subtaskTitle?.trim()
  const second = task.message?.trim()
  if (first && second && first !== second) return `${first} · ${second}`
  return first || second || ""
}

function parseStoredEntry(value: unknown): InboxEntry | undefined {
  if (!isRecord(value)) return undefined
  const { id, priority, reason, title, message, createdAt, read } = value
  if (
    typeof id !== "string" ||
    !id ||
    !priorities.has(priority as InboxPriority) ||
    !reasons.has(reason as InboxReason) ||
    typeof title !== "string" ||
    !title.trim() ||
    typeof message !== "string" ||
    !message.trim() ||
    typeof createdAt !== "string" ||
    !Number.isFinite(Date.parse(createdAt)) ||
    typeof read !== "boolean"
  ) {
    return undefined
  }
  const source = sources.has(value.source as BoardSourceId) ? (value.source as BoardSourceId) : undefined
  return {
    id,
    ...(optionalText(value.taskId) ? { taskId: optionalText(value.taskId) } : {}),
    ...(source ? { source } : {}),
    priority: priority as InboxPriority,
    reason: reason as InboxReason,
    title: title.trim(),
    ...(optionalText(value.agent) ? { agent: optionalText(value.agent) } : {}),
    ...(optionalText(value.state) ? { state: optionalText(value.state) } : {}),
    ...(optionalText(value.previousState) ? { previousState: optionalText(value.previousState) } : {}),
    message: message.trim(),
    ...(optionalText(value.host) ? { host: optionalText(value.host) } : {}),
    ...(optionalText(value.session) ? { session: optionalText(value.session) } : {}),
    ...(optionalText(value.window) ? { window: optionalText(value.window) } : {}),
    ...(optionalText(value.pane) ? { pane: optionalText(value.pane) } : {}),
    ...(typeof value.openable === "boolean" ? { openable: value.openable } : {}),
    createdAt,
    read,
  }
}

function sortNewestFirst(list: InboxEntry[]): InboxEntry[] {
  return list
    .map((entry, index) => ({ entry, index, time: Date.parse(entry.createdAt) || 0 }))
    .sort((left, right) => right.time - left.time || left.index - right.index)
    .map(({ entry }) => entry)
}

function matchesScope(entry: InboxEntry, scope: InboxScopeFilter): boolean {
  if (scope.source && entry.source && entry.source !== scope.source) return false
  if (scope.primaryHost && entry.host && entry.host !== scope.primaryHost) return false
  return true
}

function normalizeTaskId(entry: InboxEntry, combined?: boolean): InboxEntry {
  if (!combined || !entry.source || !entry.taskId) return entry
  const prefix = `${entry.source}:`
  return entry.taskId.startsWith(prefix) ? entry : { ...entry, taskId: `${prefix}${entry.taskId}` }
}

function classifyTaskChange(
  task: BoardTask,
  previous: BoardTask | undefined,
  stateChanged: boolean,
  messageChanged: boolean,
  ownerChanged: boolean,
  messageText: string,
): { priority: InboxPriority; reason: InboxReason; message: string } | undefined {
  if (task.state === "blocked" && (stateChanged || messageChanged)) {
    return { priority: "high", reason: "blocked", message: messageText || "Waiting for input" }
  }
  if (task.state === "error" && (stateChanged || messageChanged)) {
    return { priority: "high", reason: "error", message: messageText || "Task failed" }
  }
  if (task.state === "done" && (stateChanged || messageChanged)) {
    return { priority: "normal", reason: "done", message: messageText || "Task completed" }
  }
  if (ownerChanged && !stateChanged && !messageChanged) {
    return {
      priority: "normal",
      reason: "owner",
      message: task.owner ? `Owner changed to ${task.owner}` : "Owner changed",
    }
  }
  if (stateChanged || messageChanged) {
    const fallback = previous ? `${previous.state} → ${task.state}` : `Started (${task.state})`
    return { priority: "low", reason: "message", message: messageText || fallback }
  }
  return undefined
}

export function createInboxStore(options: InboxStoreOptions = {}) {
  const path = options.path
  const maxEntries = options.maxEntries ?? 500
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError("maxInboxEntries must be a positive integer")
  }
  const trackers = new Map<BoardSourceId, SourceTracker>()
  let list: InboxEntry[] = []
  let writeSeq = 0

  if (path) {
    try {
      const content = readFileSync(path, "utf8")
      const loaded: InboxEntry[] = []
      for (const line of content.split("\n")) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = parseStoredEntry(JSON.parse(trimmed))
          if (parsed) loaded.push(parsed)
        } catch {
          // Ignore malformed JSONL lines so a partial write never blocks startup.
        }
      }
      list = sortNewestFirst(loaded).slice(0, maxEntries)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }

  function persist(): void {
    if (!path) return
    mkdirSync(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.${++writeSeq}.tmp`
    const payload = list.length ? `${list.map(entry => JSON.stringify(entry)).join("\n")}\n` : ""
    writeFileSync(temp, payload, "utf8")
    renameSync(temp, path)
  }

  function insert(entry: InboxEntry): void {
    list.unshift(entry)
    list = sortNewestFirst(list).slice(0, maxEntries)
  }

  function isDuplicateForTask(
    source: BoardSourceId,
    taskId: string,
    state: string,
    reason: InboxReason,
    message: string,
  ) {
    const latest = list.find(entry => entry.source === source && entry.taskId === taskId)
    return Boolean(latest && latest.state === state && latest.reason === reason && latest.message === message)
  }

  function recordUpdate(source: BoardSourceId, update: BoardUpdate<BoardTask>): boolean {
    let tracker = trackers.get(source)
    if (!tracker) {
      tracker = { initialized: false, tasks: new Map(), hosts: new Map() }
      trackers.set(source, tracker)
    }
    const observedAt = new Date().toISOString()
    if (update.state === "reconnecting") {
      let added = false
      const hasOfflineHost = update.snapshot?.hosts?.some(host => host.state === "reconnecting")
      if (tracker.initialized && tracker.sourceState === "live" && !hasOfflineHost) {
        insert({
          id: randomUUID(),
          source,
          priority: "high",
          reason: "connection",
          title: source === "herdr" ? "Herdr" : "Rex",
          message: update.error || "Source reconnecting",
          createdAt: observedAt,
          read: false,
        })
        added = true
      }
      tracker.sourceState = "reconnecting"
      if (added) persist()
      return added
    }

    if (!tracker.initialized) {
      tracker.initialized = true
      tracker.sourceState = "live"
      tracker.tasks = new Map(update.snapshot.tasks.map(task => [task.id, task]))
      tracker.hosts = new Map((update.snapshot.hosts ?? []).map(host => [host.label, host.state]))
      return false
    }

    let added = false
    const nextHosts = new Map<string, HostConnection["state"]>()
    for (const host of update.snapshot.hosts ?? []) {
      const previous = tracker.hosts.get(host.label)
      nextHosts.set(host.label, host.state)
      if (previous !== "reconnecting" && host.state === "reconnecting") {
        insert({
          id: randomUUID(),
          source,
          priority: "high",
          reason: "connection",
          title: host.label,
          host: host.label,
          message: host.error || "Host reconnecting",
          createdAt: observedAt,
          read: false,
        })
        added = true
      } else if (previous === "reconnecting" && host.state === "live") {
        insert({
          id: randomUUID(),
          source,
          priority: "low",
          reason: "connection",
          title: host.label,
          host: host.label,
          message: "Host reconnected",
          createdAt: observedAt,
          read: false,
        })
        added = true
      }
    }
    if (tracker.sourceState === "reconnecting" && !update.snapshot.hosts?.length) {
      insert({
        id: randomUUID(),
        source,
        priority: "low",
        reason: "connection",
        title: source === "herdr" ? "Herdr" : "Rex",
        message: "Source reconnected",
        createdAt: observedAt,
        read: false,
      })
      added = true
    }

    const ownerChangedIds = new Set(update.ownerChangedIds)
    const nextTasks = new Map<string, BoardTask>()
    for (const task of update.snapshot.tasks) {
      nextTasks.set(task.id, task)
      if (task.reconnecting) continue
      const previous = tracker.tasks.get(task.id)
      const stateChanged = !previous || previous.state !== task.state
      const messageText = taskActivity(task)
      const previousMessage = previous ? taskActivity(previous) : ""
      const messageChanged = Boolean(messageText) && messageText !== previousMessage
      const ownerChanged = ownerChangedIds.has(task.id)
      if (!stateChanged && !messageChanged && !ownerChanged) continue
      const classified = classifyTaskChange(task, previous, stateChanged, messageChanged, ownerChanged, messageText)
      if (!classified) continue
      if (isDuplicateForTask(source, task.id, task.state, classified.reason, classified.message)) continue
      insert({
        id: randomUUID(),
        taskId: task.id,
        source,
        priority: classified.priority,
        reason: classified.reason,
        title: task.title,
        ...(task.agent ? { agent: task.agent } : {}),
        state: task.state,
        ...(previous && previous.state !== task.state ? { previousState: previous.state } : {}),
        message: classified.message,
        ...(task.host ? { host: task.host } : {}),
        ...(task.session ? { session: task.session } : {}),
        ...(task.window ? { window: task.window } : {}),
        ...(task.pane ? { pane: task.pane } : {}),
        ...(task.openable !== undefined ? { openable: task.openable } : {}),
        createdAt: observedAt,
        read: false,
      })
      added = true
    }

    tracker.sourceState = "live"
    tracker.tasks = nextTasks
    tracker.hosts = nextHosts
    if (added) persist()
    return added
  }

  function push(input: InboxMessageInput, defaultSource?: BoardSourceId): InboxEntry {
    const title = optionalText(input.title)
    const message = optionalText(input.message)
    if (!title) throw new Error("Inbox entry title is required")
    if (!message) throw new Error("Inbox entry message is required")
    const priority = input.priority ?? "normal"
    if (!priorities.has(priority)) throw new Error("Invalid inbox priority")
    const reason = input.reason ?? "custom"
    if (!reasons.has(reason)) throw new Error("Invalid inbox reason")
    const source = input.source ?? defaultSource
    if (source !== undefined && !sources.has(source)) throw new Error("Invalid inbox source")
    const createdAt = input.createdAt ?? new Date().toISOString()
    if (!Number.isFinite(Date.parse(createdAt))) throw new Error("Invalid inbox createdAt timestamp")
    const entry: InboxEntry = {
      id: randomUUID(),
      ...(optionalText(input.taskId) ? { taskId: optionalText(input.taskId) } : {}),
      ...(source ? { source } : {}),
      priority,
      reason,
      title,
      ...(optionalText(input.agent) ? { agent: optionalText(input.agent) } : {}),
      ...(optionalText(input.state) ? { state: optionalText(input.state) } : {}),
      ...(optionalText(input.previousState) ? { previousState: optionalText(input.previousState) } : {}),
      message,
      ...(optionalText(input.host) ? { host: optionalText(input.host) } : {}),
      ...(optionalText(input.session) ? { session: optionalText(input.session) } : {}),
      ...(optionalText(input.window) ? { window: optionalText(input.window) } : {}),
      ...(optionalText(input.pane) ? { pane: optionalText(input.pane) } : {}),
      ...(typeof input.openable === "boolean" ? { openable: input.openable } : {}),
      createdAt,
      read: false,
    }
    insert(entry)
    persist()
    return entry
  }

  function markRead(input: InboxReadInput, scope: InboxScopeFilter = {}): boolean {
    const targetRead = input.read ?? true
    const ids = input.ids ? new Set(input.ids) : undefined
    if (!ids?.size && !input.all) return false
    let changed = false
    list = list.map(entry => {
      if (!matchesScope(entry, scope)) return entry
      if (input.session !== undefined && entry.session !== input.session) return entry
      const selected = ids ? ids.has(entry.id) : Boolean(input.all)
      if (!selected || entry.read === targetRead) return entry
      changed = true
      return { ...entry, read: targetRead }
    })
    if (changed) persist()
    return changed
  }

  function dismiss(input: InboxDismissInput, scope: InboxScopeFilter = {}): boolean {
    const ids = input.ids ? new Set(input.ids) : undefined
    if (!ids?.size && !input.readOnly && !input.all) return false
    const before = list.length
    list = list.filter(entry => {
      if (!matchesScope(entry, scope)) return true
      if (input.session !== undefined && entry.session !== input.session) return true
      if (input.all) return false
      if (ids?.has(entry.id)) return false
      if (input.readOnly && entry.read) return false
      return true
    })
    const changed = list.length !== before
    if (changed) persist()
    return changed
  }

  function entries(scope: InboxScopeFilter = {}): readonly InboxEntry[] {
    return list.filter(entry => matchesScope(entry, scope)).map(entry => normalizeTaskId(entry, scope.combined))
  }

  return { recordUpdate, push, markRead, dismiss, entries }
}
