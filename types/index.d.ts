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
  /** Ticket keys this session works on: from its git branch, that branch's PR, and its pins. */
  mine: string[]
  /** PR URLs this session is pinned to. */
  prs: string[]
  /** Branch of this session's folder, '' when none. */
  branch: string
  /** Sessions per ticket key, this one included, most recently seen first. */
  byKey: Record<string, SessionRef[]>
  /** Sessions per git branch (trunk branches left out), most recently seen first. */
  byBranch: Record<string, SessionRef[]>
  /** Sessions pinned to each PR URL, most recently seen first. */
  byPr: Record<string, SessionRef[]>
}

/** What this session was pinned to by hand; kept with the conversation. */
export type Pins = { keys: string[]; prs: string[] }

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
      pins: Pins
    }
  }
}
