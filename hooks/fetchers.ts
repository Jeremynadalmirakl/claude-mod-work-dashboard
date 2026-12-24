import type { EngineInterface } from 'claude-code'

import type {
  CiState,
  JiraIssue,
  JiraTransition,
  MergeState,
  PullRequest,
  Reviewer,
  ReviewState,
  Section,
  Snapshot,
} from '../types'

export const GITHUB_ORG = 'mirakl'
export const JIRA_JQL =
  'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC'
const MAX_LINKED_KEYS = 20
const HIDDEN_TRANSITIONS = ['ready for review', 'ready for qa', 'accepted']
const GH_CANDIDATES = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh']

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

type JiraAccess = { baseUrl: string; headers: Record<string, string> }

async function jiraAccess($: EngineInterface): Promise<JiraAccess | { error: string }> {
  const baseUrl = (await $.env.get('JIRA_BASE_URL'))?.replace(/\/+$/, '')
  const email = await $.env.get('JIRA_EMAIL')
  const token = await $.env.get('JIRA_API_TOKEN')
  const missing = [!baseUrl && 'JIRA_BASE_URL', !email && 'JIRA_EMAIL', !token && 'JIRA_API_TOKEN'].filter(Boolean)
  if (!baseUrl || !email || !token) {
    return { error: `${missing.join(', ')} not set in the Claude process environment` }
  }

  return {
    baseUrl,
    headers: {
      Authorization: `Basic ${btoa(`${email}:${token}`)}`,
      Accept: 'application/json',
    },
  }
}

export async function fetchJira($: EngineInterface): Promise<Section<JiraIssue>> {
  const access = await jiraAccess($)
  if ('error' in access) return { items: [], error: access.error }

  const params = new URLSearchParams({
    jql: JIRA_JQL,
    fields: 'summary,status,priority',
    maxResults: '50',
  })
  try {
    const response = await $.http.fetch(`${access.baseUrl}/rest/api/3/search/jql?${params}`, {
      headers: access.headers,
      timeoutMs: 15_000,
    })
    if (!response.ok) return { items: [], error: `Jira HTTP ${response.status}` }

    return { items: parseJira(JSON.parse(response.text), access.baseUrl) }
  } catch (error) {
    return { items: [], error: `Jira: ${errorText(error)}` }
  }
}

export async function fetchTransitions(
  $: EngineInterface,
  key: string,
): Promise<{ transitions: JiraTransition[] } | { error: string }> {
  const access = await jiraAccess($)
  if ('error' in access) return access
  try {
    const response = await $.http.fetch(
      `${access.baseUrl}/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
      { headers: access.headers, timeoutMs: 15_000 },
    )
    if (!response.ok) return { error: `Jira HTTP ${response.status}` }
    const transitions = (JSON.parse(response.text)?.transitions ?? [])
      .map((one: any) => ({
        id: String(one.id),
        name: one.name ?? '?',
        toStatus: one.to?.name ?? one.name ?? '?',
      }))
      .filter((one: JiraTransition) => !HIDDEN_TRANSITIONS.includes(one.toStatus.toLowerCase()))

    return { transitions }
  } catch (error) {
    return { error: `Jira: ${errorText(error)}` }
  }
}

export async function applyTransition(
  $: EngineInterface,
  key: string,
  transitionId: string,
): Promise<{ error?: string }> {
  const access = await jiraAccess($)
  if ('error' in access) return access
  try {
    const response = await $.http.fetch(
      `${access.baseUrl}/rest/api/3/issue/${encodeURIComponent(key)}/transitions`,
      {
        method: 'POST',
        headers: { ...access.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ transition: { id: transitionId } }),
        timeoutMs: 15_000,
      },
    )

    return response.ok ? {} : { error: `Jira HTTP ${response.status}` }
  } catch (error) {
    return { error: `Jira: ${errorText(error)}` }
  }
}

export function parseJira(body: any, baseUrl: string): JiraIssue[] {
  return (body?.issues ?? []).map((issue: any) => ({
    key: issue.key,
    summary: issue.fields?.summary ?? '',
    status: issue.fields?.status?.name ?? '?',
    statusCategory: issue.fields?.status?.statusCategory?.key ?? 'undefined',
    priority: issue.fields?.priority?.name,
    url: `${baseUrl}/browse/${issue.key}`,
  }))
}

const PR_FRAGMENT = `fragment P on PullRequest {
  number title url isDraft mergeable reviewDecision headRefName
  author { login }
  repository { nameWithOwner }
  reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
  latestReviews(first: 10) { nodes { author { login } state } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`

const search = (alias: string, query: string, first: number) =>
  `${alias}: search(query: ${JSON.stringify(query)}, type: ISSUE, first: ${first}) { nodes { ...P } }`

export function buildGithubQuery(ticketKeys: readonly string[]): string {
  const base = `is:pr is:open org:${GITHUB_ORG} archived:false`
  const fields = [
    search('mine', `${base} author:@me`, 50),
    search('review', `${base} review-requested:@me`, 50),
    ...ticketKeys
      .slice(0, MAX_LINKED_KEYS)
      .map((key, i) => search(`t${i}`, `${base} in:title "${key}"`, 10)),
  ]

  return `${PR_FRAGMENT}\nquery {\n  ${fields.join('\n  ')}\n}`
}

const CI_STATES: Record<string, CiState> = {
  SUCCESS: 'success',
  FAILURE: 'failure',
  ERROR: 'failure',
  PENDING: 'pending',
  EXPECTED: 'pending',
}

const MERGE_STATES: Record<string, MergeState> = {
  MERGEABLE: 'clean',
  CONFLICTING: 'conflicts',
}

const REVIEW_STATES: Record<string, ReviewState> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  REVIEW_REQUIRED: 'review_required',
}

const REVIEWER_STATES: Record<string, Reviewer['state']> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
}

export function parsePullRequest(node: any): PullRequest {
  const reviewed: Reviewer[] = (node.latestReviews?.nodes ?? [])
    .filter((review: any) => review?.author?.login && REVIEWER_STATES[review.state])
    .map((review: any) => ({ login: review.author.login, state: REVIEWER_STATES[review.state] }))
  const requested: Reviewer[] = (node.reviewRequests?.nodes ?? [])
    .map((request: any) => request?.requestedReviewer?.login ?? request?.requestedReviewer?.slug)
    .filter((login: string | undefined) => login && !reviewed.some(r => r.login === login))
    .map((login: string) => ({ login, state: 'pending' as const }))

  return {
    url: node.url,
    repo: node.repository?.nameWithOwner ?? '?',
    branch: node.headRefName ?? '',
    number: node.number,
    title: node.title,
    author: node.author?.login ?? '?',
    isDraft: Boolean(node.isDraft),
    merge: MERGE_STATES[node.mergeable] ?? 'unknown',
    ci: CI_STATES[node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state] ?? 'none',
    review: REVIEW_STATES[node.reviewDecision] ?? 'none',
    reviewers: [...reviewed, ...requested],
    ticketKeys: [],
  }
}

export const titleHasKey = (title: string, key: string) =>
  new RegExp(`(^|[^A-Za-z0-9])${key}(?![0-9])`, 'i').test(title)

export function parseGithub(
  data: any,
  ticketKeys: readonly string[],
): Pick<Snapshot, 'mine' | 'review' | 'linked'> {
  const pullRequests = (alias: string): PullRequest[] =>
    (data?.[alias]?.nodes ?? []).filter((node: any) => node?.url).map(parsePullRequest)
  const keys = ticketKeys.slice(0, MAX_LINKED_KEYS)
  const linked = new Map<string, PullRequest>()
  const link = (pr: PullRequest) => {
    const matched = keys.filter(key => titleHasKey(pr.title, key))
    if (matched.length === 0) return false
    const known = linked.get(pr.url) ?? pr
    linked.set(pr.url, { ...known, ticketKeys: [...new Set([...known.ticketKeys, ...matched])] })

    return true
  }
  const mine = pullRequests('mine').filter(pr => !link(pr))
  keys.forEach((_, i) => pullRequests(`t${i}`).forEach(link))

  return {
    mine: { items: mine },
    review: { items: pullRequests('review') },
    linked: { items: [...linked.values()] },
  }
}

let ghPath: string | undefined

async function runGh($: EngineInterface, args: string[]) {
  const candidates = ghPath ? [ghPath] : GH_CANDIDATES
  let lastError: unknown
  for (const candidate of candidates) {
    try {
      const result = await $.process.run([candidate, ...args], { timeoutMs: 30_000 })
      ghPath = candidate

      return result
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`gh not found (${errorText(lastError)})`)
}

export async function fetchGithub(
  $: EngineInterface,
  ticketKeys: readonly string[],
): Promise<Pick<Snapshot, 'mine' | 'review' | 'linked'>> {
  const failed = (error: string) => ({
    mine: { items: [], error },
    review: { items: [], error },
    linked: { items: [], error },
  })
  try {
    const { exitCode, stdout, stderr } = await runGh($, [
      'api',
      'graphql',
      '-f',
      `query=${buildGithubQuery(ticketKeys)}`,
    ])
    if (exitCode !== 0) return failed(`gh: ${(stderr || stdout).trim().slice(0, 200)}`)
    const body = JSON.parse(stdout)
    if (!body?.data) return failed(`gh: ${body?.errors?.[0]?.message ?? 'no data'}`)

    return parseGithub(body.data, ticketKeys)
  } catch (error) {
    return failed(errorText(error))
  }
}

export async function fetchSnapshot($: EngineInterface): Promise<Snapshot> {
  const jira = await fetchJira($)
  const github = await fetchGithub($, jira.items.map(issue => issue.key))
  const linked = jira.error && !github.linked.error
    ? { ...github.linked, error: 'Needs Jira to know the ticket keys' }
    : github.linked

  return { fetchedAt: await $.clock.now(), jira, ...github, linked }
}
