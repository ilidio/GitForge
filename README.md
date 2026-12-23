# GitForge
[![GitHub](https://img.shields.io/badge/GitHub-GitForge-blue?logo=github)](https://github.com/ilidio/GitForge)

A modern, fast, AI-powered desktop Git client.

GitForge pairs an **Electron + Next.js** frontend with a self-contained **.NET sidecar** that drives Git via LibGit2Sharp (falling back to the system `git` CLI). It covers everyday Git workflows plus advanced operations, full-text and history search, GitHub integration, and AI-assisted commits, reviews, and daily briefs.

## Features

A few highlights:

- **Core Git**: status, staging, commits (amend/undo), branches, checkout, fetch/pull/push, remotes, tags, stashes
- **History & inspection**: commit log, visual branch graph, per-commit diffs, file history, blame, reflog, reset, revert, repo insights
- **Diffing**: side-by-side, image and binary diffs, patch apply/reverse, cross-ref file comparison, external difftool, merge-conflict view
- **Advanced**: interactive rebase, cherry-pick, bisect, worktrees, submodules, Git Flow helper
- **Search**: in-repo file search, grep, history grep, global grep across a workspace, saved query library
- **AI** (configurable endpoint/model): commit-message generation, code review, daily commit briefs
- **GitHub**: pull requests and issues sidebars, inline CI commit-status indicators
- **Productivity**: Monaco editor, integrated terminal, command palette, workspaces, templates, light/dark themes

See **[FEATURES.md](FEATURES.md)** for the complete, categorized list.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (v20+)
- [.NET 10 SDK](https://dotnet.microsoft.com/download)
- [Git](https://git-scm.com/)

### Installation

#### Linux / macOS
```bash
./setup.sh
```

#### Windows (PowerShell)
```powershell
.\setup.ps1
```

## Running the Application

### Everything at once (recommended)
Starts Next.js (:3000), Electron, and the .NET sidecar (:5030) together:
```bash
./start-dev.sh
```

Or run the pieces individually:

### Frontend
```bash
cd gitforge-client
npm run dev
```

### Backend only
```bash
cd gitforge-server
dotnet run
```

## Testing

```bash
cd gitforge-client && npm run lint   # client lint
cd gitforge-client && npm run test   # client tests (Vitest)
dotnet test                          # server tests (xUnit)  — or ./test.sh
```

## Packaging

Build platform installers (Windows / macOS / Linux):
```bash
cd gitforge-client && npm run dist
```
CI also packages installers and attaches them to releases — see [CI_CD.md](CI_CD.md).

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for technical details.
