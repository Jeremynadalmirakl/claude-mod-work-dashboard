import { atom, read, update } from 'claude-code'
import type { ElementTable, EngineInterface, Register, RenderChildren, RenderSurface, ThemeKey } from 'claude-code'

import type { CiState, JiraIssue, MergeState, MoveState, Pins, SessionLinks, SessionRef, PullRequest, Reviewer, ReviewState, Section, Snapshot } from '../types'
import { applyTransition, fetchSnapshot, fetchTransitions } from './fetchers'
import { currentBranch, publishSession, sessionKeys } from './sessions'

const PANE = 'work-dashboard'
const TITLE = 'My work'
const REFRESH_EVERY_MS = 60_000
// Another session refreshed this recently: reuse its snapshot from the store.
const FRESH_FOR_MS = 55_000
const STORE_KEY = 'snapshot-3'
const HIDDEN_KEY = 'hidden-prs'

// Change the shape tag when Snapshot's fields change.
const snapshotAtom = atom({ plugin: 'work-dashboard', key: 'snapshot' } as const, null, {
  shape: 'snapshot-3',
})
const loadingAtom = atom({ plugin: 'work-dashboard', key: 'isLoading' } as const, false)
const collapsedAtom = atom({ plugin: 'work-dashboard', key: 'collapsed' } as const, [] as string[])

const hiddenAtom = atom({ plugin: 'work-dashboard', key: 'hidden' } as const, [] as string[])

async function setHidden($: EngineInterface, change: (urls: string[]) => string[]) {
  const next = await update($, hiddenAtom, change)
  await $.store.set(HIDDEN_KEY, next)
}

const allUrls = (snapshot: Snapshot) =>
  new Set([...snapshot.linked.items, ...snapshot.mine.items, ...snapshot.review.items].map(pr => pr.url))

const movingAtom = atom({ plugin: 'work-dashboard', key: 'moving' } as const, null as MoveState | null)

async function startMove($: EngineInterface, key: string) {
  await update($, movingAtom, () => ({ key, transitions: [], isBusy: true }))
  const result = await fetchTransitions($, key)
  await update($, movingAtom, current =>
    current?.key !== key
      ? current
      : 'error' in result
        ? { key, transitions: [], isBusy: false, error: result.error }
        : { key, transitions: result.transitions, isBusy: false },
  )
}

async function move($: EngineInterface, key: string, transitionId: string) {
  await update($, movingAtom, current => (current ? { ...current, isBusy: true, error: undefined } : current))
  const { error } = await applyTransition($, key, transitionId)
  if (error) {
    await update($, movingAtom, current => (current ? { ...current, isBusy: false, error } : current))

    return
  }
  await update($, movingAtom, () => null)
  await refresh($, true)
}

type MoveActions = {
  links: SessionLinks
  pinnedKeys: string[]
  onPin: (key: string) => void
  openSessions: string | null
  onToggleSessions: (key: string) => void
  onCopy: (text: string, surface: string) => void
  highlight: string
  moving: MoveState | null
  onStart: (key: string) => void
  onMove: (key: string, transitionId: string) => void
  onCancel: () => void
}

const toggleGroup = ($: EngineInterface, id: string) =>
  update($, collapsedAtom, ids => (ids.includes(id) ? ids.filter(one => one !== id) : [...ids, id]))

const NO_LINKS: SessionLinks = { sessionId: '', mine: [], prs: [], branch: '', byKey: {}, byBranch: {}, byPr: {} }
const linksAtom = atom({ plugin: 'work-dashboard', key: 'links' } as const, NO_LINKS, { shape: 'links-4' })
const openSessionsAtom = atom({ plugin: 'work-dashboard', key: 'openSessions' } as const, null as string | null)

let sessionCwd: string | undefined

const NO_PINS: Pins = { keys: [], prs: [] }
const pinsAtom = atom({ plugin: 'work-dashboard', key: 'pins' } as const, NO_PINS)

async function publishLinks($: EngineInterface, snapshot: Snapshot | null) {
  if (!sessionCwd) return
  const branch = await currentBranch($, sessionCwd)
  const pins = await read($, pinsAtom)
  const keys = [...new Set([...sessionKeys(branch, snapshot), ...pins.keys])]
  const links = await publishSession($, await $.session.id(), branch, sessionCwd, keys, pins.prs)
  await update($, linksAtom, () => links)
}

const toggled = (list: string[], id: string) => (list.includes(id) ? list.filter(one => one !== id) : [...list, id])

async function togglePin($: EngineInterface, kind: keyof Pins, id: string) {
  // Kept with the conversation, so a resumed session keeps its pins.
  await update($, pinsAtom, pins => ({ ...pins, [kind]: toggled(pins[kind], id) }), { lasts: 'transcript' })
  await publishLinks($, await read($, snapshotAtom))
}

let inFlight: Promise<void> | undefined

async function refresh($: EngineInterface, isForced = false): Promise<void> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      const stored = (await $.store.get(STORE_KEY)) as Snapshot | undefined
      if (!isForced && stored && (await $.clock.now()) - stored.fetchedAt < FRESH_FOR_MS) {
        await update($, snapshotAtom, () => stored)
        await publishLinks($, stored)

        return
      }
      await update($, loadingAtom, () => true)
      const snapshot = await fetchSnapshot($)
      await $.store.set(STORE_KEY, snapshot)
      await update($, snapshotAtom, () => snapshot)
      const present = allUrls(snapshot)
      await setHidden($, urls => urls.filter(url => present.has(url)))
      await publishLinks($, snapshot)
    } finally {
      await update($, loadingAtom, () => false)
      inFlight = undefined
    }
  })()

  return inFlight
}

const openPane = ($: EngineInterface) => $.ui.open({ id: PANE, title: TITLE })

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    sessionCwd = started.cwd
    await $.command.register({ name: 'work', description: 'Open the My work pane (Jira tickets and GitHub PRs)' })
    await $.command.register({ name: 'work-refresh', description: 'Refresh the My work pane now' })
    const hidden = (await $.store.get(HIDDEN_KEY)) as string[] | undefined
    await update($, hiddenAtom, () => hidden ?? [])
    void openPane($)
    void refresh($)
    $.clock.every(REFRESH_EVERY_MS, () => void refresh($))

    return started
  })

  on('command.run', { command: 'work' }, async $ => {
    await openPane($)

    return { text: 'My work pane opened.' }
  })

  on('command.run', { command: 'work-refresh' }, async $ => {
    await refresh($, true)

    return { text: 'My work pane refreshed.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const snapshot = await read($, snapshotAtom)
    const isLoading = await read($, loadingAtom)
    const collapsed = await read($, collapsedAtom)
    const isTerminal = e.surface === 'terminal'
    const hidden = await read($, hiddenAtom)
    const visible = (section: Section<PullRequest>) => ({
      ...section,
      items: section.items.filter(pr => !hidden.includes(pr.url)),
    })
    const links = await read($, linksAtom)
    const pins = await read($, pinsAtom)
    const highlight = isTerminal ? 'userMessageBackground' : 'bg-accent'
    const moveActions: MoveActions = {
      links,
      pinnedKeys: pins.keys,
      onPin: key => void togglePin($, 'keys', key),
      openSessions: await read($, openSessionsAtom),
      onCopy: (text, surface) =>
        void $.ui.copy({ text, surface: surface as RenderSurface }).then(result =>
          $.ui.toast(result.isCopied ? 'Resume command copied' : `Copy failed: ${result.reason}`),
        ),
      onToggleSessions: key => void update($, openSessionsAtom, open => (open === key ? null : key)),
      highlight,
      moving: await read($, movingAtom),
      onStart: key => void startMove($, key),
      onMove: (key, transitionId) => void move($, key, transitionId),
      onCancel: () => void update($, movingAtom, () => null),
    }
    const prActions = {
      isTerminal,
      isCurrent: (pr: PullRequest) =>
        (links.branch !== '' && pr.branch === links.branch) ||
        pins.prs.includes(pr.url) ||
        pr.ticketKeys.some(key => links.mine.includes(key)),
      isPinned: (pr: PullRequest) => pins.prs.includes(pr.url),
      onPin: (url: string) => void togglePin($, 'prs', url),
      highlight,
      sessionsOf: (pr: PullRequest) => {
        const refs = [...(links.byBranch[pr.branch] ?? []), ...(links.byPr[pr.url] ?? [])]

        return refs.filter((ref, i) => refs.findIndex(one => one.id === ref.id) === i).sort((a, b) => b.seenAt - a.seenAt)
      },
      currentSessionId: links.sessionId,
      openSessions: moveActions.openSessions,
      onToggleSessions: moveActions.onToggleSessions,
      onCopy: moveActions.onCopy,
      onHide: (url: string) => void setHidden($, urls => [...urls, url]),
    }

    if (e.props.placement === 'widget') return <Glance ui={ui} snapshot={snapshot} />

    const group = (id: string) => ({
      isOpen: !collapsed.includes(id),
      onToggle: () => void toggleGroup($, id),
    })

    return (
      <ui.Box flexDirection="column" gap={1}>
        <Header ui={ui} snapshot={snapshot} isLoading={isLoading} onRefresh={() => refresh($, true)} />
        {snapshot === null ? (
          <ui.Text dimColor>{isLoading ? 'Loading…' : 'No data yet.'}</ui.Text>
        ) : (
          <ui.Box flexDirection="column" gap={1}>
            <Card ui={ui} id="card-jira" title="Jira" count={snapshot.jira.items.length} {...group('card-jira')}>
              <JiraGroup ui={ui} section={snapshot.jira} actions={moveActions} {...group('jira')} />
            </Card>
            <Card
              ui={ui}
              id="card-github"
              title="GitHub"
              count={[snapshot.linked, snapshot.mine, snapshot.review].reduce((sum, one) => sum + visible(one).items.length, 0)}
              {...group('card-github')}
            >
              <PrGroup
                ui={ui}
                {...prActions}
                id="linked"
                title="PRs on my tickets"
                section={visible(snapshot.linked)}
                showAuthor
                showTickets
                {...group('linked')}
              />
              <PrGroup ui={ui} {...prActions} id="mine" title="My PRs" section={visible(snapshot.mine)} {...group('mine')} />
              <PrGroup ui={ui} {...prActions} id="review" title="Review requested" section={visible(snapshot.review)} showAuthor {...group('review')} />
              {hidden.length > 0 && (
                <ui.Button key="show-hidden" plain label={`Show ${hidden.length} hidden`} onPress={() => void setHidden($, () => [])}>
                  <ui.Text dimColor size="caption">{`Show ${hidden.length} hidden PR${hidden.length > 1 ? 's' : ''}`}</ui.Text>
                </ui.Button>
              )}
            </Card>
          </ui.Box>
        )}
      </ui.Box>
    )
  })
}

type Ui = ElementTable


const CI_LOOK: Record<CiState, { icon: string; color: ThemeKey; label: string }> = {
  success: { icon: '✓', color: 'success', label: '✓ CI passed' },
  failure: { icon: '✗', color: 'error', label: '✗ CI failed' },
  pending: { icon: '●', color: 'warning', label: '● CI running' },
  none: { icon: '○', color: 'subtle', label: 'No CI' },
}

const REVIEW_LOOK: Record<ReviewState, { label: string; color: ThemeKey }> = {
  approved: { label: '✓ Approved', color: 'success' },
  changes_requested: { label: '✗ Changes requested', color: 'error' },
  review_required: { label: '… Review pending', color: 'warning' },
  none: { label: 'No review needed', color: 'subtle' },
}

const MERGE_LOOK: Record<MergeState, { label: string; color: ThemeKey }> = {
  clean: { label: 'No conflicts', color: 'success' },
  conflicts: { label: '⚠ Conflicts', color: 'error' },
  unknown: { label: 'Merge: checking', color: 'subtle' },
}

const REVIEWER_MARK: Record<Reviewer['state'], string> = {
  approved: '✓',
  changes_requested: '✗',
  commented: '💬',
  pending: '…',
}

const JIRA_STATUS_COLOR: Record<string, ThemeKey> = {
  new: 'subtle',
  indeterminate: 'suggestion',
}

const clockTime = (ms: number) =>
  new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

function Header(props: { ui: Ui; snapshot: Snapshot | null; isLoading: boolean; onRefresh: () => void }) {
  const { Box, Text, Button } = props.ui
  const status = props.isLoading
    ? 'Refreshing…'
    : props.snapshot
      ? `Updated ${clockTime(props.snapshot.fetchedAt)}`
      : ''

  return (
    <Box flexDirection="row" justifyContent="space-between" alignItems="center">
      <Text dimColor size="caption">{status}</Text>
      <Button key="refresh" label="Refresh" onPress={props.onRefresh}>↻ Refresh</Button>
    </Box>
  )
}

function Card(props: {
  ui: Ui
  id: string
  title: string
  count: number
  isOpen: boolean
  onToggle: () => void
  children?: RenderChildren
}) {
  const { Box, Text, Button } = props.ui
  const label = `${props.isOpen ? '▾' : '▸'} ${props.title} (${props.count})`

  return (
    <Box
      flexDirection="column"
      gap={1}
      borderStyle="round"
      borderColor="promptBorder"
      paddingX={1.5}
      paddingY={1}
    >
      <Button key={`toggle-${props.id}`} plain label={label} onPress={props.onToggle}>
        <Text bold size="heading">{label}</Text>
      </Button>
      {props.isOpen && props.children}
    </Box>
  )
}

type GroupProps = {
  ui: Ui
  id: string
  title: string
  count: number
  error?: string
  isOpen: boolean
  onToggle: () => void
  children?: RenderChildren
}

function Group(props: GroupProps) {
  const { Box, Text, Button } = props.ui
  const label = `${props.isOpen ? '▾' : '▸'} ${props.title} (${props.count})`

  return (
    <Box flexDirection="column" gap={0.75}>
      <Button key={`toggle-${props.id}`} plain label={label} onPress={props.onToggle}>
        <Text weight="semibold">{label}</Text>
      </Button>
      {props.error && <Text color="error" size="caption">{`⚠ ${props.error}`}</Text>}
      {props.isOpen && props.children}
    </Box>
  )
}

const CATEGORY_ORDER = ['new', 'indeterminate']
const COLUMN_WIDTH = 28

const PRIORITY_LOOK: Record<string, { icon: string; color: ThemeKey }> = {
  Highest: { icon: '⏫', color: 'error' },
  High: { icon: '▲', color: 'error' },
  Medium: { icon: '●', color: 'warning' },
  Low: { icon: '▼', color: 'suggestion' },
  Lowest: { icon: '⏬', color: 'subtle' },
}

type BoardColumn = { status: string; category: string; issues: JiraIssue[] }

function toColumns(issues: readonly JiraIssue[]): BoardColumn[] {
  const columns = new Map<string, BoardColumn>()
  for (const issue of issues) {
    const column = columns.get(issue.status) ?? { status: issue.status, category: issue.statusCategory, issues: [] }
    column.issues.push(issue)
    columns.set(issue.status, column)
  }
  const rank = (category: string) => {
    const index = CATEGORY_ORDER.indexOf(category)

    return index === -1 ? CATEGORY_ORDER.length : index
  }

  return [...columns.values()].sort((a, b) => rank(a.category) - rank(b.category))
}

function JiraGroup(props: {
  ui: Ui
  section: Section<JiraIssue>
  actions: MoveActions
  isOpen: boolean
  onToggle: () => void
}) {
  const { Box, Text } = props.ui
  const { section } = props

  return (
    <Group ui={props.ui} id="jira" title="Board" count={section.items.length} error={section.error} isOpen={props.isOpen} onToggle={props.onToggle}>
      {section.items.length === 0 && !section.error && <Text dimColor>Nothing in progress.</Text>}
      {section.items.length > 0 && (
        <Box key="board" flexDirection="row" flexWrap="nowrap" overflowX="scroll" gap={1}>
          {toColumns(section.items).map(column => (
            <BoardColumnView ui={props.ui} column={column} actions={props.actions} />
          ))}
        </Box>
      )}
    </Group>
  )
}

function BoardColumnView(props: { ui: Ui; column: BoardColumn; actions: MoveActions }) {
  const { Box, Text } = props.ui
  const { column } = props
  const color = JIRA_STATUS_COLOR[column.category] ?? 'subtle'

  return (
    <Box
      key={`column-${column.status}`}
      flexDirection="column"
      width={COLUMN_WIDTH}
      flexShrink={0}
      gap={0.75}
      borderStyle="round"
      borderColor={color}
      padding={0.75}
    >
      <Text bold size="caption" color={color}>{`${column.status.toUpperCase()} · ${column.issues.length}`}</Text>
      {column.issues.map(issue => (
        <IssueCard ui={props.ui} issue={issue} actions={props.actions} />
      ))}
    </Box>
  )
}

function IssueCard(props: { ui: Ui; issue: JiraIssue; actions: MoveActions }) {
  const { Box, Text, Link, Button } = props.ui
  const { issue, actions } = props
  const priority = issue.priority ? PRIORITY_LOOK[issue.priority] : undefined
  const moving = actions.moving?.key === issue.key ? actions.moving : undefined
  const isCurrent = actions.links.mine.includes(issue.key)
  const refs = actions.links.byKey[issue.key] ?? []
  const sessions = refs.length
  const isElsewhere = !isCurrent && sessions > 0
  const isListOpen = actions.openSessions === issue.key

  return (
    <Box
      key={issue.key}
      flexDirection="column"
      gap={0.25}
      borderStyle="round"
      borderColor={moving || isCurrent ? 'suggestion' : 'promptBorder'}
      borderDimColor={isElsewhere}
      backgroundColor={isCurrent ? actions.highlight : undefined}
      paddingX={0.75}
      paddingY={0.5}
    >
      {sessions > 0 && (
        <Button
          key={`sessions-${issue.key}`}
          plain
          label={`${sessions} sessions on ${issue.key}`}
          onPress={() => actions.onToggleSessions(issue.key)}
        >
          <Text size="caption" weight="semibold" color={isCurrent ? 'suggestion' : 'subtle'}>
            {`● ${sessions} session${sessions > 1 ? 's' : ''}${isCurrent ? ' · this one' : ''} ${isListOpen ? '▾' : '▸'}`}
          </Text>
        </Button>
      )}
      {isListOpen && <SessionList ui={props.ui} refs={refs} currentId={actions.links.sessionId} onCopy={actions.onCopy} />}
      <Text maxLines={2} dimColor={isElsewhere}>{issue.summary}</Text>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
        <Link href={issue.url} label={issue.key} />
        {issue.priority && (
          <Text size="caption" color={priority?.color ?? 'subtle'}>{`${priority?.icon ?? '•'} ${issue.priority}`}</Text>
        )}
        <PinButton
          ui={props.ui}
          id={`pin-${issue.key}`}
          target={issue.key}
          isPinned={actions.pinnedKeys.includes(issue.key)}
          onPress={() => actions.onPin(issue.key)}
        />
        {moving ? (
          <Button key="cancel-move" plain label="Cancel" onPress={actions.onCancel}>
            <Text size="caption" dimColor>Cancel</Text>
          </Button>
        ) : (
          <Button key={`move-${issue.key}`} plain label={`Move ${issue.key}`} onPress={() => actions.onStart(issue.key)}>
            <Text size="caption" color="suggestion">Move ▸</Text>
          </Button>
        )}
      </Box>
      {moving && <MovePicker ui={props.ui} issue={issue} moving={moving} actions={actions} />}
    </Box>
  )
}

function PinButton(props: { ui: Ui; id: string; target: string; isPinned: boolean; onPress: () => void }) {
  const { Button, Text } = props.ui
  const label = props.isPinned ? `Unpin this session from ${props.target}` : `Pin this session to ${props.target}`

  return (
    <Button key={props.id} plain label={label} onPress={props.onPress}>
      {props.isPinned ? (
        <Text size="caption" weight="semibold" color="suggestion">📌 Pinned</Text>
      ) : (
        <Text size="caption" dimColor>📌</Text>
      )}
    </Button>
  )
}

const ago = (ms: number) => {
  const minutes = Math.round((Date.now() - ms) / 60_000)
  if (minutes < 2) return 'now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`

  return `${Math.round(minutes / 1440)} d ago`
}

const resumeCommand = (ref: SessionRef) =>
  `cd '${(ref.cwd ?? '').replace(/'/g, `'\\''`)}' && claude --resume ${ref.id}`

function SessionList(props: {
  ui: Ui
  refs: SessionRef[]
  currentId: string
  onCopy: (text: string, surface: string) => void
}) {
  const { Box, Text, Button } = props.ui

  return (
    <Box flexDirection="column" gap={0.25} paddingLeft={0.75}>
      {props.refs.map(ref => (
        <Box key={`session-${ref.id}`} flexDirection="column">
          <Text size="caption" weight={ref.id === props.currentId ? 'semibold' : 'regular'}>
            {`${ref.folder} · ${ref.branch}${ref.id === props.currentId ? ' (this one)' : ''}`}
          </Text>
          <Text size="caption" dimColor>{`${ref.id} · seen ${ago(ref.seenAt)}`}</Text>
          {ref.id !== props.currentId && ref.cwd && (
            <Button
              key={`resume-${ref.id}`}
              plain
              label="Copy the command that resumes this session"
              onPress={press => props.onCopy(resumeCommand(ref), press.surface)}
            >
              <Text size="caption" color="suggestion">⧉ Copy resume command</Text>
            </Button>
          )}
        </Box>
      ))}
    </Box>
  )
}

function MovePicker(props: { ui: Ui; issue: JiraIssue; moving: MoveState; actions: MoveActions }) {
  const { Box, Text, Button } = props.ui
  const { issue, moving, actions } = props
  const targets = moving.transitions.filter(one => one.toStatus !== issue.status)

  return (
    <Box flexDirection="column" gap={0.25}>
      {moving.isBusy && <Text size="caption" dimColor>…</Text>}
      {moving.error && <Text size="caption" color="error">{`⚠ ${moving.error}`}</Text>}
      {!moving.isBusy && targets.length === 0 && !moving.error && (
        <Text size="caption" dimColor>No transition available.</Text>
      )}
      {!moving.isBusy &&
        targets.map(transition => (
          <Button
            key={`to-${issue.key}-${transition.id}`}
            plain
            label={`Move ${issue.key} to ${transition.toStatus}`}
            onPress={() => actions.onMove(issue.key, transition.id)}
          >
            <Text size="caption" color="suggestion">{`→ ${transition.toStatus}`}</Text>
          </Button>
        ))}
    </Box>
  )
}

function PrGroup(props: {
  ui: Ui
  id: string
  title: string
  section: Section<PullRequest>
  showAuthor?: boolean
  showTickets?: boolean
  isTerminal: boolean
  isCurrent: (pr: PullRequest) => boolean
  highlight: string
  sessionsOf: (pr: PullRequest) => SessionRef[]
  isPinned: (pr: PullRequest) => boolean
  onPin: (url: string) => void
  currentSessionId: string
  openSessions: string | null
  onToggleSessions: (id: string) => void
  onCopy: (text: string, surface: string) => void
  onHide: (url: string) => void
  isOpen: boolean
  onToggle: () => void
}) {
  const { Box, Text } = props.ui
  const { section } = props

  return (
    <Group ui={props.ui} id={props.id} title={props.title} count={section.items.length} error={section.error} isOpen={props.isOpen} onToggle={props.onToggle}>
      {section.items.length === 0 && !section.error && <Text dimColor>None.</Text>}
      {byRepo(section.items).map(([repo, prs], index) => (
        <Box key={`${props.id}-${repo}`} flexDirection="column" gap={0.75}>
          {index > 0 && <Separator ui={props.ui} isTerminal={props.isTerminal} />}
          <Text size="caption" weight="semibold" color="subtle">{repo.replace(/^[^/]+\//, '')}</Text>
          {prs.map(pr => (
            <PrRow
              ui={props.ui}
              pr={pr}
              showAuthor={props.showAuthor}
              showTickets={props.showTickets}
              isTerminal={props.isTerminal}
              isCurrent={props.isCurrent(pr)}
              highlight={props.highlight}
              sessions={props.sessionsOf(pr)}
              isPinned={props.isPinned(pr)}
              onPin={() => props.onPin(pr.url)}
              currentSessionId={props.currentSessionId}
              isSessionListOpen={props.openSessions === `pr:${pr.url}`}
              onToggleSessions={() => props.onToggleSessions(`pr:${pr.url}`)}
              onCopy={props.onCopy}
              onHide={() => props.onHide(pr.url)}
            />
          ))}
        </Box>
      ))}
    </Group>
  )
}

function byRepo(prs: readonly PullRequest[]): [string, PullRequest[]][] {
  const groups = new Map<string, PullRequest[]>()
  for (const pr of prs) groups.set(pr.repo, [...(groups.get(pr.repo) ?? []), pr])

  return [...groups.entries()]
}

function Separator(props: { ui: Ui; isTerminal: boolean }) {
  const { Box, Text } = props.ui

  return props.isTerminal
    ? <Text dimColor wrap="clip">{'─'.repeat(200)}</Text>
    : <Box height={0.1} backgroundColor="promptBorder" />
}

function Badge(props: { ui: Ui; label: string; color: ThemeKey; isTerminal: boolean }) {
  const { Box, Text } = props.ui
  const text = <Text size="caption" weight="semibold" bold color={props.color}>{props.label}</Text>
  // A terminal border costs two extra rows: the colored text stands alone there.
  if (props.isTerminal) return text

  return (
    <Box borderStyle="round" borderColor={props.color} paddingX={0.5} paddingY={0} alignItems="center">
      {text}
    </Box>
  )
}

function PrRow(props: {
  ui: Ui
  pr: PullRequest
  showAuthor?: boolean
  showTickets?: boolean
  isTerminal: boolean
  isCurrent: boolean
  highlight: string
  sessions: SessionRef[]
  isPinned: boolean
  onPin: () => void
  currentSessionId: string
  isSessionListOpen: boolean
  onToggleSessions: () => void
  onCopy: (text: string, surface: string) => void
  onHide: () => void
}) {
  const { Box, Text, Link, Button } = props.ui
  const { pr } = props
  const ci = CI_LOOK[pr.ci]
  const review = REVIEW_LOOK[pr.review]
  const merge = MERGE_LOOK[pr.merge]
  const reviewers = pr.reviewers.map(r => `${r.login} ${REVIEWER_MARK[r.state]}`).join(', ')
  const details = [
    props.showAuthor && `by ${pr.author}`,
    props.showTickets && pr.ticketKeys.length > 0 && pr.ticketKeys.join(', '),
    reviewers && `Reviewers: ${reviewers}`,
  ].filter(Boolean).join(' · ')
  const sessions = props.sessions.length
  const isThisOne = props.sessions.some(ref => ref.id === props.currentSessionId)

  return (
    <Box
      key={pr.url}
      flexDirection="column"
      gap={0.25}
      paddingLeft={1.5}
      paddingY={props.isCurrent ? 0.5 : 0}
      backgroundColor={props.isCurrent ? props.highlight : undefined}
    >
      <Box flexDirection="row" gap={1} justifyContent="space-between">
        <Box flexDirection="row" gap={1} flexShrink={1}>
          <Link href={pr.url} label={`#${pr.number}`} />
          <Text wrap="truncate-end">{pr.title}</Text>
        </Box>
        <Box flexDirection="row" gap={1} flexShrink={0}>
          <PinButton ui={props.ui} id={`pin-${pr.url}`} target={`#${pr.number}`} isPinned={props.isPinned} onPress={props.onPin} />
          <Button key={`hide-${pr.url}`} plain label="Hide this PR" onPress={props.onHide}>
            <Text dimColor>×</Text>
          </Button>
        </Box>
      </Box>
      <Box flexDirection="row" gap={0.75} flexWrap="wrap">
        <Badge ui={props.ui} isTerminal={props.isTerminal} label={ci.label} color={ci.color} />
        <Badge ui={props.ui} isTerminal={props.isTerminal} label={review.label} color={review.color} />
        <Badge ui={props.ui} isTerminal={props.isTerminal} label={merge.label} color={merge.color} />
        {pr.isDraft && <Badge ui={props.ui} isTerminal={props.isTerminal} label="Draft" color="inactive" />}
        {sessions > 0 && (
          <Button
            key={`sessions-${pr.url}`}
            plain
            label={`${sessions} sessions on #${pr.number}`}
            onPress={props.onToggleSessions}
          >
            <Text size="caption" weight="semibold" color={isThisOne ? 'suggestion' : 'subtle'}>
              {`● ${sessions} session${sessions > 1 ? 's' : ''}${isThisOne ? ' · this one' : ''} ${props.isSessionListOpen ? '▾' : '▸'}`}
            </Text>
          </Button>
        )}
      </Box>
      {props.isSessionListOpen && (
        <SessionList ui={props.ui} refs={props.sessions} currentId={props.currentSessionId} onCopy={props.onCopy} />
      )}
      {details && <Text size="caption" dimColor>{details}</Text>}
    </Box>
  )
}

function Glance(props: { ui: Ui; snapshot: Snapshot | null }) {
  const { Text } = props.ui
  const { snapshot } = props
  if (!snapshot) return <Text dimColor>My work…</Text>
  const failing = snapshot.mine.items.filter(pr => pr.ci === 'failure').length

  return (
    <Text size="caption">
      {`Jira ${snapshot.jira.items.length} · PRs ${snapshot.mine.items.length}${failing ? ` (${failing} ✗)` : ''} · Reviews ${snapshot.review.items.length}`}
    </Text>
  )
}
