import type { EngineInterface } from 'claude-code'

import type { SessionLinks, SessionRef, Snapshot } from '../types'

const REGISTRY_KEY = 'sessions-2'
// Sessions are kept after they close (the mod cannot see an archive or a delete);
// only the oldest are dropped past this many.
const MAX_SESSIONS = 200
const MAX_WRITE_TRIES = 5
const TRUNK_BRANCHES = ['main', 'master', 'develop', 'HEAD']
const KEY_PATTERN = /[A-Z][A-Z0-9]+-\d+/gi

// `prs`: PR URLs the session was pinned to; absent in entries written before pins.
type Registry = Record<string, Omit<SessionRef, 'id'> & { keys: string[]; prs?: string[] }>

export const keysIn = (text: string) => [...new Set((text.match(KEY_PATTERN) ?? []).map(key => key.toUpperCase()))]

export async function currentBranch($: EngineInterface, cwd: string): Promise<string> {
  try {
    const { exitCode, stdout } = await $.process.run(['git', '-C', cwd, 'branch', '--show-current'], {
      timeoutMs: 5_000,
    })

    return exitCode === 0 ? stdout.trim() : ''
  } catch {
    return ''
  }
}

export function sessionKeys(branch: string, snapshot: Snapshot | null): string[] {
  if (!branch || TRUNK_BRANCHES.includes(branch)) return []
  const prs = snapshot ? [...snapshot.linked.items, ...snapshot.mine.items, ...snapshot.review.items] : []
  const fromPrs = prs.filter(pr => pr.branch === branch).flatMap(pr => [...pr.ticketKeys, ...keysIn(pr.title)])

  return [...new Set([...keysIn(branch), ...fromPrs])]
}

async function changeRegistry($: EngineInterface, change: (registry: Registry, now: number) => Registry) {
  for (let i = 0; i < MAX_WRITE_TRIES; i++) {
    const held = await $.store.get(REGISTRY_KEY, { isVersioned: true })
    const now = await $.clock.now()
    const next = change((held.value ?? {}) as Registry, now)
    const { isSet } = await $.store.set(REGISTRY_KEY, next, { ifVersion: held.version })
    if (isSet) return next
  }

  return undefined
}

const newest = (registry: Registry): Registry =>
  Object.fromEntries(
    Object.entries(registry)
      .sort(([, a], [, b]) => b.seenAt - a.seenAt)
      .slice(0, MAX_SESSIONS),
  )

export function sessionsByKey(registry: Registry): Record<string, SessionRef[]> {
  const byKey: Record<string, SessionRef[]> = {}
  for (const [id, { keys, prs: _prs, ...ref }] of Object.entries(registry)) {
    for (const key of keys) (byKey[key] ??= []).push({ id, ...ref })
  }
  for (const refs of Object.values(byKey)) refs.sort((a, b) => b.seenAt - a.seenAt)

  return byKey
}

export function sessionsByBranch(registry: Registry): Record<string, SessionRef[]> {
  const byBranch: Record<string, SessionRef[]> = {}
  for (const [id, { keys: _keys, prs: _prs, ...ref }] of Object.entries(registry)) {
    if (!ref.branch || TRUNK_BRANCHES.includes(ref.branch)) continue
    ;(byBranch[ref.branch] ??= []).push({ id, ...ref })
  }
  for (const refs of Object.values(byBranch)) refs.sort((a, b) => b.seenAt - a.seenAt)

  return byBranch
}

export function sessionsByPr(registry: Registry): Record<string, SessionRef[]> {
  const byPr: Record<string, SessionRef[]> = {}
  for (const [id, { keys: _keys, prs = [], ...ref }] of Object.entries(registry)) {
    for (const url of prs) (byPr[url] ??= []).push({ id, ...ref })
  }
  for (const refs of Object.values(byPr)) refs.sort((a, b) => b.seenAt - a.seenAt)

  return byPr
}

export async function publishSession(
  $: EngineInterface,
  sessionId: string,
  branch: string,
  cwd: string,
  keys: string[],
  prs: string[],
): Promise<SessionLinks> {
  const folder = cwd.split('/').filter(Boolean).pop() ?? cwd
  const registry = await changeRegistry($, (registry, now) =>
    newest({ ...registry, [sessionId]: { keys, prs, seenAt: now, branch, folder, cwd } }),
  )

  return {
    sessionId,
    mine: keys,
    prs,
    branch,
    byKey: registry ? sessionsByKey(registry) : {},
    byBranch: registry ? sessionsByBranch(registry) : {},
    byPr: registry ? sessionsByPr(registry) : {},
  }
}
