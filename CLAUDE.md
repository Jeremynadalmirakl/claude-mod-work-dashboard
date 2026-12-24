# work-dashboard — Claude Code mod

A Claude Code mod (function-hooks plugin) that opens a pane beside the chat with:

- **My Jira tickets in progress** — key, title, status, priority, link.
  JQL: `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`
- **My open GitHub PRs** in org `mirakl` — repo, title, link, CI status,
  review state, reviewers, draft, merge conflicts.
- **PRs where my review is requested** (org `mirakl`).
- **PRs linked to my tickets** — open PRs in `mirakl` whose title contains one of
  my in-progress Jira keys, whoever the author is (bots open PRs for us).

## Layout

- `.claude-plugin/plugin.json` — manifest (name `work-dashboard`).
- `.claude-plugin/marketplace.json` — makes this folder a local marketplace, so it
  can be installed at user scope and read straight from this folder.
- `hooks/hooks.json` → `hooks/register.tsx` — the hooks module (pane, timer, commands).
- `hooks/fetchers.ts` — Jira (REST) and GitHub (`gh api graphql`) fetching + parsing.
- `hooks/sessions.ts` — which tickets a session works on, and the shared registry of
  live sessions.
- `types/index.d.ts` — `$.state` contract (`PluginState['work-dashboard']`).
- `hooks/*.test.tsx` — tests, run with `claude plugin test .`.

## Decisions

- **No credentials in code or repo.**
  - GitHub: the `gh` CLI (already authenticated). One GraphQL call per refresh with
    aliased `search` fields (mine, review-requested, one per ticket key).
  - Jira: `JIRA_BASE_URL` (no default), `JIRA_EMAIL`, `JIRA_API_TOKEN`, read with
    `$.env.get`; any missing one is reported in the Jira card. The Claude process must inherit them
    (the desktop app does not read `~/.zshrc`: use `launchctl setenv` or the `env`
    block of `~/.claude/settings.json`, never this repo).
- **Refresh**: every 60 s, plus a ↻ button and `/work-refresh`. A snapshot is cached
  in `$.store` (shared across sessions) with `fetchedAt`; a tick skips the network
  when another session refreshed less than ~55 s ago.
- `gh` is looked up as `gh`, then `/opt/homebrew/bin/gh`, `/usr/local/bin/gh`
  (GUI apps may not have Homebrew on `PATH`).
- Ticket-linked PRs are matched on title with an exact `KEY-123` word match, whoever
  the author is. My own PRs that match a key go there and leave "My PRs", which keeps
  only my PRs with no ticket key.

## Layout of the pane

- One rounded card per source (Jira, GitHub). Each card, and each group inside,
  collapses when its title is clicked; the collapsed set is session state (`collapsed`).
- Jira: a Kanban board, one column per status (To Do category first, then In
  Progress), one small card per issue. Columns sit side by side at a fixed width and
  scroll sideways when the pane is narrow.
- "Move ▸" on a card loads that issue's transitions (`GET /rest/api/3/issue/{key}/transitions`)
  and lists their target statuses; picking one POSTs the transition, then forces a
  refresh. Transitions are fetched on demand only, never on the refresh timer.
  Transitions to "Ready for Review", "Ready for QA" and "Accepted" are not offered.

## Sessions ↔ tickets

- A session's tickets come from the git branch of its folder (`git branch
  --show-current`): keys in the branch name, plus keys of open PRs whose head branch
  is that branch. `main`, `master`, `develop` link to nothing. Rechecked each refresh.
- Each session publishes `{ keys, seenAt, branch, folder, cwd }` under its session id in
  `$.store` (`sessions-2`, versioned writes with retry) on every refresh. Entries are
  kept after the session closes (by choice: the mod cannot see an archive or a
  delete); only the oldest past 200 are dropped.
- "● N sessions" is a button: it lists that ticket's sessions (folder, branch, full
  id, last seen). The mod API cannot open a session; "Copy resume command" puts
  `cd '<cwd>' && claude --resume <id>` on the clipboard (`$.ui.copy`).
- The pane highlights (background) this session's ticket cards and their PRs, dims
  tickets only other sessions work on, and shows "● N sessions" on any ticket with a
  session.
- A PR shows the same "● N sessions" button for the sessions whose branch is the
  PR's head branch (trunk branches left out; matched on branch name only, not repo),
  plus the sessions pinned to it.
- 📌 on a ticket card or a PR pins this session to it by hand (press again to unpin).
  Pins are `$.state` `pins` kept with the conversation (`lasts: 'transcript'`), so a
  resumed session keeps them; pinned keys join the session's keys and pinned PR URLs
  go in its registry entry (`prs`).
- GitHub groups, in order: PRs on my tickets, My PRs, Review requested. In each,
  PRs are grouped by repo with a thin separator between repos.
- Each PR shows a line of bold colored labels for CI, review and merge state
  (and Draft), each in a thin rounded border (no border in the terminal, where it
  would cost two rows). A × hides
  a PR; hidden URLs live in `$.store` (`hidden-prs`, across sessions), are pruned
  once the PR is no longer listed, and "Show N hidden PRs" brings them all back.

## Dev workflow

- Source of truth: this folder (git). `claude plugin validate .` also type-checks
  (once the engine has laid `.claude-plugin/types/`); test with `claude plugin test .`.
- While developing in a session, the mod is copied into that session's dev-mods
  folder (rsync, excluding `.git`, `CLAUDE.md`, `marketplace.json`, generated types).
- Installed at user scope from this folder as a local marketplace
  (`claude plugin marketplace add <this folder>` then
  `claude plugin install work-dashboard@work-dashboard-local --scope user`):
  edits here reach sessions after `/reload-plugins`, no reinstall.
- Commits: conventional commits.
