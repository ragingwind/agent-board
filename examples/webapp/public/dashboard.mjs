const statusNames = new Map([
  ["idle", ["Idle", "○"]],
  ["working", ["Working", "◉"]],
  ["blocked", ["Needs input", "◌"]],
  ["done", ["Done", "✓"]],
  ["error", ["Failed", "×"]],
])
const tabs = document.querySelector("#tabs")
const rows = document.querySelector("#rows")
const details = document.querySelector("#details")
const detailsContent = document.querySelector("#details-content")
const connection = document.querySelector("#connection")
const lastUpdate = document.querySelector("#last-update")
const hostSummary = document.querySelector("#host-summary")

let tasks = []
let states = ["", ...statusNames.keys()]
let filter = ""
let selectedId
let detailsTaskId
let updatedAt
let streamDisconnected = false

function escapeHtml(value) {
  const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }
  return String(value ?? "").replace(/[&<>"']/g, character => entities[character])
}

function status(state) {
  return statusNames.get(state) ?? [state || "Unknown", "·"]
}

function time(value) {
  return Date.parse(value) || 0
}

function elapsed(ms) {
  if (!Number.isFinite(ms)) return "—"
  const seconds = Math.max(0, Math.floor(ms / 1_000))
  if (seconds >= 86_400) return `${Math.floor(seconds / 86_400)}d`
  if (seconds >= 3_600) return `${Math.floor(seconds / 3_600)}h`
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m`
  return `${seconds}s`
}

function age(task) {
  return elapsed(Date.now() - Date.parse(task.updatedAt))
}

function location(task) {
  return task.host || task.source || "—"
}

function renderDetails(task) {
  const [label, icon] = status(task.state)
  const duration = elapsed((task.finishedAt ? Date.parse(task.finishedAt) : Date.now()) - Date.parse(task.startedAt))
  const activity = [...new Set([task.subtaskTitle, task.message].filter(Boolean))].join(" · ")
  detailsContent.innerHTML = `
    <h2>${escapeHtml(task.title)}</h2>
    <div class="detail-status">${icon} ${escapeHtml(label)}
      ${streamDisconnected || task.reconnecting ? '<span class="dim">· cached</span>' : ""}
    </div>
    <dl class="detail-meta">
      <dt>Location</dt><dd>${escapeHtml(location(task))}</dd>
      <dt>Agent</dt><dd>${escapeHtml(task.agent || "—")}</dd>
      <dt>Session</dt><dd>${escapeHtml(task.session || "—")}</dd>
      <dt>Duration</dt><dd>${duration}</dd>
      <dt>Updated</dt><dd>${age(task) === "—" ? "—" : `${age(task)} ago`}</dd>
    </dl>
    <div class="details-title">Latest activity</div>
    <p class="activity">${escapeHtml(activity || "—")}</p>`
}

function openDetails() {
  const task = tasks.find(task => task.id === selectedId)
  if (!task) return
  detailsTaskId = task.id
  renderDetails(task)
  details.showModal()
}

details.addEventListener("close", () => {
  detailsTaskId = undefined
  const row = rows.querySelector('[aria-pressed="true"]')
  const control = row ?? tabs.querySelector('[aria-pressed="true"]')
  control?.focus({ preventScroll: true })
})

function visibleTasks() {
  return filter ? tasks.filter(task => task.state === filter) : tasks
}

function render() {
  const active = document.activeElement
  const tabFocused = tabs.contains(active)
  const rowFocused = rows.contains(active)
  const visible = visibleTasks()
  const selected = visible.find(task => task.id === selectedId) ?? visible[0]
  selectedId = selected?.id
  const counts = new Map()
  for (const task of tasks) counts.set(task.state, (counts.get(task.state) ?? 0) + 1)

  tabs.innerHTML = states
    .map(state => {
      const label = state ? status(state)[0] : "All"
      return `<button class="tab" data-state="${escapeHtml(state)}" aria-pressed="${filter === state}">
      ${escapeHtml(label)} ${state ? (counts.get(state) ?? 0) : tasks.length}
    </button>`
    })
    .join("")

  rows.innerHTML =
    visible
      .map(task => {
        const [label, icon] = status(task.state)
        return `<button class="grid row" data-id="${escapeHtml(task.id)}" aria-pressed="${task.id === selectedId}"
      aria-haspopup="dialog"
      aria-label="${escapeHtml(`${task.title}, ${label}, ${task.agent || "unknown agent"}`)}"
      tabindex="${task.id === selectedId ? 0 : -1}">
      <span class="symbol" aria-hidden="true">${streamDisconnected || task.reconnecting ? "~" : icon}</span>
      <span>${escapeHtml(label)}</span>
      <span class="name" title="${escapeHtml(task.title)}">${escapeHtml(task.title)}</span>
      <span class="message">${escapeHtml(task.message || task.subtaskTitle || "—")}</span>
      <span class="location">${escapeHtml(location(task))}</span>
      <span class="agent">${escapeHtml(task.agent || "—")}</span>
      <span class="age" data-updated="${Date.parse(task.updatedAt)}">${age(task)}</span>
    </button>`
      })
      .join("") || '<p class="empty">No tasks in this view.</p>'
  if (details.open) {
    const task = tasks.find(task => task.id === detailsTaskId)
    if (task) renderDetails(task)
    else details.close()
  }

  document.querySelector("#task-count").textContent = tasks.length
  document.querySelector("#blocked-count").textContent = counts.get("blocked") ?? 0
  if (tabFocused) tabs.querySelector('[aria-pressed="true"]').focus({ preventScroll: true })
  if (rowFocused)
    (rows.querySelector('[aria-pressed="true"]') ?? tabs.querySelector('[aria-pressed="true"]')).focus({
      preventScroll: true,
    })
}

tabs.addEventListener("click", event => {
  const button = event.target.closest("[data-state]")
  if (!button) return
  filter = button.dataset.state
  render()
})
rows.addEventListener("click", event => {
  const button = event.target.closest("[data-id]")
  if (!button) return
  selectedId = button.dataset.id
  render()
  openDetails()
})

document.addEventListener("keydown", event => {
  if (details.open) return
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    event.preventDefault()
    const offset = event.key === "ArrowRight" ? 1 : -1
    filter = states[(states.indexOf(filter) + offset + states.length) % states.length]
    render()
    tabs.querySelector('[aria-pressed="true"]').scrollIntoView({ block: "nearest", inline: "nearest" })
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const visible = visibleTasks()
    if (!visible.length) return
    event.preventDefault()
    const index = visible.findIndex(task => task.id === selectedId)
    const offset = event.key === "ArrowDown" ? 1 : -1
    selectedId = visible[Math.max(0, Math.min(visible.length - 1, index + offset))].id
    render()
    rows.querySelector('[aria-pressed="true"]').focus()
  } else if (event.key === "Enter" && selectedId && (rows.contains(event.target) || event.target === document.body)) {
    event.preventDefault()
    openDetails()
  }
})

function renderClock() {
  if (updatedAt !== undefined) lastUpdate.textContent = ` · updated ${elapsed(Date.now() - updatedAt)} ago`
  for (const cell of rows.querySelectorAll("[data-updated]")) {
    cell.textContent = elapsed(Date.now() - Number(cell.dataset.updated))
  }
}

function setConnection(state, label, reason = "") {
  connection.dataset.state = state
  connection.textContent = label
  connection.title = reason
}

const events = new EventSource("/events")
events.addEventListener("error", () => {
  streamDisconnected = true
  setConnection("reconnecting", "Reconnecting")
  if (tasks.length) render()
})
events.addEventListener("message", event => {
  const update = JSON.parse(event.data)
  const snapshot = update.snapshot
  streamDisconnected = update.state === "reconnecting"

  if (snapshot) {
    tasks = [...snapshot.tasks].sort((left, right) => time(right.updatedAt) - time(left.updatedAt))
    states = [...new Set(["", ...statusNames.keys(), ...tasks.map(task => task.state).filter(Boolean)])]
    if (!states.includes(filter)) filter = ""
    const hosts = snapshot.hosts ?? []
    hostSummary.hidden = !hosts.length
    document.querySelector("#host-count").textContent =
      `${hosts.filter(host => host.state === "live").length}/${hosts.length}`
    render()
  } else if (tasks.length) {
    render()
  }

  const sources = snapshot?.sources ?? []
  const offline = sources.find(source => source.state === "reconnecting")
  if (update.state === "reconnecting" || offline) {
    setConnection("reconnecting", "Reconnecting", update.error ?? offline?.error)
  } else if (sources.some(source => source.state === "live")) {
    setConnection("live", "Live")
  } else {
    setConnection("connecting", "Connecting")
  }
  if (connection.dataset.state === "live") {
    updatedAt = Date.now()
    renderClock()
  }
})

setInterval(renderClock, 15_000)
