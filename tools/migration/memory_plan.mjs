export function findMissingMemories(entries, existing) {
  const key = item => JSON.stringify([item.persona ?? '', item.description.trim(), item.body.trim()])
  const available = new Map()
  for (const item of existing) {
    const identity = key(item)
    available.set(identity, (available.get(identity) ?? 0) + 1)
  }
  const missing = []
  for (const entry of entries) {
    const identity = key(entry)
    const count = available.get(identity) ?? 0
    if (count)
      available.set(identity, count - 1)
    else
      missing.push(entry)
  }
  return missing
}
