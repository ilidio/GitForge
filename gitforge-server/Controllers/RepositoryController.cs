using Microsoft.AspNetCore.Mvc;
using LibGit2Sharp;
using LibGit2Sharp.Handlers;
using GitForge.Server.Models;
using System.Text.RegularExpressions;

namespace GitForge.Server.Controllers;

[ApiController]
[Route("api/[controller]")]
public class RepositoryController : ControllerBase
{
    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private static CredentialsHandler? MakeCredentialsHandler(string? username, string? token)
    {
        if (string.IsNullOrEmpty(token)) return null;
        return (_, _, _) => new UsernamePasswordCredentials
        {
            // GitHub/GitLab accept any non-empty username when a PAT is used.
            Username = string.IsNullOrEmpty(username) ? "x-access-token" : username,
            Password = token
        };
    }

    private static (int ExitCode, string StdOut, string StdErr) RunGit(string repoPath, params string[] arguments)
    {
        var psi = new System.Diagnostics.ProcessStartInfo
        {
            FileName = "git",
            WorkingDirectory = repoPath,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            StandardOutputEncoding = System.Text.Encoding.UTF8,
            StandardErrorEncoding = System.Text.Encoding.UTF8
        };
        foreach (var arg in arguments) psi.ArgumentList.Add(arg);

        using var process = System.Diagnostics.Process.Start(psi)
            ?? throw new InvalidOperationException("Failed to start git process");
        var stdout = process.StandardOutput.ReadToEnd();
        var stderr = process.StandardError.ReadToEnd();
        process.WaitForExit();
        return (process.ExitCode, stdout, stderr);
    }

    private const string OutsideRepositoryMessage = "Path is outside the repository.";

    /// <summary>
    /// Maps a repository-relative path to disk. Returns null when it is absolute or
    /// ends up outside the working directory, either through ".." or a symlink.
    /// </summary>
    private static string? ResolveInWorkingDirectory(Repository repo, string filePath)
    {
        var workingDirectory = repo.Info.WorkingDirectory;
        if (workingDirectory == null || Path.IsPathRooted(filePath)) return null;

        try
        {
            var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(workingDirectory));
            var fullPath = Path.GetFullPath(Path.Combine(root, filePath));
            var realRoot = ResolveLinks(root);
            var realPath = ResolveLinks(fullPath);
            return realPath.StartsWith(realRoot + Path.DirectorySeparatorChar, StringComparison.Ordinal)
                ? fullPath
                : null;
        }
        catch (IOException)
        {
            return null; // e.g. a symlink loop
        }
    }

    /// <summary>Follows symlinks in every segment of an absolute path.</summary>
    private static string ResolveLinks(string fullPath, int depth = 0)
    {
        if (depth > 40) throw new IOException("Too many levels of symbolic links.");

        var current = Path.GetPathRoot(fullPath)!;
        foreach (var segment in fullPath[current.Length..].Split(Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
        {
            current = Path.Combine(current, segment);
            var target = new FileInfo(current).ResolveLinkTarget(returnFinalTarget: true);
            if (target != null) current = ResolveLinks(Path.GetFullPath(target.FullName), depth + 1);
        }
        return current;
    }

    private static readonly Regex HunkHeaderRegex =
        new(@"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", RegexOptions.Compiled);

    /// <summary>
    /// Splits a unified-diff patch for a single file into its file header block
    /// and its hunks (both as structured DTOs and as raw text for re-application).
    /// </summary>
    private static (string HeaderBlock, List<(GitDiffHunk Dto, string RawText)> Hunks) SplitPatch(string patchText)
    {
        var lines = patchText.Split('\n');
        var headerLines = new List<string>();
        var hunks = new List<(GitDiffHunk, string)>();

        List<GitDiffLine>? currentLines = null;
        List<string>? currentRaw = null;
        string currentHeader = "";
        int hunkIndex = 0, oldLine = 0, newLine = 0;

        void FlushHunk()
        {
            if (currentLines == null || currentRaw == null) return;
            hunks.Add((new GitDiffHunk(hunkIndex++, currentHeader, currentLines), string.Join("\n", currentRaw)));
            currentLines = null;
            currentRaw = null;
        }

        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i];
            // Skip the trailing empty element produced by a final newline.
            if (i == lines.Length - 1 && line.Length == 0) break;

            var match = HunkHeaderRegex.Match(line);
            if (match.Success)
            {
                FlushHunk();
                currentHeader = line;
                currentLines = new List<GitDiffLine>();
                currentRaw = new List<string> { line };
                oldLine = int.Parse(match.Groups[1].Value);
                newLine = int.Parse(match.Groups[3].Value);
                continue;
            }

            if (currentLines == null)
            {
                headerLines.Add(line);
                continue;
            }

            currentRaw!.Add(line);
            var origin = line.Length > 0 ? line[0].ToString() : " ";
            var content = line.Length > 0 ? line[1..] : "";
            switch (origin)
            {
                case "+":
                    currentLines.Add(new GitDiffLine(origin, content, null, newLine++));
                    break;
                case "-":
                    currentLines.Add(new GitDiffLine(origin, content, oldLine++, null));
                    break;
                case "\\":
                    currentLines.Add(new GitDiffLine(origin, content, null, null));
                    break;
                default:
                    currentLines.Add(new GitDiffLine(" ", content, oldLine++, newLine++));
                    break;
            }
        }
        FlushHunk();

        return (string.Join("\n", headerLines), hunks);
    }

    private static PatchEntryChanges? GetPatchEntry(Repository repo, string filePath, bool staged)
    {
        Patch patch;
        if (staged)
        {
            var headTree = repo.Head.Tip?.Tree;
            patch = repo.Diff.Compare<Patch>(headTree, DiffTargets.Index, new[] { filePath });
        }
        else
        {
            patch = repo.Diff.Compare<Patch>(new[] { filePath }, includeUntracked: true);
        }
        return patch.FirstOrDefault(e => e.Path == filePath || e.OldPath == filePath);
    }

    private IActionResult ApplyHunk(string repoPath, string filePath, int hunkIndex, bool fromStagedDiff, params string[] applyFlags)
    {
        try
        {
            string subPatch;
            using (var repo = new Repository(repoPath))
            {
                if (ResolveInWorkingDirectory(repo, filePath) == null) return BadRequest(OutsideRepositoryMessage);

                var entry = GetPatchEntry(repo, filePath, fromStagedDiff);
                if (entry == null) return NotFound("No changes found for the specified file.");
                if (entry.IsBinaryComparison) return BadRequest("Hunk operations are not supported for binary files.");

                var (headerBlock, hunks) = SplitPatch(entry.Patch);
                if (hunkIndex < 0 || hunkIndex >= hunks.Count) return NotFound("Hunk index out of range.");

                subPatch = headerBlock + "\n" + hunks[hunkIndex].RawText + "\n";
            }

            var tmpFile = Path.Combine(Path.GetTempPath(), $"gitforge-hunk-{Guid.NewGuid():N}.patch");
            try
            {
                System.IO.File.WriteAllText(tmpFile, subPatch);
                var args = new List<string> { "apply" };
                args.AddRange(applyFlags);
                args.Add(tmpFile);
                var (exitCode, _, stderr) = RunGit(repoPath, args.ToArray());
                if (exitCode != 0) return StatusCode(500, $"git apply failed: {stderr}");
            }
            finally
            {
                if (System.IO.File.Exists(tmpFile)) System.IO.File.Delete(tmpFile);
            }

            return Ok();
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // Status / staging
    // ------------------------------------------------------------------

    [HttpGet("status")]
    public IActionResult GetStatus([FromQuery] string repoPath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var status = repo.RetrieveStatus();

            var files = status
                .Where(item => !item.State.HasFlag(FileStatus.Ignored))
                .Select(item => new GitFileStatus(
                    item.FilePath,
                    item.State.ToString()
                )).ToList();

            return Ok(new GitRepoStatus(repo.Head.FriendlyName, files));
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("stage")]
    public IActionResult Stage([FromQuery] string repoPath, [FromQuery] string filePath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            Commands.Stage(repo, filePath);
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("unstage")]
    public IActionResult Unstage([FromQuery] string repoPath, [FromQuery] string filePath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            Commands.Unstage(repo, filePath);
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // Hunk-level staging
    // ------------------------------------------------------------------

    /// <summary>Structured hunks for a file. staged=false: workdir vs index; staged=true: index vs HEAD.</summary>
    [HttpGet("diff/hunks")]
    public IActionResult GetHunks([FromQuery] string repoPath, [FromQuery] string filePath, [FromQuery] bool staged = false)
    {
        try
        {
            using var repo = new Repository(repoPath);
            if (ResolveInWorkingDirectory(repo, filePath) == null) return BadRequest(OutsideRepositoryMessage);

            var entry = GetPatchEntry(repo, filePath, staged);
            if (entry == null) return Ok(new GitFileHunks(filePath, false, new List<GitDiffHunk>()));
            if (entry.IsBinaryComparison) return Ok(new GitFileHunks(filePath, true, new List<GitDiffHunk>()));

            var (_, hunks) = SplitPatch(entry.Patch);
            return Ok(new GitFileHunks(filePath, false, hunks.Select(h => h.Dto).ToList()));
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("hunk/stage")]
    public IActionResult StageHunk([FromBody] HunkActionRequest request)
        => ApplyHunk(request.RepoPath, request.FilePath, request.HunkIndex, fromStagedDiff: false, "--cached");

    [HttpPost("hunk/unstage")]
    public IActionResult UnstageHunk([FromBody] HunkActionRequest request)
        => ApplyHunk(request.RepoPath, request.FilePath, request.HunkIndex, fromStagedDiff: true, "--cached", "--reverse");

    [HttpPost("hunk/discard")]
    public IActionResult DiscardHunk([FromBody] HunkActionRequest request)
        => ApplyHunk(request.RepoPath, request.FilePath, request.HunkIndex, fromStagedDiff: false, "--reverse");

    // ------------------------------------------------------------------
    // Commits
    // ------------------------------------------------------------------

    [HttpPost("commit")]
    public IActionResult Commit([FromBody] CommitRequest request)
    {
        try
        {
            using var repo = new Repository(request.RepoPath);
            var signature = new Signature(request.AuthorName, request.AuthorEmail, DateTimeOffset.Now);
            repo.Commit(request.Message, signature, signature, new CommitOptions { AmendPreviousCommit = request.Amend });
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    /// <summary>Soft-resets HEAD to its parent, keeping the undone changes staged.</summary>
    [HttpPost("commit/undo")]
    public IActionResult UndoCommit([FromQuery] string repoPath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var tip = repo.Head.Tip;
            if (tip == null) return NotFound("Repository has no commits.");

            var parent = tip.Parents.FirstOrDefault();
            if (parent == null) return BadRequest("Cannot undo the initial commit.");

            repo.Reset(ResetMode.Soft, parent);
            return Ok(new { NewTip = parent.Sha });
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // Interactive rebase
    // ------------------------------------------------------------------

    [HttpGet("rebase/status")]
    public IActionResult GetRebaseStatus([FromQuery] string repoPath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var gitDir = repo.Info.Path;
            var inProgress = Directory.Exists(Path.Combine(gitDir, "rebase-merge"))
                          || Directory.Exists(Path.Combine(gitDir, "rebase-apply"))
                          || repo.Info.CurrentOperation is CurrentOperation.Rebase
                              or CurrentOperation.RebaseInteractive
                              or CurrentOperation.RebaseMerge;

            return Ok(new RebaseStatusResponse(inProgress, repo.Head.FriendlyName));
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    /// <summary>
    /// Plans an interactive rebase: returns the commits between <paramref name="base"/> and HEAD
    /// (newest first) so the UI can build the instruction list. No repository state is changed.
    /// </summary>
    [HttpPost("rebase/start")]
    public IActionResult StartRebase([FromQuery] string repoPath, [FromQuery] string @base)
    {
        try
        {
            using var repo = new Repository(repoPath);

            var baseCommit = repo.Branches[@base]?.Tip ?? repo.Lookup<Commit>(@base);
            if (baseCommit == null) return NotFound("Base branch or commit not found.");

            var filter = new CommitFilter
            {
                IncludeReachableFrom = repo.Head.Tip,
                ExcludeReachableFrom = baseCommit,
                SortBy = CommitSortStrategies.Topological | CommitSortStrategies.Time
            };

            var commits = repo.Commits.QueryBy(filter)
                .Select(c => new RebaseCommitInfo(c.Sha, c.Message))
                .ToList();

            return Ok(new RebaseStartResponse(baseCommit.Sha, commits));
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    /// <summary>
    /// Executes an interactive rebase from the given instruction list.
    /// Instructions arrive in display order (newest first) and are applied oldest-first.
    /// Supported actions: pick, reword, edit (treated as pick), squash, fixup, drop.
    /// On conflict the branch is restored to its original tip and 409 is returned.
    /// </summary>
    [HttpPost("rebase/continue")]
    public IActionResult ContinueRebase([FromBody] RebaseContinueRequest request)
    {
        try
        {
            using var repo = new Repository(request.RepoPath);

            if (repo.RetrieveStatus(new StatusOptions()).IsDirty)
                return BadRequest("Working tree must be clean before rebasing.");

            var baseCommit = repo.Branches[request.Base]?.Tip ?? repo.Lookup<Commit>(request.Base);
            if (baseCommit == null) return NotFound("Base branch or commit not found.");

            var originalTip = repo.Head.Tip;
            if (originalTip == null) return NotFound("Repository has no commits.");

            // Resolve all instruction commits up-front so a bad SHA can't leave us mid-rebase.
            var plan = new List<(string Action, Commit Commit, string? Message)>();
            foreach (var inst in Enumerable.Reverse(request.Instructions)) // newest-first -> oldest-first
            {
                var action = inst.Action.ToLowerInvariant();
                if (action == "drop") continue;
                var commit = repo.Lookup<Commit>(inst.Sha);
                if (commit == null) return NotFound($"Commit {inst.Sha} not found.");
                plan.Add((action, commit, inst.Message));
            }

            var name = string.IsNullOrEmpty(request.AuthorName) ? "GitForge" : request.AuthorName;
            var email = string.IsNullOrEmpty(request.AuthorEmail) ? "git@forge.com" : request.AuthorEmail;

            repo.Reset(ResetMode.Hard, baseCommit);

            try
            {
                var applied = 0;
                foreach (var (action, commit, message) in plan)
                {
                    var committer = new Signature(name, email, DateTimeOffset.Now);
                    // squash/fixup with nothing applied yet would amend the base commit itself; treat as pick.
                    var effective = (action is "squash" or "fixup") && applied == 0 ? "pick" : action;

                    try
                    {
                        switch (effective)
                        {
                            case "reword":
                            {
                                var result = repo.CherryPick(commit, committer, new CherryPickOptions());
                                if (result.Status == CherryPickStatus.Conflicts) throw new RebaseConflictException();
                                repo.Commit(message ?? commit.Message, committer, committer,
                                    new CommitOptions { AmendPreviousCommit = true, AllowEmptyCommit = true });
                                break;
                            }
                            case "squash":
                            case "fixup":
                            {
                                var result = repo.CherryPick(commit, committer, new CherryPickOptions { CommitOnSuccess = false });
                                if (result.Status == CherryPickStatus.Conflicts) throw new RebaseConflictException();
                                var combinedMessage = effective == "fixup"
                                    ? repo.Head.Tip.Message
                                    : repo.Head.Tip.Message.TrimEnd('\n') + "\n\n" + (message ?? commit.Message);
                                repo.Commit(combinedMessage, committer, committer,
                                    new CommitOptions { AmendPreviousCommit = true, AllowEmptyCommit = true });
                                break;
                            }
                            default: // pick, edit
                            {
                                var result = repo.CherryPick(commit, committer, new CherryPickOptions());
                                if (result.Status == CherryPickStatus.Conflicts) throw new RebaseConflictException();
                                break;
                            }
                        }
                    }
                    catch (EmptyCommitException)
                    {
                        // The commit's changes are already contained upstream; skip it.
                    }
                    applied++;
                }
            }
            catch (RebaseConflictException)
            {
                // Clear any pending cherry-pick state, then restore the original tip.
                try { RunGit(request.RepoPath, "cherry-pick", "--quit"); } catch { /* best effort */ }
                repo.Reset(ResetMode.Hard, originalTip);
                return StatusCode(409, "Rebase resulted in conflicts. The branch was restored to its original state.");
            }
            catch (Exception)
            {
                try { RunGit(request.RepoPath, "cherry-pick", "--quit"); } catch { /* best effort */ }
                repo.Reset(ResetMode.Hard, originalTip);
                throw;
            }

            return Ok(new { Status = "Complete", NewTip = repo.Head.Tip.Sha });
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    /// <summary>Aborts an in-progress rebase started outside GitForge (CLI). GitForge rebases auto-restore on failure.</summary>
    [HttpPost("rebase/abort")]
    public IActionResult AbortRebase([FromQuery] string repoPath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var gitDir = repo.Info.Path;
            var inProgress = Directory.Exists(Path.Combine(gitDir, "rebase-merge"))
                          || Directory.Exists(Path.Combine(gitDir, "rebase-apply"));
            if (!inProgress) return Ok(new { Status = "NoRebaseInProgress" });

            var (exitCode, _, stderr) = RunGit(repoPath, "rebase", "--abort");
            if (exitCode != 0) return StatusCode(500, $"git rebase --abort failed: {stderr}");
            return Ok(new { Status = "Aborted" });
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // Branches
    // ------------------------------------------------------------------

    [HttpPost("branch/create")]
    public IActionResult CreateBranch([FromQuery] string repoPath, [FromQuery] string branchName, [FromQuery] string? fromCommit = null)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var commit = string.IsNullOrEmpty(fromCommit) ? repo.Head.Tip : repo.Lookup<Commit>(fromCommit);
            if (commit == null) return NotFound("Base commit not found");

            repo.Branches.Add(branchName, commit);
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("branch/delete")]
    public IActionResult DeleteBranch([FromQuery] string repoPath, [FromQuery] string branchName)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var branch = repo.Branches[branchName];
            if (branch == null) return NotFound("Branch not found");

            repo.Branches.Remove(branch);
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpGet("branches")]
    public IActionResult GetBranches([FromQuery] string repoPath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var branches = repo.Branches.Select(b => new
            {
                Name = b.FriendlyName,
                IsRemote = b.IsRemote,
                IsCurrentRepositoryHead = b.IsCurrentRepositoryHead,
                TipSha = b.Tip.Sha
            }).ToList();

            return Ok(branches);
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("checkout")]
    public IActionResult Checkout([FromQuery] string repoPath, [FromQuery] string branchOrCommit)
    {
        try
        {
            using var repo = new Repository(repoPath);
            // Try to find branch first
            var branch = repo.Branches[branchOrCommit];
            if (branch != null)
            {
                Commands.Checkout(repo, branch);
            }
            else
            {
                // Try commit
                var commit = repo.Lookup<Commit>(branchOrCommit);
                if (commit != null)
                {
                    Commands.Checkout(repo, commit);
                }
                else
                {
                    return NotFound("Branch or commit not found");
                }
            }
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // Remotes & syncing
    // ------------------------------------------------------------------

    [HttpPost("remote/fetch")]
    public IActionResult Fetch([FromBody] FetchRequest request)
    {
        try
        {
            using var repo = new Repository(request.RepoPath);
            var remote = repo.Network.Remotes["origin"];
            if (remote == null) return NotFound("No 'origin' remote found");

            var options = new FetchOptions();
            var creds = MakeCredentialsHandler(request.Username, request.Token);
            if (creds != null) options.CredentialsProvider = creds;

            var refSpecs = remote.FetchRefSpecs.Select(x => x.Specification);
            Commands.Fetch(repo, remote.Name, refSpecs, options, "Fetched by GitForge");
            return Ok();
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    /// <summary>Pull with strategy: "merge" (default), "rebase", or "ff-only".</summary>
    [HttpPost("remote/pull")]
    public IActionResult Pull([FromBody] PullRequest request)
    {
        try
        {
            using var repo = new Repository(request.RepoPath);
            var signature = new Signature(request.AuthorName, request.AuthorEmail, DateTimeOffset.Now);

            var remote = repo.Network.Remotes["origin"];
            if (remote == null) return NotFound("No 'origin' remote found");

            var fetchOptions = new FetchOptions();
            var creds = MakeCredentialsHandler(request.Username, request.Token);
            if (creds != null) fetchOptions.CredentialsProvider = creds;

            var refSpecs = remote.FetchRefSpecs.Select(x => x.Specification);
            Commands.Fetch(repo, remote.Name, refSpecs, fetchOptions, "Fetched by GitForge");

            var currentBranch = repo.Head;
            var trackedBranch = currentBranch.TrackedBranch;
            if (trackedBranch == null) return BadRequest("Current branch is not tracking a remote branch");

            var strategy = (request.Strategy ?? "merge").ToLowerInvariant();

            if (strategy == "rebase")
            {
                if (repo.RetrieveStatus(new StatusOptions()).IsDirty)
                    return BadRequest("Working tree must be clean to pull with rebase.");

                var identity = new Identity(request.AuthorName, request.AuthorEmail);
                var rebaseResult = repo.Rebase.Start(null, trackedBranch, null, identity, new RebaseOptions());
                if (rebaseResult.Status != RebaseStatus.Complete)
                {
                    repo.Rebase.Abort();
                    return StatusCode(409, "Pull (rebase) resulted in conflicts. The rebase was aborted.");
                }
                return Ok(new { Status = "Rebased" });
            }

            var mergeOptions = new MergeOptions();
            if (strategy == "ff-only")
                mergeOptions.FastForwardStrategy = FastForwardStrategy.FastForwardOnly;

            try
            {
                var mergeResult = repo.Merge(trackedBranch, signature, mergeOptions);
                if (mergeResult.Status == MergeStatus.Conflicts)
                    return StatusCode(409, "Pull resulted in conflicts.");

                return Ok(new { Status = mergeResult.Status.ToString() });
            }
            catch (NonFastForwardException)
            {
                return StatusCode(409, "Pull could not fast-forward; local branch has diverged.");
            }
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("remote/push")]
    public IActionResult Push([FromBody] PushRequest request)
    {
        try
        {
            using var repo = new Repository(request.RepoPath);
            var remote = repo.Network.Remotes["origin"];
            if (remote == null) return NotFound("No 'origin' remote found");

            var creds = MakeCredentialsHandler(request.Username, request.Token);
            var options = new PushOptions();
            if (creds != null) options.CredentialsProvider = creds;

            var head = repo.Head;

            if (request.SetUpstream && head.TrackedBranch == null)
            {
                repo.Branches.Update(head,
                    b => b.Remote = remote.Name,
                    b => b.UpstreamBranch = head.CanonicalName);
            }

            if (request.ForceWithLease)
            {
                // Emulates --force-with-lease: only force-push if the remote ref still
                // points where our remote-tracking branch says it does.
                var tracked = repo.Head.TrackedBranch;
                if (tracked == null) return BadRequest("No upstream configured; cannot perform a lease check.");

                var remoteRefName = repo.Head.UpstreamBranchCanonicalName;
                var remoteRefs = creds != null
                    ? repo.Network.ListReferences(remote, creds)
                    : repo.Network.ListReferences(remote);
                var remoteRef = remoteRefs.FirstOrDefault(r => r.CanonicalName == remoteRefName);

                if (remoteRef != null && remoteRef.TargetIdentifier != tracked.Tip?.Sha)
                    return StatusCode(409, "Lease check failed: the remote branch moved since your last fetch. Fetch first.");

                repo.Network.Push(remote, $"+{head.CanonicalName}:{remoteRefName}", options);
            }
            else
            {
                try
                {
                    repo.Network.Push(repo.Head, options);
                }
                catch (NonFastForwardException)
                {
                    return StatusCode(409, "Push rejected (non-fast-forward). Pull first, or use force-push with lease.");
                }
            }

            if (request.PushTags && repo.Tags.Any())
            {
                var tagRefSpecs = repo.Tags.Select(t => $"{t.CanonicalName}:{t.CanonicalName}").ToList();
                repo.Network.Push(remote, tagRefSpecs, options);
            }

            return Ok();
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // Merging & cherry-picking
    // ------------------------------------------------------------------

    [HttpPost("merge")]
    public IActionResult Merge([FromBody] MergeRequest request)
    {
        try
        {
            using var repo = new Repository(request.RepoPath);
            var signature = new Signature(request.AuthorName, request.AuthorEmail, DateTimeOffset.Now);

            Commit? commitToMerge = null;
            var branch = repo.Branches[request.Target];
            if (branch != null)
            {
                commitToMerge = branch.Tip;
            }
            else
            {
                commitToMerge = repo.Lookup<Commit>(request.Target);
            }

            if (commitToMerge == null) return NotFound("Target to merge not found");

            var result = repo.Merge(commitToMerge, signature, new MergeOptions());

            if (result.Status == MergeStatus.Conflicts)
            {
                return StatusCode(409, "Merge resulted in conflicts. Please resolve them manually.");
            }

            return Ok(new { Status = result.Status.ToString() });
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("cherrypick")]
    public IActionResult CherryPick([FromBody] CherryPickRequest request)
    {
        try
        {
            using var repo = new Repository(request.RepoPath);
            var signature = new Signature(request.AuthorName, request.AuthorEmail, DateTimeOffset.Now);

            var commit = repo.Lookup<Commit>(request.CommitSha);
            if (commit == null) return NotFound("Commit not found");

            var result = repo.CherryPick(commit, signature, new CherryPickOptions());

            if (result.Status == CherryPickStatus.Conflicts)
            {
                return StatusCode(409, "Cherry-pick resulted in conflicts.");
            }

            return Ok(new { Status = result.Status.ToString() });
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // History & diffs
    // ------------------------------------------------------------------

    [HttpGet("log")]
    public IActionResult GetLog([FromQuery] string repoPath, [FromQuery] int count = 50)
    {
        try
        {
            using var repo = new Repository(repoPath);

            // Create a filter to include all branches (git log --all)
            var filter = new CommitFilter
            {
                SortBy = CommitSortStrategies.Time,
                IncludeReachableFrom = repo.Branches
            };

            var commits = repo.Commits.QueryBy(filter)
                .Take(count)
                .Select(c => new GitCommit(
                    c.Id.Sha,
                    c.Author.Name,
                    c.MessageShort,
                    c.Author.When,
                    c.Parents.Select(p => p.Id.Sha).ToList()
                ))
                .ToList();

            return Ok(commits);
        }
        catch (RepositoryNotFoundException)
        {
            return NotFound("Repository not found at the specified path.");
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpGet("text-graph")]
    public IActionResult GetTextGraph([FromQuery] string repoPath)
    {
        try
        {
            var psi = new System.Diagnostics.ProcessStartInfo
            {
                FileName = "git-graph",
                Arguments = "--color always --style round --no-pager",
                WorkingDirectory = repoPath,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                StandardOutputEncoding = System.Text.Encoding.UTF8
            };

            using var process = System.Diagnostics.Process.Start(psi);
            if (process == null) return StatusCode(500, "Failed to start git-graph process");

            var output = process.StandardOutput.ReadToEnd();
            process.WaitForExit();

            return Ok(new { Output = output });
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpGet("commit-changes")]
    public IActionResult GetCommitChanges([FromQuery] string repoPath, [FromQuery] string commitSha)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var commit = repo.Lookup<Commit>(commitSha);
            if (commit == null) return NotFound("Commit not found");

            var changes = new List<GitFileStatus>();

            // Compare commit with its first parent
            var parent = commit.Parents.FirstOrDefault();
            var tree = commit.Tree;
            var parentTree = parent?.Tree;

            // If no parent (initial commit), compare with an empty tree or handle manually
            // repo.Diff.Compare with null parentTree works as comparing against empty
            var diff = repo.Diff.Compare<TreeChanges>(parentTree, tree);

            foreach (var change in diff)
            {
                changes.Add(new GitFileStatus(change.Path, change.Status.ToString()));
            }

            return Ok(changes);
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpGet("commit-diff")]
    public IActionResult GetCommitDiff([FromQuery] string repoPath, [FromQuery] string commitSha, [FromQuery] string filePath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var commit = repo.Lookup<Commit>(commitSha);
            if (commit == null) return NotFound("Commit not found");

            var parent = commit.Parents.FirstOrDefault();

            var blob = commit[filePath]?.Target as Blob;
            var modifiedContent = blob?.GetContentText() ?? "";

            string originalContent = "";
            if (parent != null)
            {
                var parentBlob = parent[filePath]?.Target as Blob;
                originalContent = parentBlob?.GetContentText() ?? "";
            }

            return Ok(new GitFileDiff(filePath, originalContent, modifiedContent));
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpGet("diff")]
    public IActionResult GetDiff([FromQuery] string repoPath, [FromQuery] string filePath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            // Whole-file view used by the side-by-side editor. Hunk-level data
            // is served by GET diff/hunks.
            var fullPath = ResolveInWorkingDirectory(repo, filePath);
            if (fullPath == null) return BadRequest(OutsideRepositoryMessage);

            var blob = repo.Head.Tip[filePath]?.Target as Blob;
            var originalContent = blob?.GetContentText() ?? "";

            var modifiedContent = System.IO.File.Exists(fullPath) ? System.IO.File.ReadAllText(fullPath) : "";

            return Ok(new GitFileDiff(filePath, originalContent, modifiedContent));
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    // ------------------------------------------------------------------
    // Stashes
    // ------------------------------------------------------------------

    [HttpGet("stashes")]
    public IActionResult GetStashes([FromQuery] string repoPath)
    {
        try
        {
            using var repo = new Repository(repoPath);
            var stashes = repo.Stashes.Select((s, index) => new GitStashItem(
                index,
                s.Message,
                s.Base.Author.When
            )).ToList();

            return Ok(stashes);
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("stash/push")]
    public IActionResult PushStash([FromBody] StashRequest request)
    {
        try
        {
            using var repo = new Repository(request.RepoPath);
            var signature = new Signature("GitForge", "git@forge.com", DateTimeOffset.Now);
            repo.Stashes.Add(signature, request.Message);
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("stash/pop")]
    public IActionResult PopStash([FromQuery] string repoPath, [FromQuery] int index = 0)
    {
        try
        {
            using var repo = new Repository(repoPath);
            if (index < 0 || index >= repo.Stashes.Count()) return NotFound("Stash index out of range");

            repo.Stashes.Pop(index, new StashApplyOptions());
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("stash/drop")]
    public IActionResult DropStash([FromQuery] string repoPath, [FromQuery] int index = 0)
    {
        try
        {
            using var repo = new Repository(repoPath);
            if (index < 0 || index >= repo.Stashes.Count()) return NotFound("Stash index out of range");

            repo.Stashes.Remove(index);
            return Ok();
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }
}

/// <summary>Internal sentinel used to unwind a conflicted rebase step.</summary>
internal sealed class RebaseConflictException : Exception
{
}
