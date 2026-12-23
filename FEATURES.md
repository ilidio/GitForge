# GitForge — Feature Summary

GitForge is a modern, AI-powered desktop Git client. It pairs an Electron + Next.js frontend with a self-contained .NET sidecar that drives Git via LibGit2Sharp (falling back to the system `git` CLI). The list below catalogs the features currently implemented across the .NET API (`/api/repository`), the Electron main-process IPC handlers (`main.js`), and the React UI components.

## Repository management

- Open a local repository via a folder browser dialog
- Clone a remote repository (`CloneDialog`)
- Initialize a new repository (`git init`)
- Recent repositories list for quick re-opening
- Workspaces: group multiple repositories together and switch between them (`WorkspaceDialog`)
- Repository garbage collection (`git gc`)
- Archive/export a ref to a file (`git archive`)

## Status, staging & committing

- Working-tree status with staged / unstaged / untracked grouping
- Stage and unstage individual files
- **Hunk-level staging**: stage, unstage or discard individual hunks (`HunkView`, `GET diff/hunks`, `POST hunk/stage|unstage|discard`)
- Discard changes (unstaged path, full path) and restore-all
- Commit changes with custom author name/email
- Amend the last commit
- Undo the last commit
- Remove (`git rm`) and move/rename (`git mv`) tracked files

## Branches

- List local and remote branches
- Create and delete branches
- Checkout branches or arbitrary commits
- Git Flow workflow helper (feature/release/hotfix branch conventions) (`GitFlowDialog`)

## Remotes & syncing

- Fetch, pull, and push (with optional PAT authentication for HTTPS remotes, configured in Settings → Identity)
- Pull strategies: merge, rebase, or fast-forward-only
- Push options: force-with-lease (emulated safely via remote-ref lease check), push tags, set upstream
- Manage remotes: list, add, remove
- GitHub commit-status (CI) indicators shown inline in the log (✅ / ❌ / ⏳)

## History & inspection

- Commit log with configurable count
- Visual branch graph (`@gitgraph/react`) plus a text/custom graph view
- Per-commit changed-files list and per-file commit diffs
- File history (log for a single file) (`FileHistoryDialog`)
- Blame view (standard and porcelain) for line-by-line authorship
- Reflog viewer (`ReflogDialog`)
- Undo last commit (soft reset keeping changes staged, `POST commit/undo`)
- Interactive rebase: reorder, pick, reword, squash, fixup, drop (`RebaseDialog`, `POST rebase/start|continue|abort`)
- Reset (soft / mixed / hard)
- Revert a commit
- Repository insights / statistics dashboard (`RepoInsightsDialog`)

## Diffing & comparison

- Side-by-side and internal diff views (`DiffView`, `InternalDiffView`)
- Image diffs (`ImageDiffView`) and binary file handling
- Patch view with apply/reverse, cached or working-tree (`PatchView`)
- Compare any two files across refs (`CompareFilesDialog`)
- External difftool integration (`git difftool`)
- Merge-conflict resolution view (`MergeConflictView`)

## Merging, rebasing & advanced operations

- Merge a target branch
- Cherry-pick commits
- Interactive rebase (start / continue / abort) with editable instructions (`RebaseDialog`)
- Bisect controls (start / good / bad / reset) for regression hunting (`BisectControls`)
- Worktrees: list, add, remove (`WorktreeDialog`)
- Submodules: list and update (`SubmoduleSection`)

## Stashing

- Create stashes (optionally scoped to specific files)
- List, pop, and drop stashes (`StashDialog`)

## Tags

- List, create (annotated, optionally at a specific SHA), and delete tags

## Search

- In-repo file search (`FileSearchDialog`)
- Grep across repository contents (`GrepSearchDialog`)
- Search across commit history (grep history)
- Global grep across all repositories in a workspace (`GlobalGrepDialog`)
- Saved query library for reusable searches (`QueryLibrary`)

## AI-powered features

(Configurable API key, endpoint, and model in Settings — supports custom/OpenAI-compatible endpoints.)

- AI-generated commit messages from the staged diff
- AI code review of changes (`ReviewDialog`)
- AI "Daily Brief" summarizing a day's commits, with selectable output language (`DailyBriefDialog`)

## GitHub integration

- Pull requests sidebar section (`SidebarPRSection`) with checkout of PR branches
- Issues sidebar section (`SidebarIssuesSection`)
- Commit CI status fetched via GitHub token

## Editor, terminal & productivity

- Monaco-based file editing/viewing
- Integrated terminal panel (xterm + node-pty) scoped to the repo (`TerminalPanel`)
- Command palette for quick actions (`CommandPalette`)
- File tree navigation (`FileTree`)
- Commit-message / file templates (`TemplateSelector`)
- Settings dialog: GitHub token, AI configuration, external tools, global preferences (`SettingsDialog`)
- Help and About dialogs
- Light / dark theme support

## Architecture & platform

- Decoupled frontend ↔ backend: all server access routed through `src/lib/api.ts`; Git operations also exposed via Electron IPC (`src/lib/electron.ts` → `main.js`)
- .NET 10 Web API sidecar on `localhost:5030`, LibGit2Sharp with system-`git` fallback
- Cross-platform packaging (Windows / macOS / Linux) via CI (`build.yml`); installers attached to releases
- Test coverage: Vitest + Testing Library (client), xUnit (server)

## History, signing and large files
*   **Paged history:** "Load 50 More" fetches the next page of all branches.
*   **Commit signing:** a "Sign" checkbox next to Amend and Push (GPG or SSH, following your git configuration), with a signature badge on commits.
*   **Line staging:** in the hunk view, click changed lines to stage, unstage or discard only those.
*   **Git Flow finish:** finish features, releases and hotfixes, with tags; resolve conflicts and run finish again.
*   **Git LFS:** status, track patterns and pull files (Settings, LFS tab; needs `git-lfs`).

## Access
*   **SSH keys:** list public keys, copy them and generate ed25519 keys (Settings, Access tab).
*   **GitHub sign-in:** OAuth device flow with your own OAuth app client ID; the token is kept by the git credential helper.
*   **Token host:** `github.tokenhost` lets the access token be used with a host other than github.com.
