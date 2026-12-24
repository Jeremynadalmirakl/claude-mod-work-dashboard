import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'work-dashboard',
  component: 'Pane',
  requestId: 'work-dashboard',
  props: {
    title: 'My work',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const JIRA_BODY = {
  issues: [
    {
      key: 'DATA-7',
      fields: {
        summary: 'Plan the backfill',
        status: { name: 'To Do', statusCategory: { key: 'new' } },
        priority: { name: 'Low' },
      },
    },
    {
      key: 'DATA-42',
      fields: {
        summary: 'Ingest orders table',
        status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        priority: { name: 'High' },
      },
    },
  ],
}

const pr = (overrides: Record<string, unknown>) => ({
  number: 1,
  title: 'A PR',
  url: 'https://github.com/mirakl/repo/pull/1',
  isDraft: false,
  mergeable: 'MERGEABLE',
  reviewDecision: 'REVIEW_REQUIRED',
  author: { login: 'me' },
  repository: { nameWithOwner: 'mirakl/repo' },
  reviewRequests: { nodes: [{ requestedReviewer: { login: 'alice' } }] },
  latestReviews: { nodes: [{ author: { login: 'bob' }, state: 'APPROVED' }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
  ...overrides,
})

const GITHUB_BODY = {
  data: {
    mine: {
      nodes: [
        pr({ isDraft: true, mergeable: 'CONFLICTING' }),
        pr({ number: 3, url: 'https://github.com/mirakl/other-repo/pull/3', repository: { nameWithOwner: 'mirakl/other-repo' } }),
        pr({ number: 2, url: 'https://github.com/mirakl/repo/pull/2', title: 'Second in repo' }),
        pr({ number: 4, url: 'https://github.com/mirakl/repo/pull/4', title: 'feat(DATA-7): backfill' }),
      ],
    },
    review: { nodes: [] },
    t1: {
      nodes: [
        pr({
          number: 7,
          url: 'https://github.com/mirakl/repo/pull/7',
          title: 'chore: DATA-42 bump schema',
          headRefName: 'bump-schema',
          author: { login: 'ingest-bot' },
          commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
        }),
        pr({ number: 8, url: 'https://github.com/mirakl/repo/pull/8', title: 'DATA-420 other' }),
      ],
    },
  },
}

function engine(on: On, env: Record<string, string>, world: { branch?: string; store?: Record<string, unknown> } = {}) {
  const calls = { http: 0, gh: 0, moves: [] as string[] }
  mock.store(on, world.store)
  on('session.id', () => ({ value: 'session-1' }))
  mock.env(on, env)
  const clock = mock.clock(on, { now: 1_000_000 })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('http.fetch', (_, e) => {
    calls.http++
    if (e.url.endsWith('/issue/DATA-7/transitions')) {
      if (e.init?.method === 'POST') {
        calls.moves.push(String(e.init.body))

        return { value: { status: 204, ok: true, headers: {}, text: '' } }
      }
      const transitions = [
        { id: '11', name: 'To Do', to: { name: 'To Do' } },
        { id: '21', name: 'Start', to: { name: 'In Progress' } },
        { id: '31', name: 'Review', to: { name: 'Ready for Review' } },
        { id: '41', name: 'QA', to: { name: 'Ready for QA' } },
        { id: '51', name: 'Accept', to: { name: 'Accepted' } },
      ]

      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ transitions }) } }
    }

    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(JIRA_BODY) } }
  })
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git') {
      return { value: { exitCode: 0, stdout: `${world.branch ?? 'main'}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    calls.gh++

    return { value: { exitCode: 0, stdout: JSON.stringify(GITHUB_BODY), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return { calls, clock }
}

const ENV = { JIRA_BASE_URL: 'https://jira.example.test', JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: 'test-token' }

test('the pane shows tickets, my PRs and PRs on my tickets', async ($, on) => {
  const { clock } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /Ingest orders table/ }))?.text).toBe('Ingest orders table')
    expect(await ui.find({ type: 'Text', text: /⚠ Conflicts/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Draft/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /alice …/ })).toBeDefined()
    expect((await ui.find({ type: 'Text', text: /PRs on my tickets/ }))?.text).toBe('▾ PRs on my tickets (2)')
    expect((await ui.find({ type: 'Text', text: /My PRs/ }))?.text).toBe('▾ My PRs (3)')
    expect(await ui.find({ type: 'Text', text: /by me · DATA-7 · Reviewers/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /by ingest-bot/ })).toBeDefined()
    await ui.unmount()
  }
})

test('missing Jira credentials are reported, GitHub still shows', async ($, on) => {
  const { clock, calls } = engine(on, {})
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN not set/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /My PRs/ }))?.text).toBe('▾ My PRs (4)')
  expect(calls.http).toBe(0)
  await ui.unmount()
})

test('the timer refreshes every minute, and the button forces a refresh', async ($, on) => {
  const { clock, calls } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)
  expect(calls.gh).toBe(1)

  await clock.advance(30_000)
  expect(calls.gh).toBe(1)
  await clock.advance(30_000)
  expect(calls.gh).toBe(2)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect(calls.gh).toBe(3)
  await ui.unmount()
})

test('a group collapses and expands when its title is pressed', async ($, on) => {
  const { clock } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'toggle-mine' })
  expect((await ui.find({ type: 'Text', text: /My PRs/ }))?.text).toBe('▸ My PRs (3)')
  expect(await ui.find({ type: 'Text', text: /⚠ Conflicts/ })).toBeUndefined()
  await ui.press({ key: 'toggle-mine' })
  expect(await ui.find({ type: 'Text', text: /⚠ Conflicts/ })).toBeDefined()
  await ui.unmount()
})

test('Jira issues are laid out in one column per status, To Do first', async ($, on) => {
  const { clock } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const headers = (await ui.findAll({ type: 'Text', text: /· \d+$/ })).map(one => one.text)
    expect(headers).toEqual(['TO DO · 1', 'IN PROGRESS · 1'])
    await ui.unmount()
  }
})

test('PRs are grouped by repo, in order of first appearance', async ($, on) => {
  const { clock } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'toggle-linked' })
  await ui.press({ key: 'toggle-review' })
  const repos = (await ui.findAll({ type: 'Text', text: /^(repo|other-repo)$/ })).map(one => one.text)
  expect(repos).toEqual(['repo', 'other-repo'])
  await ui.unmount()
})

test('the Jira and GitHub cards collapse whole, showing their counts', async ($, on) => {
  const { clock } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'toggle-card-jira' })
  await ui.press({ key: 'toggle-card-github' })
  expect((await ui.find({ type: 'Text', text: /Jira \(/ }))?.text).toBe('▸ Jira (2)')
  expect((await ui.find({ type: 'Text', text: /GitHub \(/ }))?.text).toBe('▸ GitHub (5)')
  expect(await ui.find({ type: 'Text', text: /Ingest orders table/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /My PRs/ })).toBeUndefined()
  await ui.press({ key: 'toggle-card-jira' })
  expect(await ui.find({ type: 'Text', text: /Ingest orders table/ })).toBeDefined()
  await ui.unmount()
})

test('the cross hides a PR across sessions, and hidden PRs can be shown again', async ($, on) => {
  const { clock } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'hide-https://github.com/mirakl/repo/pull/2' })
  expect((await ui.find({ type: 'Text', text: /My PRs/ }))?.text).toBe('▾ My PRs (2)')
  expect(await ui.find({ type: 'Text', text: /Second in repo/ })).toBeUndefined()
  await ui.unmount()

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(60_000)
  const again = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await again.find({ type: 'Text', text: /My PRs/ }))?.text).toBe('▾ My PRs (2)')

  await again.press({ key: 'show-hidden' })
  expect((await again.find({ type: 'Text', text: /My PRs/ }))?.text).toBe('▾ My PRs (3)')
  await again.unmount()
})

test('CI, review and merge states show as badges', async ($, on) => {
  const { clock } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /✗ CI failed/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /✓ CI passed/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /… Review pending/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /No conflicts/ })).toBeDefined()
    await ui.unmount()
  }
})

test('a Jira ticket moves to another status from its card', async ($, on) => {
  const { clock, calls } = engine(on, ENV)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)
  const searchesBefore = calls.http

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'move-DATA-7' })
  expect(await ui.find({ type: 'Text', text: /→ To Do/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /→ In Progress/ })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: /→ (Ready for|Accepted)/i })).toHaveLength(0)

  await ui.press({ key: 'to-DATA-7-21' })
  expect(calls.moves).toEqual([JSON.stringify({ transition: { id: '21' } })])
  expect(calls.http).toBe(searchesBefore + 3)
  expect(await ui.find({ type: 'Text', text: /→ In Progress/ })).toBeUndefined()
  await ui.unmount()
})

test('the ticket of this session is marked, and every session of a ticket is counted, closed ones too', async ($, on) => {
  const store = {
    'sessions-2': {
      other: { keys: ['DATA-42'], seenAt: 1_000_000, branch: 'feat/DATA-42', folder: 'ingest' },
      closedLongAgo: { keys: ['DATA-42'], seenAt: 1, branch: 'fix/DATA-42-retry', folder: 'ingest-old', cwd: "/Users/me/it's/ingest-old" },
    },
  }
  const { clock } = engine(on, ENV, { branch: 'feat/DATA-7-backfill', store })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /● 1 session · this one/ })).toBeDefined()
    const counts = (await ui.findAll({ type: 'Text', text: /^● / })).map(one => one.text)
    expect(counts).toEqual(['● 1 session · this one ▸', '● 2 sessions ▸'])

    await ui.press({ key: 'sessions-DATA-42' })
    const listed = (await ui.findAll({ type: 'Text', text: /^ingest/ })).map(one => one.text)
    expect(listed).toEqual(['ingest · feat/DATA-42', 'ingest-old · fix/DATA-42-retry'])
    await ui.press({ key: 'sessions-DATA-42' })
    expect(await ui.findAll({ type: 'Text', text: /^ingest/ })).toHaveLength(0)
    await ui.unmount()
  }
})

test('a session on a trunk branch is linked to no ticket', async ($, on) => {
  const { clock } = engine(on, ENV, { branch: 'main' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.findAll({ type: 'Text', text: /^● / })).toHaveLength(0)
  await ui.unmount()
})

test('a branch without a key is linked through the ticket in its PR title', async ($, on) => {
  const { clock } = engine(on, ENV, { branch: 'bump-schema' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const counts = (await ui.findAll({ type: 'Text', text: /^● / })).map(one => one.text)
  // The ticket card, then the PR on that branch.
  expect(counts).toEqual(['● 1 session · this one ▸', '● 1 session · this one ▸'])
  await ui.unmount()
})

test('a listed session copies the command that resumes it', async ($, on) => {
  const store = {
    'sessions-2': {
      'abc-123': { keys: ['DATA-42'], seenAt: 1, branch: 'feat/DATA-42', folder: 'ingest', cwd: "/Users/me/it's/ingest" },
    },
  }
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: { isCopied: true } }
  })
  on('ui.toast', () => ({ value: undefined }))
  const { clock } = engine(on, ENV, { store })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'sessions-DATA-42' })
  expect(await ui.find({ type: 'Text', text: /^abc-123 · seen/ })).toBeDefined()
  await ui.press({ key: 'resume-abc-123' })
  expect(copied).toEqual([`cd '/Users/me/it'\\''s/ingest' && claude --resume abc-123`])
  await ui.unmount()
})

test('a PR counts the sessions on its branch, and lists them on press', async ($, on) => {
  const store = {
    'sessions-2': {
      other: { keys: [], seenAt: 1_000_000, branch: 'bump-schema', folder: 'ingest', cwd: '/Users/me/ingest' },
      onMain: { keys: [], seenAt: 1_000_000, branch: 'main', folder: 'repo', cwd: '/Users/me/repo' },
    },
  }
  const { clock } = engine(on, ENV, { branch: 'bump-schema', store })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const pill = await ui.find({ type: 'Text', text: /^● 2 sessions · this one/ })
  expect(pill).toBeDefined()
  await ui.press({ key: 'sessions-https://github.com/mirakl/repo/pull/7' })
  expect(await ui.find({ type: 'Text', text: /^ingest · bump-schema$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^repo · main/ })).toBeUndefined()
  await ui.unmount()
})

test('pinning links this session to a ticket and a PR, and pressing again unpins', async ($, on) => {
  const { clock } = engine(on, ENV, { branch: 'main' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(0)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.findAll({ type: 'Text', text: /^● / })).toHaveLength(0)

  await ui.press({ key: 'pin-DATA-42' })
  await ui.press({ key: 'pin-https://github.com/mirakl/repo/pull/2' })
  const counts = (await ui.findAll({ type: 'Text', text: /^● / })).map(one => one.text)
  // The DATA-42 card, then the pinned #2.
  expect(counts).toEqual(['● 1 session · this one ▸', '● 1 session · this one ▸'])
  expect(await ui.findAll({ type: 'Text', text: /📌 Pinned/ })).toHaveLength(2)

  await ui.press({ key: 'pin-DATA-42' })
  await ui.press({ key: 'pin-https://github.com/mirakl/repo/pull/2' })
  expect(await ui.findAll({ type: 'Text', text: /^● / })).toHaveLength(0)
  await ui.unmount()
})
