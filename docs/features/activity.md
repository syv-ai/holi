# Activity

Who changed what lately, everyone included. An icon button beside the sidebar's collapse button, in the window's top band, opens a popover of the vault's newest commits, newest first: the faces of everyone on each commit (its author and every `Co-authored-by` trailer), "ada edited plan.md and 3 more", the lines added and removed, and how long ago. A row opens to its files; a file opens in a tab, and one no longer in the vault reads as deleted.

## How it works

**Read from git, never kept.** Main reads the last 100 commits in one `git log --no-merges -M -z --numstat`, with the author and the co-author trailers in the format (`main/vault/activity-feed.ts`). Merges are left out: their changes are the commits they join. A rename counts under its new path; a binary file counts no lines.

**Autosaves read as one edit.** A run of one person's autosave commits (`Update <path>`), each within 15 minutes of the next, is one row with their files together. The [history](history.md) shows every autosave as it is, because a developer reading a log wants the commits; this popover answers who did what, and twenty rows for one afternoon of typing would hide everyone else.

**Faces come from GitHub, by way of main.** Git knows a name and an email. One page of the repo's commits from the GitHub API (`github/commit-authors.ts`) names the account behind each pushed commit and, through its email, behind that person's unpushed commits and co-author trailers; a GitHub noreply address names its account with no request. Main keeps what it learned in memory per vault, asks at most once a minute while someone is still unknown, and forgets it on sign-out. The feed answers at once with what is known and the git author name for the rest; when GitHub names more, main pushes `vault:authors` and the feed reads again. The renderer never sees the token.

**Live.** The feed is kept in the app shell (`features/activity/use-activity-feed-sync.ts`), not in the popover: it reads again on every commit and merged pull (`vault:committed`) and on `vault:authors`, so it is ready when the popover opens and new rows arrive while it is open. A failed read keeps the last good rows, raises one toast with Retry, and turns the button's icon destructive until a read lands.

## Code

- `apps/desktop/src/main/vault/activity-feed.ts`: the log read, its parse, and the rows (`feedEntries`)
- `apps/desktop/src/main/github/commit-authors.ts`: the accounts behind commit emails; `github/api.ts` `commitAccounts`
- `apps/desktop/src/main/router.ts` (`history.feed`), `main/index.ts` and `preload/index.ts` (`vault:authors`)
- `apps/desktop/src/renderer/src/features/activity/`: the shell-kept feed and the popover; the faces are `composites/person-avatar.tsx` `FaceStack`, which the document header shares
