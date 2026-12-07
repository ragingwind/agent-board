import { readFileSync, statSync } from "node:fs"
import { PNG } from "pngjs"
import { createImage, type Image, type Key } from "tui"

const bundled = new Map(
  ["chatgpt", "claude", "gemini", "fx", "grok", "antigravity"].map(name => [
    name,
    new URL(`../assets/agents/${name}.png`, import.meta.url),
  ]),
)
const aliases = new Map([
  ["claude-code", "claude"],
  ["claudecode", "claude"],
  ["openai-codex", "codex"],
  ["gemini-cli", "gemini"],
  ["geminicli", "gemini"],
  ["open-code", "opencode"],
  ["github-copilot", "copilot"],
  ["githubcopilot", "copilot"],
  ["copilot-cli", "copilot"],
  ["cursor-agent", "cursor"],
  ["pi-coding-agent", "pi"],
  ["grokbot", "grok"],
])

function readIcon(path: string | URL): Image | undefined {
  try {
    const file = statSync(path)
    if (!file.isFile() || file.size > 8 * 1024 * 1024) return undefined
    const bytes = readFileSync(path)
    if (bytes.length < 24 || bytes.readUInt32BE(16) > 4096 || bytes.readUInt32BE(20) > 4096) return undefined
    const png = PNG.sync.read(bytes)
    const scale = Math.min(1, 48 / Math.max(png.width, png.height))
    const width = Math.max(1, Math.round(png.width * scale))
    const height = Math.max(1, Math.round(png.height * scale))
    if (scale === 1) return createImage(png.data, width, height)
    const pixels = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++) {
      const sourceY = Math.floor(((y + 0.5) * png.height) / height)
      for (let x = 0; x < width; x++) {
        const sourceX = Math.floor(((x + 0.5) * png.width) / width)
        const offset = (sourceY * png.width + sourceX) * 4
        pixels.set(png.data.subarray(offset, offset + 4), (y * width + x) * 4)
      }
    }
    return createImage(pixels, width, height)
  } catch {
    return undefined
  }
}

export function agentIconLookup(paths: Readonly<Record<string, string>>) {
  const configured = new Map(Object.entries(paths).map(([name, path]) => [name.toLowerCase(), path]))
  const cache = new Map<string | URL, Image | undefined>()
  return (app: string | undefined, graphics: boolean) => {
    if (!app) return undefined
    const name = app.toLowerCase()
    const type = aliases.get(name) ?? name
    const path = configured.get(name) ?? configured.get(type) ?? bundled.get(type === "codex" ? "chatgpt" : type)
    if (!path) return undefined
    if (graphics && !cache.has(path)) cache.set(path, readIcon(path))
    return { image: graphics ? cache.get(path) : undefined }
  }
}

const graphicsQueryId = 42597
export const graphicsQuery = `\x1b_Ga=q,t=d,f=32,s=1,v=1,i=${graphicsQueryId};AAAAAA==\x1b\\`

export function acceptsGraphicsQuery(key: Key): boolean {
  return key.name === "reply" && key.text === `Gi=${graphicsQueryId};OK`
}
