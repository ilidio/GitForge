namespace GitForge.Server.Models;

public record GitCommit(string Id, string Author, string Message, DateTimeOffset Timestamp, List<string> Parents);

public record GitFileStatus(string Path, string Status);

public record GitRepoStatus(string BranchName, List<GitFileStatus> Files);

public record GitFileDiff(string Path, string OriginalContent, string ModifiedContent);

public record CommitRequest(string RepoPath, string Message, string AuthorName, string AuthorEmail, bool Amend = false);

public record GitStashItem(int Index, string Message, DateTimeOffset Timestamp);

// --- Purpose-built request DTOs (replacing overloaded CommitRequest usages) ---

public record MergeRequest(string RepoPath, string Target, string AuthorName, string AuthorEmail);

public record CherryPickRequest(string RepoPath, string CommitSha, string AuthorName, string AuthorEmail);

public record StashRequest(string RepoPath, string? Message);

// --- Interactive rebase ---

/// <summary>Action is one of: pick, reword, edit (treated as pick), squash, fixup, drop.</summary>
public record RebaseInstruction(string Action, string Sha, string? Message);

/// <summary>Instructions are expected in display order (newest first); the server applies them oldest-first.</summary>
public record RebaseContinueRequest(string RepoPath, string Base, List<RebaseInstruction> Instructions, string? AuthorName, string? AuthorEmail);

public record RebaseCommitInfo(string Id, string Message);

public record RebaseStartResponse(string BaseSha, List<RebaseCommitInfo> Commits);

public record RebaseStatusResponse(bool InProgress, string HeadBranch);

// --- Network operations (optional credentials for HTTPS remotes) ---

public record FetchRequest(string RepoPath, string? Username, string? Token);

public record PullRequest(string RepoPath, string AuthorName, string AuthorEmail, string? Strategy, string? Username, string? Token);

public record PushRequest(string RepoPath, bool ForceWithLease, bool PushTags, bool SetUpstream, string? Username, string? Token);

// --- Hunk-level diffs & staging ---

public record GitDiffLine(string Origin, string Content, int? OldLineNumber, int? NewLineNumber);

public record GitDiffHunk(int Index, string Header, List<GitDiffLine> Lines);

public record GitFileHunks(string Path, bool IsBinary, List<GitDiffHunk> Hunks);

public record HunkActionRequest(string RepoPath, string FilePath, int HunkIndex);
