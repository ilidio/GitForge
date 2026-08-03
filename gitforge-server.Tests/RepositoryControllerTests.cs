using Xunit;
using Microsoft.AspNetCore.Mvc;
using GitForge.Server.Controllers;
using GitForge.Server.Models;
using LibGit2Sharp;
using System.IO;

namespace GitForge.Server.Tests;

public class RepositoryControllerTests : IDisposable
{
    private readonly string _testRepoPath;

    public RepositoryControllerTests()
    {
        _testRepoPath = Path.Combine(Path.GetTempPath(), Path.GetRandomFileName());
        Repository.Init(_testRepoPath);
        
        using var repo = new Repository(_testRepoPath);
        File.WriteAllText(Path.Combine(_testRepoPath, "test.txt"), "content");
        Commands.Stage(repo, "test.txt");
        var signature = new Signature("Test", "test@test.com", System.DateTimeOffset.Now);
        repo.Commit("Initial commit", signature, signature);
    }

    public void Dispose()
    {
        if (Directory.Exists(_testRepoPath))
        {
            // LibGit2Sharp handles file locks, sometimes need to be careful with deletion
            var directory = new DirectoryInfo(_testRepoPath) { Attributes = FileAttributes.Normal };
            foreach (var info in directory.GetFileSystemInfos("*", SearchOption.AllDirectories))
            {
                info.Attributes = FileAttributes.Normal;
            }
            Directory.Delete(_testRepoPath, true);
        }
    }

    [Fact]
    public void GetStatus_ReturnsOk_WithFiles()
    {
        var controller = new RepositoryController();
        File.WriteAllText(Path.Combine(_testRepoPath, "new.txt"), "new content");

        var result = controller.GetStatus(_testRepoPath);

        var okResult = Assert.IsType<OkObjectResult>(result);
        var status = Assert.IsType<GitRepoStatus>(okResult.Value!);
        Assert.Contains(status.Files, f => f.Path == "new.txt");
    }

    [Fact]
    public void CreateBranch_SuccessfullyCreatesBranch()
    {
        var controller = new RepositoryController();
        var branchName = "test-branch";

        var result = controller.CreateBranch(_testRepoPath, branchName, null!);

        Assert.IsType<OkResult>(result);
        using var repo = new Repository(_testRepoPath);
        Assert.NotNull(repo.Branches[branchName]);
    }

    [Fact]
    public void GetBranches_ReturnsList()
    {
        var controller = new RepositoryController();
        var result = controller.GetBranches(_testRepoPath);

        var okResult = Assert.IsType<OkObjectResult>(result);
        var branches = Assert.IsAssignableFrom<System.Collections.IEnumerable>(okResult.Value);
        Assert.NotEmpty(branches);
    }

    [Fact]
    public void StageAndUnstage_WorkCorrectly()
    {
        var controller = new RepositoryController();
        var filePath = "new_file.txt";
        File.WriteAllText(Path.Combine(_testRepoPath, filePath), "content");

        // Stage
        var stageResult = controller.Stage(_testRepoPath, filePath);
        Assert.IsType<OkResult>(stageResult);

        using (var repo = new Repository(_testRepoPath))
        {
            var status = repo.RetrieveStatus(filePath);
            Assert.True(status.HasFlag(FileStatus.NewInIndex));
        }

        // Unstage
        var unstageResult = controller.Unstage(_testRepoPath, filePath);
        Assert.IsType<OkResult>(unstageResult);

        using (var repo = new Repository(_testRepoPath))
        {
            var status = repo.RetrieveStatus(filePath);
            Assert.True(status.HasFlag(FileStatus.NewInWorkdir));
        }
    }

    [Fact]
    public void Commit_CreatesNewCommit()
    {
        var controller = new RepositoryController();
        var filePath = "to_commit.txt";
        File.WriteAllText(Path.Combine(_testRepoPath, filePath), "content");
        controller.Stage(_testRepoPath, filePath);

        var request = new CommitRequest(_testRepoPath, "New feature commit", "Tester", "tester@test.com");
        var result = controller.Commit(request);

        Assert.IsType<OkResult>(result);
        using var repo = new Repository(_testRepoPath);
        Assert.Equal("New feature commit", repo.Head.Tip.MessageShort);
    }

    [Fact]
    public void GetLog_ReturnsCommits()
    {
        var controller = new RepositoryController();
        var result = controller.GetLog(_testRepoPath, 10);

        var okResult = Assert.IsType<OkObjectResult>(result);
        var commits = Assert.IsType<List<GitCommit>>(okResult.Value!);
        Assert.NotEmpty(commits);
        Assert.Equal("Initial commit", commits[0].Message);
    }

    [Fact]
    public void StashOperations_WorkCorrectly()
    {
        var controller = new RepositoryController();
        var filePath = "stash_me.txt";
        File.WriteAllText(Path.Combine(_testRepoPath, filePath), "stash content");
        controller.Stage(_testRepoPath, filePath);
        
        // Push Stash
        var pushRequest = new StashRequest(_testRepoPath, "Stash msg");
        var pushResult = controller.PushStash(pushRequest);
        Assert.IsType<OkResult>(pushResult);

        // Get Stashes
        var getResult = controller.GetStashes(_testRepoPath);
        var okGetResult = Assert.IsType<OkObjectResult>(getResult);
        var stashes = Assert.IsType<List<GitStashItem>>(okGetResult.Value!);
        Assert.Single(stashes);
        Assert.Contains("Stash msg", stashes[0].Message);

        // Pop Stash
        var popResult = controller.PopStash(_testRepoPath, 0);
        Assert.IsType<OkResult>(popResult);
        
        using (var repo = new Repository(_testRepoPath))
        {
            Assert.Empty(repo.Stashes);
        }
    }

    [Fact]
    public void Merge_WorksCorrectly()
    {
        var controller = new RepositoryController();
        
        // Create another branch and commit
        controller.CreateBranch(_testRepoPath, "other", null!);
        using (var repo = new Repository(_testRepoPath))
        {
            Commands.Checkout(repo, "other");
            File.WriteAllText(Path.Combine(_testRepoPath, "other.txt"), "other content");
            Commands.Stage(repo, "other.txt");
            var sig = new Signature("Test", "test@test.com", System.DateTimeOffset.Now);
            repo.Commit("Commit on other", sig, sig);
            
            Commands.Checkout(repo, "master");
        }

        // Merge 'other' into master
        var request = new MergeRequest(_testRepoPath, "other", "Tester", "test@test.com");
        var result = controller.Merge(request);

        var okResult = Assert.IsType<OkObjectResult>(result);
        Assert.Contains("FastForward", okResult.Value!.ToString()!);
        
        Assert.True(File.Exists(Path.Combine(_testRepoPath, "other.txt")));
    }

    [Fact]
    public void CherryPick_WorksCorrectly()
    {
        var controller = new RepositoryController();
        
        string otherSha;
        controller.CreateBranch(_testRepoPath, "cp-branch", null!);
        using (var repo = new Repository(_testRepoPath))
        {
            Commands.Checkout(repo, "cp-branch");
            File.WriteAllText(Path.Combine(_testRepoPath, "cp.txt"), "cp content");
            Commands.Stage(repo, "cp.txt");
            var sig = new Signature("Test", "test@test.com", System.DateTimeOffset.Now);
            var commit = repo.Commit("CP commit", sig, sig);
            otherSha = commit!.Id.Sha;
            
            Commands.Checkout(repo, "master");
        }

        // Cherry-pick the commit
        var request = new CherryPickRequest(_testRepoPath, otherSha, "Tester", "test@test.com");
        var result = controller.CherryPick(request);

        Assert.IsType<OkObjectResult>(result);
        Assert.True(File.Exists(Path.Combine(_testRepoPath, "cp.txt")));
    }

    [Fact]
    public void Checkout_WorksCorrectly()
    {
        var controller = new RepositoryController();
        var branchName = "checkout-test";
        controller.CreateBranch(_testRepoPath, branchName, null!);

        // Checkout branch
        var result = controller.Checkout(_testRepoPath, branchName);
        Assert.IsType<OkResult>(result);

        using (var repo = new Repository(_testRepoPath))
        {
            Assert.Equal(branchName, repo.Head.FriendlyName);
        }

        // Checkout commit
        string tipSha;
        using (var repo = new Repository(_testRepoPath)) { tipSha = repo.Head.Tip.Sha; }
        var result2 = controller.Checkout(_testRepoPath, tipSha);
        Assert.IsType<OkResult>(result2);
    }

    [Fact]
    public void GetCommitChanges_ReturnsChanges()
    {
        var controller = new RepositoryController();
        string tipSha;
        using (var repo = new Repository(_testRepoPath)) { tipSha = repo.Head.Tip.Sha; }

        var result = controller.GetCommitChanges(_testRepoPath, tipSha);
        var okResult = Assert.IsType<OkObjectResult>(result);
        var changes = Assert.IsType<List<GitFileStatus>>(okResult.Value!);
        Assert.NotEmpty(changes);
    }

    [Fact]
    public void GetCommitChanges_WithShortSha_ReturnsChanges()
    {
        var controller = new RepositoryController();
        string shortSha;
        using (var repo = new Repository(_testRepoPath)) { shortSha = repo.Head.Tip.Sha.Substring(0, 7); }

        var result = controller.GetCommitChanges(_testRepoPath, shortSha);
        var okResult = Assert.IsType<OkObjectResult>(result);
        var changes = Assert.IsType<List<GitFileStatus>>(okResult.Value!);
        Assert.NotEmpty(changes);
    }

    [Fact]
    public void GetDiff_ReturnsDiffData()
    {
        var controller = new RepositoryController();
        var filePath = "test.txt";
        File.WriteAllText(Path.Combine(_testRepoPath, filePath), "modified content");

        var result = controller.GetDiff(_testRepoPath, filePath);
        var okResult = Assert.IsType<OkObjectResult>(result);
        var diff = Assert.IsType<GitFileDiff>(okResult.Value!);

        Assert.Equal("content", diff.OriginalContent);
        Assert.Equal("modified content", diff.ModifiedContent);
    }

    // ------------------------------------------------------------------
    // Helpers for the new feature tests
    // ------------------------------------------------------------------

    private string CommitFile(string fileName, string content, string message)
    {
        using var repo = new Repository(_testRepoPath);
        File.WriteAllText(Path.Combine(_testRepoPath, fileName), content);
        Commands.Stage(repo, fileName);
        var sig = new Signature("Test", "test@test.com", System.DateTimeOffset.Now);
        return repo.Commit(message, sig, sig).Sha;
    }

    private string HeadSha()
    {
        using var repo = new Repository(_testRepoPath);
        return repo.Head.Tip.Sha;
    }

    // ------------------------------------------------------------------
    // Undo commit
    // ------------------------------------------------------------------

    [Fact]
    public void UndoCommit_SoftResetsToParent_KeepingChangesStaged()
    {
        var controller = new RepositoryController();
        var firstSha = HeadSha();
        CommitFile("undo_me.txt", "undo content", "Commit to undo");

        var result = controller.UndoCommit(_testRepoPath);

        Assert.IsType<OkObjectResult>(result);
        using var repo = new Repository(_testRepoPath);
        Assert.Equal(firstSha, repo.Head.Tip.Sha);
        Assert.True(repo.RetrieveStatus("undo_me.txt").HasFlag(FileStatus.NewInIndex));
    }

    [Fact]
    public void UndoCommit_OnInitialCommit_ReturnsBadRequest()
    {
        var controller = new RepositoryController();
        var result = controller.UndoCommit(_testRepoPath);
        Assert.IsType<BadRequestObjectResult>(result);
    }

    [Fact]
    public void Commit_WithAmend_RewritesLastCommit()
    {
        var controller = new RepositoryController();
        CommitFile("amend.txt", "v1", "Original message");
        var parentCountBefore = 0;
        using (var repo = new Repository(_testRepoPath)) { parentCountBefore = repo.Head.Commits.Count(); }

        var request = new CommitRequest(_testRepoPath, "Amended message", "Tester", "tester@test.com", Amend: true);
        var result = controller.Commit(request);

        Assert.IsType<OkResult>(result);
        using (var repo = new Repository(_testRepoPath))
        {
            Assert.Equal("Amended message", repo.Head.Tip.MessageShort);
            Assert.Equal(parentCountBefore, repo.Head.Commits.Count());
        }
    }

    // ------------------------------------------------------------------
    // Interactive rebase
    // ------------------------------------------------------------------

    [Fact]
    public void RebaseStart_ReturnsCommitsBetweenBaseAndHead()
    {
        var controller = new RepositoryController();
        var baseSha = HeadSha();
        var shaA = CommitFile("a.txt", "a", "Commit A");
        var shaB = CommitFile("b.txt", "b", "Commit B");

        var result = controller.StartRebase(_testRepoPath, baseSha);

        var okResult = Assert.IsType<OkObjectResult>(result);
        var response = Assert.IsType<RebaseStartResponse>(okResult.Value!);
        Assert.Equal(baseSha, response.BaseSha);
        Assert.Equal(2, response.Commits.Count);
        Assert.Equal(shaB, response.Commits[0].Id); // newest first
        Assert.Equal(shaA, response.Commits[1].Id);
    }

    [Fact]
    public void RebaseContinue_WithDrop_RemovesCommit()
    {
        var controller = new RepositoryController();
        var baseSha = HeadSha();
        var shaA = CommitFile("a.txt", "a", "Commit A");
        var shaB = CommitFile("b.txt", "b", "Commit B");

        var request = new RebaseContinueRequest(_testRepoPath, baseSha, new List<RebaseInstruction>
        {
            new("pick", shaB, null),
            new("drop", shaA, null),
        }, "Tester", "tester@test.com");

        var result = controller.ContinueRebase(request);

        Assert.IsType<OkObjectResult>(result);
        using var repo = new Repository(_testRepoPath);
        Assert.False(File.Exists(Path.Combine(_testRepoPath, "a.txt")));
        Assert.True(File.Exists(Path.Combine(_testRepoPath, "b.txt")));
        Assert.Equal("Commit B", repo.Head.Tip.MessageShort);
        Assert.Equal(baseSha, repo.Head.Tip.Parents.First().Sha);
    }

    [Fact]
    public void RebaseContinue_WithSquash_CombinesCommits()
    {
        var controller = new RepositoryController();
        var baseSha = HeadSha();
        var shaA = CommitFile("a.txt", "a", "Commit A");
        var shaB = CommitFile("b.txt", "b", "Commit B");

        var request = new RebaseContinueRequest(_testRepoPath, baseSha, new List<RebaseInstruction>
        {
            new("squash", shaB, null),
            new("pick", shaA, null),
        }, "Tester", "tester@test.com");

        var result = controller.ContinueRebase(request);

        Assert.IsType<OkObjectResult>(result);
        using var repo = new Repository(_testRepoPath);
        // Both file changes present, but only one commit on top of base.
        Assert.True(File.Exists(Path.Combine(_testRepoPath, "a.txt")));
        Assert.True(File.Exists(Path.Combine(_testRepoPath, "b.txt")));
        Assert.Equal(baseSha, repo.Head.Tip.Parents.First().Sha);
        Assert.Contains("Commit A", repo.Head.Tip.Message);
        Assert.Contains("Commit B", repo.Head.Tip.Message);
    }

    [Fact]
    public void RebaseContinue_WithReword_ChangesMessage()
    {
        var controller = new RepositoryController();
        var baseSha = HeadSha();
        var shaA = CommitFile("a.txt", "a", "Commit A");

        var request = new RebaseContinueRequest(_testRepoPath, baseSha, new List<RebaseInstruction>
        {
            new("reword", shaA, "Reworded message"),
        }, "Tester", "tester@test.com");

        var result = controller.ContinueRebase(request);

        Assert.IsType<OkObjectResult>(result);
        using var repo = new Repository(_testRepoPath);
        Assert.Equal("Reworded message", repo.Head.Tip.MessageShort);
        Assert.True(File.Exists(Path.Combine(_testRepoPath, "a.txt")));
    }

    [Fact]
    public void RebaseContinue_WithDirtyWorkingTree_ReturnsBadRequest()
    {
        var controller = new RepositoryController();
        var baseSha = HeadSha();
        var shaA = CommitFile("a.txt", "a", "Commit A");
        File.WriteAllText(Path.Combine(_testRepoPath, "dirty.txt"), "dirty");

        var request = new RebaseContinueRequest(_testRepoPath, baseSha, new List<RebaseInstruction>
        {
            new("pick", shaA, null),
        }, "Tester", "tester@test.com");

        var result = controller.ContinueRebase(request);
        Assert.IsType<BadRequestObjectResult>(result);
    }

    [Fact]
    public void RebaseStatus_ReturnsNotInProgress()
    {
        var controller = new RepositoryController();
        var result = controller.GetRebaseStatus(_testRepoPath);

        var okResult = Assert.IsType<OkObjectResult>(result);
        var status = Assert.IsType<RebaseStatusResponse>(okResult.Value!);
        Assert.False(status.InProgress);
    }

    [Fact]
    public void RebaseAbort_WithNoRebaseInProgress_ReturnsOk()
    {
        var controller = new RepositoryController();
        var result = controller.AbortRebase(_testRepoPath);
        Assert.IsType<OkObjectResult>(result);
    }

    // ------------------------------------------------------------------
    // Hunk-level staging
    // ------------------------------------------------------------------

    private void WriteMultiHunkChange()
    {
        // Base file with well-separated regions so modifications produce two hunks.
        var baseLines = Enumerable.Range(1, 30).Select(i => $"line {i}");
        CommitFile("hunks.txt", string.Join("\n", baseLines) + "\n", "Add hunks.txt");

        var modified = Enumerable.Range(1, 30).Select(i =>
            i == 2 ? "line 2 CHANGED" : i == 28 ? "line 28 CHANGED" : $"line {i}");
        File.WriteAllText(Path.Combine(_testRepoPath, "hunks.txt"), string.Join("\n", modified) + "\n");
    }

    [Fact]
    public void GetHunks_ReturnsMultipleHunks()
    {
        var controller = new RepositoryController();
        WriteMultiHunkChange();

        var result = controller.GetHunks(_testRepoPath, "hunks.txt", staged: false);

        var okResult = Assert.IsType<OkObjectResult>(result);
        var hunks = Assert.IsType<GitFileHunks>(okResult.Value!);
        Assert.False(hunks.IsBinary);
        Assert.Equal(2, hunks.Hunks.Count);
        Assert.Contains(hunks.Hunks[0].Lines, l => l.Origin == "+" && l.Content.Contains("line 2 CHANGED"));
    }

    [Fact]
    public void StageHunk_StagesOnlyThatHunk()
    {
        var controller = new RepositoryController();
        WriteMultiHunkChange();

        var result = controller.StageHunk(new HunkActionRequest(_testRepoPath, "hunks.txt", 0));
        Assert.IsType<OkResult>(result);

        // First hunk staged, second still unstaged.
        var stagedResult = controller.GetHunks(_testRepoPath, "hunks.txt", staged: true);
        var staged = Assert.IsType<GitFileHunks>(Assert.IsType<OkObjectResult>(stagedResult).Value!);
        Assert.Single(staged.Hunks);

        var unstagedResult = controller.GetHunks(_testRepoPath, "hunks.txt", staged: false);
        var unstaged = Assert.IsType<GitFileHunks>(Assert.IsType<OkObjectResult>(unstagedResult).Value!);
        Assert.Single(unstaged.Hunks);
        Assert.Contains(unstaged.Hunks[0].Lines, l => l.Origin == "+" && l.Content.Contains("line 28 CHANGED"));
    }

    [Fact]
    public void UnstageHunk_MovesHunkBackToWorkingTree()
    {
        var controller = new RepositoryController();
        WriteMultiHunkChange();
        controller.StageHunk(new HunkActionRequest(_testRepoPath, "hunks.txt", 0));

        var result = controller.UnstageHunk(new HunkActionRequest(_testRepoPath, "hunks.txt", 0));
        Assert.IsType<OkResult>(result);

        var stagedResult = controller.GetHunks(_testRepoPath, "hunks.txt", staged: true);
        var staged = Assert.IsType<GitFileHunks>(Assert.IsType<OkObjectResult>(stagedResult).Value!);
        Assert.Empty(staged.Hunks);
    }

    [Fact]
    public void DiscardHunk_RevertsWorkingTreeChange()
    {
        var controller = new RepositoryController();
        WriteMultiHunkChange();

        var result = controller.DiscardHunk(new HunkActionRequest(_testRepoPath, "hunks.txt", 0));
        Assert.IsType<OkResult>(result);

        var content = File.ReadAllText(Path.Combine(_testRepoPath, "hunks.txt"));
        Assert.DoesNotContain("line 2 CHANGED", content);
        Assert.Contains("line 28 CHANGED", content);
    }

    [Fact]
    public void GetHunks_HunkIndexOutOfRange_ReturnsNotFound()
    {
        var controller = new RepositoryController();
        WriteMultiHunkChange();

        var result = controller.StageHunk(new HunkActionRequest(_testRepoPath, "hunks.txt", 99));
        Assert.IsType<NotFoundObjectResult>(result);
    }

    // ------------------------------------------------------------------
    // Error paths
    // ------------------------------------------------------------------

    [Fact]
    public void GetStatus_MissingRepo_ReturnsNotFound()
    {
        var controller = new RepositoryController();
        var result = controller.GetStatus(Path.Combine(Path.GetTempPath(), "does-not-exist-gitforge"));
        Assert.IsType<NotFoundObjectResult>(result);
    }

    [Fact]
    public void Merge_TargetNotFound_ReturnsNotFound()
    {
        var controller = new RepositoryController();
        var request = new MergeRequest(_testRepoPath, "no-such-branch", "Tester", "test@test.com");
        var result = controller.Merge(request);
        Assert.IsType<NotFoundObjectResult>(result);
    }

    [Fact]
    public void Merge_WithConflicts_Returns409()
    {
        var controller = new RepositoryController();

        controller.CreateBranch(_testRepoPath, "conflict-branch", null!);
        using (var repo = new Repository(_testRepoPath))
        {
            var sig = new Signature("Test", "test@test.com", System.DateTimeOffset.Now);

            Commands.Checkout(repo, "conflict-branch");
            File.WriteAllText(Path.Combine(_testRepoPath, "test.txt"), "branch change");
            Commands.Stage(repo, "test.txt");
            repo.Commit("Branch edit", sig, sig);

            Commands.Checkout(repo, "master");
            File.WriteAllText(Path.Combine(_testRepoPath, "test.txt"), "master change");
            Commands.Stage(repo, "test.txt");
            repo.Commit("Master edit", sig, sig);
        }

        var request = new MergeRequest(_testRepoPath, "conflict-branch", "Tester", "test@test.com");
        var result = controller.Merge(request);

        var statusResult = Assert.IsType<ObjectResult>(result);
        Assert.Equal(409, statusResult.StatusCode);
    }

    [Fact]
    public void CherryPick_MissingCommit_ReturnsNotFound()
    {
        var controller = new RepositoryController();
        var request = new CherryPickRequest(_testRepoPath, "0000000000000000000000000000000000000000", "Tester", "test@test.com");
        var result = controller.CherryPick(request);
        Assert.IsType<NotFoundObjectResult>(result);
    }

    [Fact]
    public void Checkout_MissingTarget_ReturnsNotFound()
    {
        var controller = new RepositoryController();
        var result = controller.Checkout(_testRepoPath, "no-such-ref");
        Assert.IsType<NotFoundObjectResult>(result);
    }

    [Fact]
    public void PopStash_IndexOutOfRange_ReturnsNotFound()
    {
        var controller = new RepositoryController();
        var result = controller.PopStash(_testRepoPath, 5);
        Assert.IsType<NotFoundObjectResult>(result);
    }
}
