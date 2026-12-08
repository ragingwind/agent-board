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
const iconSize = 48

function readIcon(path: string | URL): Image | undefined {
  try {
    const file = statSync(path)
    if (!file.isFile() || file.size > 8 * 1024 * 1024) return undefined
    const bytes = readFileSync(path)
    if (bytes.length < 24 || bytes.readUInt32BE(16) > 4096 || bytes.readUInt32BE(20) > 4096) return undefined
    const png = PNG.sync.read(bytes)
    const scale = Math.min(1, iconSize / Math.max(png.width, png.height))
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

function selectedIcon(image: Image): Image {
  let hasWhitePixels = false
  for (let offset = 0; offset < image.pixels.length; offset += 4) {
    if (image.pixels[offset + 3] < 128) continue
    const [red, green, blue] = image.pixels.subarray(offset, offset + 3)
    const darkest = Math.min(red, green, blue)
    if (darkest < 190 || Math.max(red, green, blue) - darkest > 25) return image
    hasWhitePixels = true
  }
  if (!hasWhitePixels) return image

  const pixels = new Uint8Array(iconSize * iconSize * 4)
  const radius = iconSize / 2
  const color = [32, 36, 46]
  for (let y = 0; y < iconSize; y++) {
    for (let x = 0; x < iconSize; x++) {
      const coverage = Math.min(1, Math.max(0, radius - Math.hypot(x + 0.5 - radius, y + 0.5 - radius)))
      const offset = (y * iconSize + x) * 4
      pixels.set(color, offset)
      pixels[offset + 3] = Math.round(coverage * 255)
    }
  }

  const scale = (Math.floor(iconSize / Math.SQRT2) - 2) / Math.max(image.width, image.height)
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  const left = Math.floor((iconSize - width) / 2)
  const top = Math.floor((iconSize - height) / 2)
  for (let y = 0; y < height; y++) {
    const sourceY = Math.floor(((y + 0.5) * image.height) / height)
    for (let x = 0; x < width; x++) {
      const sourceX = Math.floor(((x + 0.5) * image.width) / width)
      const source = (sourceY * image.width + sourceX) * 4
      const target = ((top + y) * iconSize + left + x) * 4
      const alpha = image.pixels[source + 3] / 255
      for (let channel = 0; channel < 3; channel++) {
        pixels[target + channel] = Math.round(image.pixels[source + channel] * alpha + color[channel] * (1 - alpha))
      }
    }
  }
  return createImage(pixels, iconSize, iconSize)
}

export function agentIconLookup(paths: Readonly<Record<string, string>>) {
  const configured = new Map(Object.entries(paths).map(([name, path]) => [name.toLowerCase(), path]))
  const cache = new Map<string | URL, { image: Image; selected?: Image } | undefined>()
  return (app: string | undefined, graphics: boolean, selected = false) => {
    if (!app) return undefined
    const name = app.toLowerCase()
    const type = aliases.get(name) ?? name
    const path = configured.get(name) ?? configured.get(type) ?? bundled.get(type === "codex" ? "chatgpt" : type)
    if (!path) return undefined
    if (!graphics) return { image: undefined }
    if (!cache.has(path)) {
      const image = readIcon(path)
      cache.set(path, image && { image })
    }
    const icon = cache.get(path)
    if (!icon) return { image: undefined }
    if (!selected) return { image: icon.image }
    icon.selected ??= selectedIcon(icon.image)
    return { image: icon.selected }
  }
}

const graphicsQueryId = 42597
export const graphicsQuery = `\x1b_Ga=q,t=d,f=32,s=1,v=1,i=${graphicsQueryId};AAAAAA==\x1b\\`

export function acceptsGraphicsQuery(key: Key): boolean {
  return key.name === "reply" && key.text === `Gi=${graphicsQueryId};OK`
}
