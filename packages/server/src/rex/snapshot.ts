import type { BoardSnapshot } from "./types.js"

export function snapshotScript(includeConversation: boolean): string {
  return `
local function require_reply(value, err)
  if value == nil then error(err, 0) end
  return value
end

local claude_markers = { ["⏺"] = true, ["●"] = true }
local assistant_markers = { codex = { ["•"] = true }, ["claude-code"] = claude_markers, claude = claude_markers }
local function recent_reply(session, block, markers)
  local screen = rex.call("com.superlogical.terminal.format", {
    session_id = session, block_id = block, args = { format = "text", trim = true, unwrap = true, max_bytes = 32768 }
  })
  if not screen then return nil end
  local content = screen.content
  if screen.id then
    if not screen.total then return nil end
    local tail = rex.call("com.superlogical.terminal.blob_read", {
      session_id = session, block_id = block,
      args = { id = screen.id, offset = math.max(0, screen.total - 8192) }
    })
    if not tail or not tail.eof then return nil end
    content = tail.data
  end
  if type(content) ~= "string" then return nil end
  local latest
  for line in content:gmatch("[^" .. string.char(10) .. "]+") do
    local marker, reply = line:match("^%s*(%S+)%s+(%S.*)")
    if marker and markers[marker] then latest = reply end
  end
  return latest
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
                local app = record.effective_app or record.app
                local is_root = not record.id or record.id == ""
                if is_root and app == "codex" and record.owner and record.owner.pid
                  and not (record.title and record.title:find("%S"))
                  and (window.label == "" or window.label == "Window " .. window.id:sub(-8)) then
                  local title = rex.call("com.superlogical.terminal.title", {
                    session_id = view.session_id, block_id = block.block_id, args = {}
                  })
                  if title and title.owner and title.owner.pid == record.owner.pid then
                    pane.terminalTitle = title.title
                  end
                end
                local markers = assistant_markers[app]
                if ${includeConversation} and is_root and markers
                  and (record.state == "working" or record.state == "done" or not (record.msg and record.msg:find("%S"))) then
                  pane.recentReply = recent_reply(view.session_id, block.block_id, markers)
                end
                table.insert(pane.programs, {
                  id = record.id or "", state = record.state, app = app,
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
}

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
        panes: asArray(window.panes).map(({ terminalTitle, ...pane }) => {
          const title = terminalTitle?.trim().replace(/^[\u2801-\u28ff](?:\s+|$)/u, "")
          return { ...pane, programs: asArray(pane.programs), ...(title && { terminalTitle: title }) }
        }),
      })),
    })),
  }
}
