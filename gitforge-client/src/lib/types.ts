// Shared shapes returned by the GitForge backend and Electron IPC layer.

export interface GitFileEntry {
    path: string;
    status: string;
    rawStatus?: string;
}

export interface RepoStatus {
    /** Branch name as reported by the .NET API. */
    branchName?: string;
    /** Branch name as reported by the Electron IPC layer. */
    head?: string;
    files: GitFileEntry[];
}

export interface BranchInfo {
    name: string;
    isRemote: boolean;
    isCurrentRepositoryHead: boolean;
    /** Tip SHA as reported by the .NET API. */
    tipSha?: string;
    /** Tip SHA as reported by the Electron IPC layer. */
    commitId?: string;
}

export interface CommitInfo {
    id: string;
    author: string;
    message: string;
    timestamp?: string;
    parents?: string[];
    signature?: string;
    date?: string;
}

export interface StashInfo {
    index: number;
    message: string;
    timestamp: string;
}

export interface BlameEntry {
    sha?: string;
    originalLine?: string;
    finalLine?: string;
    author?: string;
    time?: number;
    summary?: string;
    content?: string;
}

export interface Workspace {
    id: string;
    name: string;
    repos: string[];
}

export interface DiffData {
    isImage?: boolean;
    originalUrl?: string;
    modifiedUrl?: string;
    patch?: string;
    isStaged?: boolean;
    originalContent?: string;
    modifiedContent?: string;
}
