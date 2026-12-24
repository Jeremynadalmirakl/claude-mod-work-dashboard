export type JiraIssue = {
  key: string
  summary: string
  status: string
  statusCategory: string
  priority?: string
  url: string
}

export type JiraTransition = { id: string; name: string; toStatus: string }

export type MoveState = {
  key: string
  transitions: JiraTransition[]
  isBusy: boolean
  error?: string
}

export type SessionRef = {
  id: string
  branch: string
  /** Last part of the session's folder. */
  folder: string
  /** The session's folder, absolute. */
  cwd: string
  /** Last refresh this session published, ms since the epoch. */
  seenAt: number
}

export type SessionLinks = {
  sessionId: string
  /** Ticket keys this session works on (from its git branch and that branch's PR). */
  mine: string[]
  /** Branch of this session's folder, '' when none. */
  branch: string
  /** Sessions per ticket key, this one included, most recently seen first. */
  byKey: Record<string, SessionRef[]>
}

export type MergeState = 'clean' | 'conflicts' | 'unknown'

export type CiState = 'success' | 'failure' | 'pending' | 'none'

export type ReviewState = 'approved' | 'changes_requested' | 'review_required' | 'none'

export type Reviewer = {
  login: string
  state: 'approved' | 'changes_requested' | 'commented' | 'pending'
}

export type PullRequest = {
  url: string
  repo: string
  branch: string
  number: number
  title: string
  author: string
  isDraft: boolean
  merge: MergeState
  ci: CiState
  review: ReviewState
  reviewers: Reviewer[]
  ticketKeys: string[]
}

export type Section<T> = { items: T[]; error?: string }

export type Snapshot = {
  fetchedAt: number
  jira: Section<JiraIssue>
  mine: Section<PullRequest>
  review: Section<PullRequest>
  linked: Section<PullRequest>
}

declare module 'claude-code' {
  interface PluginState {
    'work-dashboard': {
      snapshot: Shaped<Snapshot | null>
      isLoading: boolean
      collapsed: string[]
      hidden: string[]
      moving: MoveState | null
      openSessions: string | null
      links: Shaped<SessionLinks>
    }
  }
}
