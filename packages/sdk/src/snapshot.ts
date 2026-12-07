import type { BoardSnapshot } from "./types.js"

export const snapshotScript = `
local function require_reply(value, err)
  if value == nil then error(err, 0) end
  return value
end

local attached = require_reply(rex.call("session.attach_all", { event_scope = "session" }))
local snapshot = { sessions = {} }
for _, listed in ipairs(attached.sessions or {}) do
  local view, view_err = rex.call("session.view", { session_id = listed.session_id })
  if view then
    local session = { id = view.session_id, label = view.label or "", windows = {} }
    table.insert(snapshot.sessions, session)
    for _, tab in ipairs(view.windows or {}) do
      local window = { id = tab.window_id, label = tab.label or "", panes = {} }
      table.insert(session.windows, window)
      for _, layer in ipairs(tab.layers or {}) do
        for _, block in ipairs(layer.blocks or {}) do
          if block.creator_name == "com.superlogical.terminal" then
            local pane = { id = block.block_id, label = block.label or "", owner = block.owner, programs = {} }
            table.insert(window.panes, pane)
            local status, status_err = rex.call("com.superlogical.terminal.program_status", {
              session_id = view.session_id, block_id = block.block_id, args = {}
            })
            if status then
              for _, record in ipairs(status.records or {}) do
                table.insert(pane.programs, {
                  id = record.id or "", state = record.state, app = record.effective_app or record.app,
                  title = record.title, message = record.msg, kind = record.kind,
                  progress = record.progress, updatedAt = record.updated_at
                })
              end
            elseif not tostring(status_err):find("code=not_found", 1, true)
                and not tostring(status_err):find("code=session_not_found", 1, true) then
              error(status_err, 0)
            end
          end
        end
      end
    end
  elseif not tostring(view_err):find("code=session_not_found", 1, true) then
    error(view_err, 0)
  end
end
return snapshot
`

function asArray<T>(value: readonly T[] | Record<string, never> | null | undefined): readonly T[] {
  if (Array.isArray(value)) return value
  if (value == null || (typeof value === "object" && Object.keys(value).length === 0)) return []
  throw new Error("Invalid list in Rex snapshot")
}

export function normalizeSnapshot(value: unknown, host: string): BoardSnapshot {
  if (value === null || typeof value !== "object" || !("sessions" in value)) {
    throw new Error("Invalid Rex snapshot")
  }
  const snapshot = value as BoardSnapshot
  return {
    sessions: asArray(snapshot.sessions).map(session => ({
      ...session,
      host,
      windows: asArray(session.windows).map(window => ({
        ...window,
        panes: asArray(window.panes).map(pane => ({ ...pane, programs: asArray(pane.programs) })),
      })),
    })),
  }
}
