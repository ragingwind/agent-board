import {
  parseBoardSourceId,
  parseBoardSources,
  parseVercelUrl,
  readBoardSettings,
  updateBoardSources,
} from "@agent-board/sdk/config"

const usage = `Usage: agent-browser board list
       agent-browser board add <rex|herdr|vercel> [--url=<url>]
       agent-browser board remove <rex|herdr|vercel>`

export function configureBoardSources(args: readonly string[]): void {
  const [command, name, ...options] = args
  if (command === undefined || command === "--help" || command === "-h") {
    process.stdout.write(`${usage}\n`)
    return
  }
  if (command === "list" && name === undefined) {
    const sources = parseBoardSources(readBoardSettings().settings.boardSources)
    for (const source of sources) {
      const endpoint = source.id === "vercel" ? `\t${source.url || "team board"}` : ""
      process.stdout.write(`${source.id}${endpoint}\n`)
    }
    return
  }
  if (command !== "add" && command !== "remove") throw new Error(usage)
  if (name === undefined) throw new Error(usage)
  const id = parseBoardSourceId(name)
  let url: string | undefined
  if (options.length > 0) {
    if (command !== "add" || id !== "vercel") throw new Error(usage)
    if (options.length === 1 && options[0].startsWith("--url=")) url = parseVercelUrl(options[0].slice(6))
    else if (options.length === 2 && options[0] === "--url") url = parseVercelUrl(options[1])
    else throw new Error(usage)
  }
  const path = updateBoardSources(current => {
    const existing = current.find(source => source.id === id)
    if (command === "add") {
      if (existing) return current.map(source => (source.id === id && url !== undefined ? { ...source, url } : source))
      return [...current, { id, url: id === "vercel" ? (url ?? "") : undefined }]
    }
    if (!existing) throw new Error(`Board source ${id} is not registered`)
    return current.filter(source => source.id !== id)
  })
  process.stdout.write(`Saved board sources to ${path}\nRestart the Agent Board server to apply these changes.\n`)
}
