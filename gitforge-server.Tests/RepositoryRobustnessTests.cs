using GitForge.Server.Controllers;
using GitForge.Server.Models;
using LibGit2Sharp;
using Microsoft.AspNetCore.Mvc;

namespace GitForge.Server.Tests;

public class RepositoryRobustnessTests : IDisposable
{
    private readonly string _root;
    private readonly string _repo;
    private readonly RepositoryController _controller = new();
    private static Signature Sig(string name = "Test") => new(name, $"{name.ToLowerInvariant()}@test.com", DateTimeOffset.Now);

    public RepositoryRobustnessTests()
    {
        _root = Path.Combine(Path.GetTempPath(), Path.GetRandomFileName());
        _repo = Path.Combine(_root, "repo");
        Repository.Init(_repo);
        using (var repo = new Repository(_repo))
        {
            repo.Config.Set("user.name", "Test");
            repo.Config.Set("user.email", "test@test.com");
            repo.Config.Set("core.autocrlf", false);
        }
        CommitFile("test.txt", "content\n", "Initial commit");
    }

    public void Dispose()
    {
        foreach (var file in Directory.GetFiles(_root, "*", SearchOption.AllDirectories))
            File.SetAttributes(file, FileAttributes.Normal);
        Directory.Delete(_root, true);
    }

    private string CommitFile(string name, string content, string message, string author = "Test")
    {
        using var repo = new Repository(_repo);
        File.WriteAllText(Path.Combine(_repo, name), content);
        Commands.Stage(repo, name);
        return repo.Commit(message, Sig(author), Sig(author)).Sha;
    }

    private string Head()
    {
        using var repo = new Repository(_repo);
        return repo.Head.Tip.Sha;
    }

    private string Branch()
    {
        using var repo = new Repository(_repo);
        return repo.Head.FriendlyName;
    }

    private static int? StatusOf(IActionResult result) => result switch
    {
        ObjectResult o => o.StatusCode ?? 200,
        StatusCodeResult s => s.StatusCode,
        _ => null
    };

    /// <summary>Leaves "other" and the current branch with conflicting edits to test.txt.</summary>
    private void Diverge()
    {
        var main = Branch();
        Assert.IsType<OkResult>(_controller.CreateBranch(_repo, "other"));
        Assert.IsType<OkResult>(_controller.Checkout(_repo, "other"));
        CommitFile("test.txt", "theirs\n", "Theirs", "Other");
        Assert.IsType<OkResult>(_controller.Checkout(_repo, main));
        CommitFile("test.txt", "ours\n", "Ours");
    }

    private IActionResult Rebase(string @base, params RebaseInstruction[] instructions) =>
        _controller.ContinueRebase(new RebaseContinueRequest(_repo, @base, instructions.ToList(), "Rebaser", "r@test.com"));

    [Fact]
    public void Rebase_WithCommitMissingFromInstructions_Returns409_AndKeepsHead()
    {
        var baseSha = Head();
        var a = CommitFile("a.txt", "a", "A");
        var b = CommitFile("b.txt", "b", "B");

        Assert.Equal(409, StatusOf(Rebase(baseSha, new RebaseInstruction("pick", a, null))));
        Assert.Equal(409, StatusOf(Rebase(baseSha, new("pick", b, null), new("pick", a, null), new("pick", a, null))));
        Assert.Equal(b, Head());
    }

    [Fact]
    public void Rebase_SquashAfterEmptyFirstPick_DoesNotAmendBase()
    {
        var start = Head();
        var empty = CommitFile("same.txt", "x", "Adds x");
        var next = CommitFile("b.txt", "b", "B");
        // A base that already contains the first commit's change makes that pick empty.
        Assert.IsType<OkResult>(_controller.CreateBranch(_repo, "target", start));
        var main = Branch();
        Assert.IsType<OkResult>(_controller.Checkout(_repo, "target"));
        var targetTip = CommitFile("same.txt", "x", "Already has x");
        Assert.IsType<OkResult>(_controller.Checkout(_repo, main));

        var result = Rebase("target", new("squash", next, null), new("pick", empty, null));

        Assert.Equal(200, StatusOf(result));
        using var repo = new Repository(_repo);
        Assert.Equal(targetTip, repo.Head.Tip.Parents.Single().Sha);
        Assert.Equal(CurrentOperation.None, repo.Info.CurrentOperation);
    }

    [Fact]
    public void Rebase_WithMergeCommit_Returns400_AndKeepsHead()
    {
        var baseSha = Head();
        var main = Branch();
        _controller.CreateBranch(_repo, "side");
        _controller.Checkout(_repo, "side");
        CommitFile("side.txt", "s", "Side");
        _controller.Checkout(_repo, main);
        CommitFile("main.txt", "m", "Main");
        _controller.Merge(new MergeRequest(_repo, "side", "Test", "t@test.com"));
        var head = Head();

        Assert.Equal(400, StatusOf(_controller.StartRebase(_repo, baseSha)));
        List<string> range;
        using (var repo = new Repository(_repo))
            range = repo.Commits.Take(3).Select(c => c.Sha).ToList();
        Assert.Equal(400, StatusOf(Rebase(baseSha, range.Select(s => new RebaseInstruction("pick", s, null)).ToArray())));
        Assert.Equal(head, Head());
    }

    [Fact]
    public void Rebase_RewordAndSquash_KeepOriginalAuthor()
    {
        var baseSha = Head();
        var a = CommitFile("a.txt", "a", "A", "Alice");
        var b = CommitFile("b.txt", "b", "B", "Bob");

        Assert.Equal(200, StatusOf(Rebase(baseSha, new("fixup", b, null), new("reword", a, "Reworded"))));

        using var repo = new Repository(_repo);
        Assert.Equal("Alice", repo.Head.Tip.Author.Name);
        Assert.Equal("Rebaser", repo.Head.Tip.Committer.Name);
    }

    [Fact]
    public void Amend_KeepsOriginalAuthor()
    {
        CommitFile("a.txt", "a", "A", "Alice");

        _controller.Commit(new CommitRequest(_repo, "Amended", "Me", "me@test.com", Amend: true));

        using var repo = new Repository(_repo);
        Assert.Equal("Alice", repo.Head.Tip.Author.Name);
        Assert.Equal("Me", repo.Head.Tip.Committer.Name);
    }

    private GitFileHunks Hunks(string file) =>
        Assert.IsType<GitFileHunks>(Assert.IsType<OkObjectResult>(_controller.GetHunks(_repo, file)).Value);

    [Fact]
    public void DiscardHunk_WithStaleId_Returns409_AndLeavesFile()
    {
        var path = Path.Combine(_repo, "test.txt");
        File.WriteAllText(path, "first edit\n");
        var id = Hunks("test.txt").Hunks[0].Id;
        File.WriteAllText(path, "second edit\n");

        var result = _controller.DiscardHunk(new HunkActionRequest(_repo, "test.txt", 0, id));

        Assert.Equal(409, StatusOf(result));
        Assert.Equal("second edit\n", File.ReadAllText(path));
        Assert.IsType<OkResult>(_controller.DiscardHunk(new HunkActionRequest(_repo, "test.txt", 0, Hunks("test.txt").Hunks[0].Id)));
        Assert.Equal("content\n", File.ReadAllText(path));
    }

    [Fact]
    public void HunkOperations_OnNonUtf8File_AreRefused()
    {
        CommitFile("latin1.txt", "plain\n", "Add");
        byte[] latin1 = [0x63, 0x61, 0x66, 0xE9, 0x0A];
        File.WriteAllBytes(Path.Combine(_repo, "latin1.txt"), latin1);

        Assert.Equal(400, StatusOf(_controller.StageHunk(new HunkActionRequest(_repo, "latin1.txt", 0))));
        Assert.Equal(400, StatusOf(_controller.DiscardHunk(new HunkActionRequest(_repo, "latin1.txt", 0))));
        Assert.Equal(latin1, File.ReadAllBytes(Path.Combine(_repo, "latin1.txt")));
    }

    [Theory]
    [InlineData("https://github.com/o/r.git", null, true)]
    [InlineData("https://GitHub.com/o/r.git", null, true)]
    [InlineData("http://github.com/o/r.git", null, false)]
    [InlineData("https://github.com.evil.test/o/r.git", null, false)]
    [InlineData("https://github.com@evil.test/o/r.git", null, false)]
    [InlineData("https://git.corp.test/r.git", null, false)]
    [InlineData("https://git.corp.test/r.git", "git.corp.test", true)]
    [InlineData("https://github.com/o/r.git", "git.corp.test", false)]
    public void Token_IsOnlyAllowedForExpectedHttpsHost(string url, string? tokenHost, bool allowed)
    {
        Assert.Equal(allowed, GitCredentials.IsTokenAllowed(url, tokenHost));
    }

    /// <summary>Adds a bare remote under a non-"origin" name and tracks it.</summary>
    private string AddRemote(string name = "upstream")
    {
        var bare = Path.Combine(_root, name + ".git");
        Repository.Init(bare, isBare: true);
        using (var repo = new Repository(_repo)) repo.Network.Remotes.Add(name, bare);
        return bare;
    }

    private IActionResult Push(bool setUpstream = false) =>
        _controller.Push(new PushRequest(_repo, false, false, setUpstream, null, null));

    [Fact]
    public void PushAndFetch_UseTheTrackedRemote()
    {
        AddRemote("origin");
        var upstream = AddRemote();
        using (var repo = new Repository(_repo))
        {
            repo.Branches.Update(repo.Head, b => b.Remote = "upstream", b => b.UpstreamBranch = repo.Head.CanonicalName);
        }

        Assert.IsType<OkResult>(Push());
        Assert.IsType<OkResult>(_controller.Fetch(new FetchRequest(_repo, null, null)));

        using var remote = new Repository(upstream);
        Assert.Equal(Head(), remote.Branches[Branch()].Tip.Sha);
        using var origin = new Repository(Path.Combine(_root, "origin.git"));
        Assert.Empty(origin.Branches);
    }

    [Fact]
    public void Push_RejectedRef_Returns409()
    {
        var upstream = AddRemote();
        Assert.IsType<OkResult>(Push(setUpstream: true));
        // The remote already has "topic", so it cannot also hold "topic/x".
        using (var remote = new Repository(upstream)) remote.Branches.Add("topic", remote.Branches.First().Tip);
        _controller.CreateBranch(_repo, "topic/x");
        _controller.Checkout(_repo, "topic/x");

        var result = Push(setUpstream: true);

        Assert.Equal(409, StatusOf(result));
    }

    [Fact]
    public void Checkout_RemoteBranch_CreatesTrackingBranch()
    {
        AddRemote();
        Push(setUpstream: true);
        var main = Branch();
        _controller.CreateBranch(_repo, "feature");
        _controller.Checkout(_repo, "feature");
        Push(setUpstream: true);
        _controller.Checkout(_repo, main);
        _controller.DeleteBranch(_repo, "feature");

        Assert.IsType<OkResult>(_controller.Checkout(_repo, "upstream/feature"));

        using var repo = new Repository(_repo);
        Assert.Equal("feature", repo.Head.FriendlyName);
        Assert.Equal("upstream/feature", repo.Head.TrackedBranch.FriendlyName);
    }

    [Fact]
    public void PopStash_WithConflict_Returns409_AndKeepsStash()
    {
        File.WriteAllText(Path.Combine(_repo, "test.txt"), "stashed\n");
        _controller.PushStash(new StashRequest(_repo, "wip"));
        CommitFile("test.txt", "committed\n", "Conflicting");

        var result = _controller.PopStash(_repo, 0);

        Assert.Equal(409, StatusOf(result));
        using var repo = new Repository(_repo);
        Assert.Single(repo.Stashes);
    }

    [Fact]
    public void PopStash_OverUncommittedChanges_Returns409_AndKeepsBoth()
    {
        var path = Path.Combine(_repo, "test.txt");
        File.WriteAllText(path, "stashed\n");
        _controller.PushStash(new StashRequest(_repo, "wip"));
        File.WriteAllText(path, "local\n");

        Assert.Equal(409, StatusOf(_controller.PopStash(_repo, 0)));
        Assert.Equal("local\n", File.ReadAllText(path));
        using var repo = new Repository(_repo);
        Assert.Single(repo.Stashes);
    }

    private OperationState Operation() =>
        Assert.IsType<OperationState>(Assert.IsType<OkObjectResult>(_controller.GetOperation(_repo)).Value);

    [Theory]
    [InlineData("merge")]
    [InlineData("cherry-pick")]
    public void ConflictingOperation_IsReported_AndCanBeAborted(string kind)
    {
        Diverge();
        var head = Head();
        string theirs;
        using (var repo = new Repository(_repo)) theirs = repo.Branches["other"].Tip.Sha;

        var result = kind == "merge"
            ? _controller.Merge(new MergeRequest(_repo, "other", "Test", "t@test.com"))
            : _controller.CherryPick(new CherryPickRequest(_repo, theirs, "Test", "t@test.com"));

        Assert.Equal(409, StatusOf(result));
        Assert.Equal(kind, Operation().State);
        Assert.Equal(["test.txt"], Operation().Conflicts);

        Assert.Equal(200, StatusOf(_controller.AbortOperation(_repo)));
        Assert.Equal("none", Operation().State);
        Assert.Empty(Operation().Conflicts);
        Assert.Equal(head, Head());
        Assert.Equal("ours\n", File.ReadAllText(Path.Combine(_repo, "test.txt")));
    }

    [Theory]
    [InlineData("merge", 2, "Me")]
    [InlineData("cherry-pick", 1, "Other")]
    public void CommitAfterResolving_FinishesTheOperation(string kind, int parents, string author)
    {
        Diverge();
        string theirs;
        using (var repo = new Repository(_repo)) theirs = repo.Branches["other"].Tip.Sha;
        if (kind == "merge") _controller.Merge(new MergeRequest(_repo, "other", "Test", "t@test.com"));
        else _controller.CherryPick(new CherryPickRequest(_repo, theirs, "Test", "t@test.com"));

        File.WriteAllText(Path.Combine(_repo, "test.txt"), "resolved\n");
        _controller.Stage(_repo, "test.txt");
        Assert.IsType<OkResult>(_controller.Commit(new CommitRequest(_repo, "Resolved", "Me", "me@test.com")));

        using var check = new Repository(_repo);
        Assert.Equal(parents, check.Head.Tip.Parents.Count());
        Assert.Equal(author, check.Head.Tip.Author.Name);
        Assert.Equal("none", Operation().State);
    }
}
