# GitForge — Project Instructions

GitForge is a modern, AI-powered desktop Git client. Decoupled architecture: an Electron + Next.js frontend talks over local HTTP to a self-contained .NET sidecar that drives Git via LibGit2Sharp (falling back to the system `git` CLI).

## Stack

- **Frontend** (`gitforge-client/`): Next.js 16 (React 19), TypeScript, Tailwind v4, shadcn/ui, Electron 41. Tests with Vitest + Testing Library. Monaco for editing, xterm for the terminal panel, @gitgraph/react for the branch graph.
- **Backend** (`gitforge-server/`): .NET 10 Web API, LibGit2Sharp. Runs on `localhost:5030`. Tests in `gitforge-server.Tests/`.
- **IPC**: Electron main (`gitforge-client/main.js`) spawns/kills the .NET sidecar and passes its URL to the renderer.

## Layout

- `gitforge-client/src/app/` — Next.js pages (`page.tsx`, `layout.tsx`).
- `gitforge-client/src/components/` — feature dialogs/views; `components/ui/` is shadcn primitives (don't hand-edit, regenerate via shadcn).
- `gitforge-client/src/lib/` — `api.ts` (server calls), `electron.ts` (IPC), `utils.ts`, `simpleDiff.ts`.
- `gitforge-server/Controllers/RepositoryController.cs` — all Git endpoints under `/api/repository`.
- `gitforge-server/Models/GitModels.cs` — request/response records.

## Commands

Run from repo root unless noted.

- Dev (everything): `./start-dev.sh` — or `cd gitforge-client && npm run dev` (starts Next.js on :3000, Electron, and the sidecar).
- Backend only: `cd gitforge-server && dotnet run`.
- Client tests: `cd gitforge-client && npm run test` (Vitest).
- Client lint: `cd gitforge-client && npm run lint`.
- Server tests: `dotnet test` (or `./test.sh`).
- Package installers: `cd gitforge-client && npm run dist`.

## Conventions

- **Frontend↔backend**: all server access goes through `src/lib/api.ts`; don't scatter `fetch` calls across components. Endpoints take `repoPath` as a query param.
- **Backend**: prefer LibGit2Sharp; only shell out to `git` when LibGit2Sharp can't do it. Wrap repo operations in `using var repo = new Repository(repoPath)` and return proper status codes (`NotFound` for missing repos, `500` with message on failure) — match the existing controller pattern.
- **UI**: use existing shadcn primitives from `components/ui/`; respect light/dark theme (recent commits fixed several dark-theme regressions — verify dialogs/buttons in both).
- **Models**: define DTOs as C# records in `GitModels.cs`; keep frontend types in sync.
- **Tests**: add/keep tests passing — Vitest for components in `__tests__/`, xUnit for controllers in `gitforge-server.Tests/`.

## Before committing

Run `npm run lint`, `npm run test` (client) and `dotnet test` (server). CI (`.github/workflows`) runs lint + tests + build on every push/PR to `main`; keep them green.

## Releases

Bump `version` in `gitforge-client/package.json`, push to `main`, then create a tag/release (e.g. `v0.1.13`). `build.yml` packages Windows/macOS/Linux and attaches installers. See `CI_CD.md`.

## Notes

- Don't commit `bin/`, `obj/`, `.next/`, `out/`, `dist/`, `node_modules/` (already gitignored).
- macOS/Windows builds are currently unsigned.
- Further detail: `ARCHITECTURE.md`, `CI_CD.md`, `USER_STORIES.md`.
