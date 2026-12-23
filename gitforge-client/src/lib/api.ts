import { sidecarFetch } from './sidecar';
import type { CommitInfo } from './types';

const API_BASE_URL = 'http://localhost:5030/api';

export interface GitAuth {
    username?: string;
    token?: string;
    /** Host the credentials may be sent to; the server defaults to github.com. */
    tokenHost?: string;
}

export class ApiError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
}

async function post(path: string, body?: unknown): Promise<Response> {
    const response = await sidecarFetch(`${API_BASE_URL}/repository/${path}`, {
        method: 'POST',
        ...(body !== undefined ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        } : {}),
    });
    if (!response.ok) {
        const text = await response.text();
        throw new ApiError(text || `Request failed: ${path}`, response.status);
    }
    return response;
}

export async function getTextGraph(repoPath: string) {
    const response = await sidecarFetch(`${API_BASE_URL}/repository/text-graph?repoPath=${encodeURIComponent(repoPath)}`);
    if (!response.ok) throw new Error('Failed to fetch text graph');
    return response.json();
}

export async function createBranch(repoPath: string, branchName: string) {
    await post(`branch/create?repoPath=${encodeURIComponent(repoPath)}&branchName=${encodeURIComponent(branchName)}`);
}

export async function deleteBranch(repoPath: string, branchName: string) {
    await post(`branch/delete?repoPath=${encodeURIComponent(repoPath)}&branchName=${encodeURIComponent(branchName)}`);
}

// ------------------------------------------------------------------
// Remotes & syncing (optional credentials for HTTPS remotes)
// ------------------------------------------------------------------

export async function fetchRepo(repoPath: string, auth?: GitAuth) {
    await post('remote/fetch', { repoPath, username: auth?.username, token: auth?.token, tokenHost: auth?.tokenHost });
}

export type PullStrategy = 'merge' | 'rebase' | 'ff-only';

export interface PullOptions {
    strategy?: PullStrategy;
    authorName?: string;
    authorEmail?: string;
    auth?: GitAuth;
}

export async function pullRepo(repoPath: string, options?: PullOptions) {
    await post('remote/pull', {
        repoPath,
        authorName: options?.authorName ?? 'GitForge',
        authorEmail: options?.authorEmail ?? 'git@forge.com',
        strategy: options?.strategy ?? 'merge',
        username: options?.auth?.username,
        token: options?.auth?.token,
        tokenHost: options?.auth?.tokenHost,
    });
}

export interface PushOptions {
    forceWithLease?: boolean;
    pushTags?: boolean;
    setUpstream?: boolean;
    auth?: GitAuth;
}

export async function pushRepo(repoPath: string, options?: PushOptions) {
    await post('remote/push', {
        repoPath,
        forceWithLease: options?.forceWithLease ?? false,
        pushTags: options?.pushTags ?? false,
        setUpstream: options?.setUpstream ?? false,
        username: options?.auth?.username,
        token: options?.auth?.token,
        tokenHost: options?.auth?.tokenHost,
    });
}

// ------------------------------------------------------------------
// Status, log & diffs
// ------------------------------------------------------------------

export async function getBranches(repoPath: string) {
  const response = await sidecarFetch(`${API_BASE_URL}/repository/branches?repoPath=${encodeURIComponent(repoPath)}`);
  if (!response.ok) throw new Error('Failed to fetch branches');
  return response.json();
}

export async function getRepoStatus(repoPath: string) {
  const response = await sidecarFetch(`${API_BASE_URL}/repository/status?repoPath=${encodeURIComponent(repoPath)}`);
  if (!response.ok) throw new Error('Failed to fetch status');
  return response.json();
}

export async function getRepoLog(repoPath: string, count = 50) {
  const response = await sidecarFetch(`${API_BASE_URL}/repository/log?repoPath=${encodeURIComponent(repoPath)}&count=${count}`);
  if (!response.ok) throw new Error('Failed to fetch log');
  return response.json();
}

export async function getFileDiff(repoPath: string, filePath: string) {
  const response = await sidecarFetch(`${API_BASE_URL}/repository/diff?repoPath=${encodeURIComponent(repoPath)}&filePath=${encodeURIComponent(filePath)}`);
  if (!response.ok) throw new Error('Failed to fetch diff');
  return response.json();
}

export async function getCommitChanges(repoPath: string, commitSha: string) {
  const response = await sidecarFetch(`${API_BASE_URL}/repository/commit-changes?repoPath=${encodeURIComponent(repoPath)}&commitSha=${encodeURIComponent(commitSha)}`);
  if (!response.ok) throw new Error('Failed to fetch commit changes');
  return response.json();
}

export async function getCommitFileDiff(repoPath: string, commitSha: string, filePath: string) {
  const response = await sidecarFetch(`${API_BASE_URL}/repository/commit-diff?repoPath=${encodeURIComponent(repoPath)}&commitSha=${encodeURIComponent(commitSha)}&filePath=${encodeURIComponent(filePath)}`);
  if (!response.ok) throw new Error('Failed to fetch commit diff');
  return response.json();
}

// ------------------------------------------------------------------
// Hunk-level staging
// ------------------------------------------------------------------

export interface GitDiffLine {
    origin: string; // ' ', '+', '-', '\'
    content: string;
    oldLineNumber: number | null;
    newLineNumber: number | null;
}

export interface GitDiffHunk {
    index: number;
    /** Identifies the hunk content, so a stale view cannot act on another hunk. */
    id: string;
    header: string;
    lines: GitDiffLine[];
}

export interface GitFileHunks {
    path: string;
    isBinary: boolean;
    hunks: GitDiffHunk[];
}

/** staged=false: working dir vs index; staged=true: index vs HEAD. */
export async function getHunks(repoPath: string, filePath: string, staged = false): Promise<GitFileHunks> {
    const response = await sidecarFetch(`${API_BASE_URL}/repository/diff/hunks?repoPath=${encodeURIComponent(repoPath)}&filePath=${encodeURIComponent(filePath)}&staged=${staged}`);
    if (!response.ok) throw new Error('Failed to fetch hunks');
    return response.json();
}

export async function stageHunk(repoPath: string, filePath: string, hunk: Pick<GitDiffHunk, 'index' | 'id'>) {
    await post('hunk/stage', { repoPath, filePath, hunkIndex: hunk.index, hunkId: hunk.id });
}

export async function unstageHunk(repoPath: string, filePath: string, hunk: Pick<GitDiffHunk, 'index' | 'id'>) {
    await post('hunk/unstage', { repoPath, filePath, hunkIndex: hunk.index, hunkId: hunk.id });
}

export async function discardHunk(repoPath: string, filePath: string, hunk: Pick<GitDiffHunk, 'index' | 'id'>) {
    await post('hunk/discard', { repoPath, filePath, hunkIndex: hunk.index, hunkId: hunk.id });
}

// ------------------------------------------------------------------
// Staging & committing
// ------------------------------------------------------------------

export async function stageFile(repoPath: string, filePath: string) {
  await post(`stage?repoPath=${encodeURIComponent(repoPath)}&filePath=${encodeURIComponent(filePath)}`);
}

export async function unstageFile(repoPath: string, filePath: string) {
  await post(`unstage?repoPath=${encodeURIComponent(repoPath)}&filePath=${encodeURIComponent(filePath)}`);
}

/** Without `sign` the server follows commit.gpgsign. */
export async function commitChanges(repoPath: string, message: string, authorName: string, authorEmail: string, amend = false, sign?: boolean) {
    await post('commit', { repoPath, message, authorName, authorEmail, amend, sign });
}

export async function undoLastCommit(repoPath: string) {
    await post(`commit/undo?repoPath=${encodeURIComponent(repoPath)}`);
}

// ------------------------------------------------------------------
// Branch operations
// ------------------------------------------------------------------

export async function checkout(repoPath: string, branchOrCommit: string) {
    await post(`checkout?repoPath=${encodeURIComponent(repoPath)}&branchOrCommit=${encodeURIComponent(branchOrCommit)}`);
}

export async function merge(repoPath: string, target: string, authorName = 'GitForge', authorEmail = 'git@forge.com') {
    await post('merge', { repoPath, target, authorName, authorEmail });
}

export async function cherryPick(repoPath: string, commitSha: string, authorName = 'GitForge', authorEmail = 'git@forge.com') {
    await post('cherrypick', { repoPath, commitSha, authorName, authorEmail });
}

// ------------------------------------------------------------------
// Stashes
// ------------------------------------------------------------------

export async function getStashes(repoPath: string) {
    const response = await sidecarFetch(`${API_BASE_URL}/repository/stashes?repoPath=${encodeURIComponent(repoPath)}`);
    if (!response.ok) throw new Error('Failed to fetch stashes');
    return response.json();
}

export async function stashChanges(repoPath: string, message?: string) {
    await post('stash/push', { repoPath, message });
}

export async function popStash(repoPath: string, index = 0) {
    await post(`stash/pop?repoPath=${encodeURIComponent(repoPath)}&index=${index}`);
}

export async function dropStash(repoPath: string, index = 0) {
    await post(`stash/drop?repoPath=${encodeURIComponent(repoPath)}&index=${index}`);
}

// ------------------------------------------------------------------
// Interactive rebase
// ------------------------------------------------------------------

export interface RebaseInstruction {
    action: string; // pick | reword | edit | squash | fixup | drop
    sha: string;
    message?: string;
}

export interface RebaseCommitInfo {
    id: string;
    message: string;
}

export interface RebaseStartResponse {
    baseSha: string;
    commits: RebaseCommitInfo[]; // newest first
}

export async function getRebaseStatus(repoPath: string) {
    const response = await sidecarFetch(`${API_BASE_URL}/repository/rebase/status?repoPath=${encodeURIComponent(repoPath)}`);
    if (!response.ok) throw new Error('Failed to get rebase status');
    return response.json();
}

/** Plans a rebase: returns the commits between base and HEAD (newest first). No state is changed. */
export async function startInteractiveRebase(repoPath: string, base: string): Promise<RebaseStartResponse> {
    const response = await post(`rebase/start?repoPath=${encodeURIComponent(repoPath)}&base=${encodeURIComponent(base)}`);
    return response.json();
}

/** Executes the rebase. Instructions must be in display order (newest first). */
export async function continueRebase(repoPath: string, base: string, instructions: RebaseInstruction[], authorName?: string, authorEmail?: string) {
    await post('rebase/continue', { repoPath, base, instructions, authorName, authorEmail });
}

export async function abortRebase(repoPath: string) {
    await post(`rebase/abort?repoPath=${encodeURIComponent(repoPath)}`);
}

// ------------------------------------------------------------------
// Operations in progress (merge, cherry-pick, revert, rebase)
// ------------------------------------------------------------------

export interface OperationStatus {
    state: 'none' | 'merge' | 'cherry-pick' | 'revert' | 'rebase';
    conflicts: string[];
}

export async function getOperation(repoPath: string): Promise<OperationStatus> {
    const response = await sidecarFetch(`${API_BASE_URL}/repository/operation?repoPath=${encodeURIComponent(repoPath)}`);
    if (!response.ok) throw new Error('Failed to get operation status');
    return response.json();
}

export async function abortOperation(repoPath: string) {
    await post(`operation/abort?repoPath=${encodeURIComponent(repoPath)}`);
}

// ------------------------------------------------------------------
// Line-level staging
// ------------------------------------------------------------------

/** `lines` are indexes into hunk.lines. Unstage takes hunks loaded with staged=true. */
export async function applyLines(action: 'stage' | 'unstage' | 'discard', repoPath: string, filePath: string, hunk: GitDiffHunk, lines: number[]) {
    await post(`lines/${action}`, { repoPath, filePath, hunkIndex: hunk.index, hunkId: hunk.id, lines });
}

// ------------------------------------------------------------------
// Paged history
// ------------------------------------------------------------------

export interface LogPage {
    commits: CommitInfo[];
    hasMore: boolean;
}

export const LOG_PAGE_LIMIT = 500;

async function request<T>(path: string, body?: unknown, method: 'GET' | 'POST' = body === undefined ? 'GET' : 'POST'): Promise<T> {
    const response = await sidecarFetch(`${API_BASE_URL}/${path}`, {
        method,
        ...(body !== undefined ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        } : {}),
    });
    const text = await response.text();
    if (!response.ok) throw new ApiError(text || `Request failed: ${path}`, response.status);
    return (text ? JSON.parse(text) : undefined) as T;
}

const repo = (repoPath: string) => `repoPath=${encodeURIComponent(repoPath)}`;

export const getLogPage = (repoPath: string, skip = 0, count = 50) =>
    request<LogPage>(`repository/log/page?${repo(repoPath)}&skip=${skip}&count=${count}`);

/** The newest `limit` commits, however many pages that takes. */
export async function getHistory(repoPath: string, limit: number): Promise<LogPage> {
    const commits: CommitInfo[] = [];
    let hasMore = true;
    while (hasMore && commits.length < limit) {
        const page = await getLogPage(repoPath, commits.length, Math.min(limit - commits.length, LOG_PAGE_LIMIT));
        commits.push(...page.commits);
        hasMore = page.hasMore && page.commits.length > 0;
    }
    return { commits, hasMore };
}

// ------------------------------------------------------------------
// Git Flow
// ------------------------------------------------------------------

export interface GitFlowFinish {
    repoPath: string;
    type: 'feature' | 'release' | 'hotfix';
    name: string;
    tagMessage?: string;
    keepBranch: boolean;
}

export const finishGitFlow = (options: GitFlowFinish) =>
    request<{ status: string; branch: string; tag: string | null }>('gitflow/finish', options);

// ------------------------------------------------------------------
// Git LFS
// ------------------------------------------------------------------

export interface LfsStatus {
    installed: boolean;
    used: boolean;
    patterns: string[];
    files: { path: string; downloaded: boolean }[];
}

export const getLfsStatus = (repoPath: string) => request<LfsStatus>(`lfs/status?${repo(repoPath)}`);
export const trackLfs = (repoPath: string, pattern: string) => request<void>('lfs/track', { repoPath, pattern });
export const pullLfs = (repoPath: string) => request<void>(`lfs/pull?${repo(repoPath)}`, undefined, 'POST');

// ------------------------------------------------------------------
// SSH keys
// ------------------------------------------------------------------

export interface SshKey {
    name: string;
    path: string;
    publicKey: string;
}

export const getSshKeys = () => request<SshKey[]>('ssh/keys');
export const generateSshKey = (name: string, comment?: string, passphrase?: string) =>
    request<SshKey>('ssh/keys', { name, comment, passphrase });

// ------------------------------------------------------------------
// GitHub sign-in (OAuth device flow)
// ------------------------------------------------------------------

export interface GitHubStatus {
    configured: boolean;
    loggedIn: boolean;
    username: string | null;
}

export interface DeviceFlow {
    flowId: string;
    userCode: string;
    verificationUri: string;
    expiresIn: number;
    interval: number;
}

export interface DevicePoll {
    status: 'pending' | 'authorized' | 'denied' | 'expired';
    interval: number;
    username: string | null;
}

export const getGitHubStatus = () => request<GitHubStatus>('auth/github/status');
export const startGitHubLogin = (clientId?: string) => request<DeviceFlow>('auth/github/device/start', { clientId });
export const pollGitHubLogin = (flowId: string) => request<DevicePoll>('auth/github/device/poll', { flowId });
export const logoutGitHub = () => request<void>('auth/github/logout', undefined, 'POST');
