import { clusterAt, clusterEnd, clusterWidth, truncate, widthOf } from "tui"

export const hostAliasWidth = 12

export function plain(value: string): string {
  return value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
}

function keyOf(value: string): string {
  return value.normalize("NFKC").toLowerCase()
}

function* shortened(host: string, width: number, keepTail: boolean): Generator<string> {
  if (!keepTail) yield truncate(host, width)
  const endings: { offset: number; width: number }[] = []
  let cells = 0
  for (let offset = 0; offset < host.length; ) {
    const cluster = clusterAt(host, offset)
    endings.push({ offset, width: cells })
    cells += clusterWidth(cluster)
    offset = clusterEnd(cluster)
  }
  for (const { offset, width: before } of endings) {
    const tailWidth = cells - before
    const prefixWidth = width - 1 - tailWidth
    if (prefixWidth < 1 || before === 0) continue
    yield `${truncate(host.slice(0, offset), prefixWidth, "")}…${host.slice(offset)}`
  }
  if (keepTail) yield truncate(host, width)
}

export function generateHostAliases(
  hosts: Iterable<string>,
  overrides: Readonly<Record<string, string>>,
  width = hostAliasWidth,
): Map<string, string> {
  const limit = Math.min(width, hostAliasWidth)
  const aliases = new Map<string, string>()
  if (limit < 1) return aliases
  const names = [...new Set(hosts)].filter(Boolean).sort()
  const original = new Set(names.map(keyOf))
  const used = new Set<string>()
  const families = new Map<string, number>()
  const suffixOwners = new Map<string, number>()
  const entries = names.map(name => {
    const parts = [...name.matchAll(/[^._\s-]+/gu)]
    const last = parts.at(-1)
    const family = last && parts.length > 1 && /^\d+$/.test(last[0]) ? keyOf(name.slice(0, last.index)) : undefined
    if (family) families.set(family, (families.get(family) ?? 0) + 1)
    const suffixes = parts
      .slice(0, -1)
      .toReversed()
      .map(part => name.slice(part.index))
    for (const suffix of new Set(suffixes.map(keyOf))) {
      suffixOwners.set(suffix, (suffixOwners.get(suffix) ?? 0) + 1)
    }
    return { name, family, suffixes }
  })

  function assign(name: string, candidate: string): boolean {
    const key = keyOf(candidate)
    const size = widthOf(candidate)
    if (size < 1 || size > limit || used.has(key) || (original.has(key) && key !== keyOf(name))) return false
    aliases.set(name, candidate)
    used.add(key)
    return true
  }

  for (const name of names) {
    if (Object.hasOwn(overrides, name)) assign(name, overrides[name])
  }
  for (const { name, family, suffixes } of entries) {
    if (aliases.has(name)) continue
    const patterned = family !== undefined && (families.get(family) ?? 0) > 1
    const found = patterned && suffixes.some(suffix => suffixOwners.get(keyOf(suffix)) === 1 && assign(name, suffix))
    if (found || assign(name, name)) continue
    for (const candidate of shortened(name, limit, patterned)) {
      if (assign(name, candidate)) break
    }
  }
  for (const name of names) {
    if (aliases.has(name)) continue
    for (let index = 0; index <= names.length * 2; index++) {
      const id = index.toString(36)
      if (id.length > limit) break
      const suffix = id.length === limit ? id : `~${id}`
      if (assign(name, truncate(name, limit - suffix.length, "") + suffix)) break
    }
  }
  return aliases
}
