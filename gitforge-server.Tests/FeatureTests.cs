using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using GitForge.Server;
using GitForge.Server.Controllers;
using GitForge.Server.Models;
using LibGit2Sharp;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;

namespace gitforge_server.Tests;

public class FeatureTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "gitforge-features-" + Guid.NewGuid().ToString("N"));
    private readonly string _repo;
    private readonly RepositoryController _controller = new();

    public FeatureTests()
    {
        _repo = Path.Combine(_root, "repo");
        Directory.CreateDirectory(_repo);
        Git("init", "-q", "-b", "main");
        Git("config", "user.name", "Test");
        Git("config", "user.email", "test@example.com");
        Git("config", "commit.gpgsign", "false");
        Git("config", "tag.gpgsign", "false");
        Git("config", "core.autocrlf", "false");
    }

    public void Dispose()
    {
        foreach (var file in Directory.EnumerateFiles(_root, "*", SearchOption.AllDirectories))
            File.SetAttributes(file, FileAttributes.Normal);
        Directory.Delete(_root, recursive: true);
    }

    private string Git(params string[] arguments)
    {
        var result = GitCli.Run(_repo, arguments);
        Assert.True(result.Ok, $"git {string.Join(' ', arguments)}: {result.Message}");
        return result.StdOut.Trim();
    }

    private void Write(string name, string content) => File.WriteAllText(Path.Combine(_repo, name), content);

    private string Read(string name) => File.ReadAllText(Path.Combine(_repo, name));

    private void CommitFile(string name, string content, string message)
    {
        Write(name, content);
        Git("add", "--", name);
        Git("commit", "-qm", message);
    }

    private static int Status(IActionResult result) => result switch
    {
        ObjectResult o => o.StatusCode ?? 200,
        StatusCodeResult s => s.StatusCode,
        _ => throw new InvalidOperationException(result.GetType().Name)
    };

    private static void AssertOk(IActionResult result) =>
        Assert.True(Status(result) == 200, $"{Status(result)}: {(result as ObjectResult)?.Value}");

    private GitDiffHunk Hunk(string file, bool staged = false) =>
        Assert.IsType<GitFileHunks>(Assert.IsType<OkObjectResult>(_controller.GetHunks(_repo, file, staged)).Value).Hunks[0];

    private LineActionRequest Lines(string file, GitDiffHunk hunk, params string[] wanted) => new(
        _repo, file, hunk.Index, hunk.Id,
        hunk.Lines.Select((l, i) => (Text: l.Origin + l.Content, i)).Where(x => wanted.Contains(x.Text)).Select(x => x.i).ToList());

    private string Staged(string file) => GitCli.Run(_repo, ["show", $":{file}"]).StdOut;

    // --- Line staging ---

    [Fact]
    public void Lines_StageUnstageAndDiscardOnlyTheSelection()
    {
        CommitFile("f.txt", "a\nb\nc\n", "base");
        Write("f.txt", "a\nB\nc\nd\ne\n");

        AssertOk(_controller.StageLines(Lines("f.txt", Hunk("f.txt"), "+d")));
        Assert.Equal("a\nb\nc\nd\n", Staged("f.txt"));
        Assert.Equal("a\nB\nc\nd\ne\n", Read("f.txt"));

        AssertOk(_controller.DiscardLines(Lines("f.txt", Hunk("f.txt"), "+e")));
        Assert.Equal("a\nB\nc\nd\n", Read("f.txt"));

        AssertOk(_controller.StageLines(Lines("f.txt", Hunk("f.txt"), "-b", "+B")));
        AssertOk(_controller.UnstageLines(Lines("f.txt", Hunk("f.txt", staged: true), "+d")));
        Assert.Equal("a\nB\nc\n", Staged("f.txt"));
    }

    [Theory]
    [InlineData("a\nb", "a\nb\nc\n", "+c", "a\nb\nc\n")]
    [InlineData("a\nb", "a\nb\nc", "+c", "a\nb\nc")]
    [InlineData("a\nb\n", "a\n", "-b", "a\n")]
    public void Lines_StageHandlesTheEndOfFile(string before, string after, string line, string expected)
    {
        CommitFile("f.txt", before, "base");
        Write("f.txt", after);

        AssertOk(_controller.StageLines(Lines("f.txt", Hunk("f.txt"), line)));

        Assert.Equal(expected, Staged("f.txt"));
    }

    [Theory]
    [InlineData("a\nb", "a\nB\nc\n", "+c", "a\nB\n")]
    [InlineData("a\n", "a\nb", "+b", "a\n")]
    public void Lines_DiscardHandlesTheEndOfFile(string before, string after, string line, string expected)
    {
        CommitFile("f.txt", before, "base");
        Write("f.txt", after);

        AssertOk(_controller.DiscardLines(Lines("f.txt", Hunk("f.txt"), line)));

        Assert.Equal(expected, Read("f.txt"));
    }

    [Fact]
    public void Lines_WorkOnNewAndDeletedFiles()
    {
        CommitFile("gone.txt", "x\ny\n", "base");
        Write("new.txt", "1\n2\n3\n");

        AssertOk(_controller.StageLines(Lines("new.txt", Hunk("new.txt"), "+2")));
        Assert.Equal("2\n", Staged("new.txt"));

        Git("add", "new.txt");
        AssertOk(_controller.UnstageLines(Lines("new.txt", Hunk("new.txt", staged: true), "+1")));
        Assert.Equal("2\n3\n", Staged("new.txt"));

        File.Delete(Path.Combine(_repo, "gone.txt"));
        AssertOk(_controller.StageLines(Lines("gone.txt", Hunk("gone.txt"), "-x")));
        Assert.Equal("y\n", Staged("gone.txt"));
    }

    [Fact]
    public void Lines_RejectStaleHunkAndEmptySelection()
    {
        CommitFile("f.txt", "a\n", "base");
        Write("f.txt", "a\nb\n");
        var hunk = Hunk("f.txt");

        Assert.Equal(400, Status(_controller.StageLines(new(_repo, "f.txt", 0, hunk.Id, [0]))));
        Write("f.txt", "a\nchanged\n");
        Assert.Equal(409, Status(_controller.StageLines(Lines("f.txt", hunk, "+b"))));
    }

    // --- Log ---

    [Fact]
    public void LogPage_PagesThroughHistory()
    {
        for (var i = 1; i <= 5; i++) CommitFile("f.txt", $"{i}\n", $"c{i}");

        GitLogPage Page(int skip) => Assert.IsType<GitLogPage>(
            Assert.IsType<OkObjectResult>(_controller.GetLogPage(_repo, skip, 2)).Value);

        Assert.Equal(["c5", "c4"], Page(0).Commits.Select(c => c.Message));
        Assert.True(Page(0).HasMore);
        Assert.Equal(["c1"], Page(4).Commits.Select(c => c.Message));
        Assert.False(Page(4).HasMore);
        Assert.Equal("N", Page(0).Commits[0].Signature);
        Assert.Equal(400, Status(_controller.GetLogPage(_repo, -1, 2)));
    }

    // --- Signing (SSH keys; gpg may not be installed) ---

    private void EnableSshSigning()
    {
        var key = Path.Combine(_root, "signing");
        var generated = GitCli.RunProcess("ssh-keygen", _root, ["-q", "-t", "ed25519", "-N", "", "-C", "t", "-f", key]);
        Assert.True(generated.Ok, generated.Message);
        var allowed = Path.Combine(_root, "allowed_signers");
        File.WriteAllText(allowed, "test@example.com " + File.ReadAllText(key + ".pub"));

        Git("config", "gpg.format", "ssh");
        Git("config", "user.signingkey", key);
        Git("config", "gpg.ssh.allowedSignersFile", allowed);
        Git("config", "commit.gpgsign", "true");
    }

    private string SignatureOf(string rev) => Git("log", "-1", "--format=%G?", rev);

    [Fact]
    public void Commit_IsSignedWhenConfigured_AndAmendKeepsTheAuthor()
    {
        EnableSshSigning();
        Write("f.txt", "1\n");
        Git("add", "f.txt");

        AssertOk(_controller.Commit(new CommitRequest(_repo, "# not a comment\nbody", "Ann", "ann@example.com")));
        AssertOk(_controller.Commit(new CommitRequest(_repo, "amended", "Bob", "bob@example.com", Amend: true)));

        Assert.Equal("G", SignatureOf("HEAD"));
        Assert.Equal("Ann|Bob", Git("log", "-1", "--format=%an|%cn"));
        var page = Assert.IsType<GitLogPage>(Assert.IsType<OkObjectResult>(_controller.GetLogPage(_repo)).Value);
        Assert.Equal("G", page.Commits[0].Signature);
    }

    [Fact]
    public void Commit_SignFalseOverridesTheConfig()
    {
        EnableSshSigning();
        Write("f.txt", "1\n");
        Git("add", "f.txt");

        AssertOk(_controller.Commit(new CommitRequest(_repo, "plain", "Ann", "ann@example.com", Sign: false)));

        Assert.Equal("N", SignatureOf("HEAD"));
    }

    [Fact]
    public void MergeCherryPickAndRebase_AreSigned()
    {
        CommitFile("base.txt", "base\n", "base");
        Git("checkout", "-qb", "side");
        CommitFile("side.txt", "side\n", "side");
        CommitFile("pick.txt", "pick\n", "pick");
        var pick = Git("rev-parse", "HEAD");
        Git("checkout", "-q", "main");
        CommitFile("main.txt", "main\n", "main");
        EnableSshSigning();

        AssertOk(_controller.CherryPick(new CherryPickRequest(_repo, pick, "Ann", "ann@example.com")));
        Assert.Equal("G", SignatureOf("HEAD"));
        Assert.Equal("Test", Git("log", "-1", "--format=%an"));

        AssertOk(_controller.Merge(new MergeRequest(_repo, "side", "Ann", "ann@example.com")));
        Assert.Equal("G", SignatureOf("HEAD"));

        CommitFile("a.txt", "a\n", "one");
        var baseSha = Git("rev-parse", "HEAD~1");
        var tip = Git("rev-parse", "HEAD");
        AssertOk(_controller.ContinueRebase(new RebaseContinueRequest(
            _repo, baseSha, [new("reword", tip, "reworded")], "Ann", "ann@example.com")));
        Assert.Equal("G", SignatureOf("HEAD"));
        Assert.Equal("reworded|Test", Git("log", "-1", "--format=%s|%an"));
    }

    // --- Git Flow ---

    private void Branch(string name, string from, string file)
    {
        Git("checkout", "-qb", name, from);
        CommitFile(file, name + "\n", name);
        Git("checkout", "-q", "develop");
    }

    private IActionResult Finish(string type, string name) =>
        new GitFlowController().Finish(new(_repo, type, name, null, false, "Ann", "ann@example.com"));

    [Fact]
    public void GitFlow_FinishesFeatureReleaseAndHotfix()
    {
        CommitFile("base.txt", "base\n", "base");
        Git("branch", "develop");
        Git("checkout", "-q", "develop");
        Branch("feature/login", "develop", "login.txt");
        AssertOk(Finish("feature", "login"));
        Assert.Equal(3, Git("rev-list", "--parents", "-1", "develop").Split(' ').Length);

        Branch("release/1.0", "develop", "version.txt");
        AssertOk(Finish("release", "1.0"));
        Branch("hotfix/1.0.1", "main", "fix.txt");
        AssertOk(Finish("hotfix", "1.0.1"));

        Assert.Equal("1.0\n1.0.1", Git("tag", "--list"));
        Assert.Equal("tag", Git("cat-file", "-t", "1.0"));
        Assert.Equal("* develop\n  main", Git("branch", "--list"));
        Git("cat-file", "-e", "main:version.txt");
        Git("cat-file", "-e", "develop:fix.txt");
    }

    [Fact]
    public void GitFlow_ConflictIsRecoverableByFinishingAgain()
    {
        CommitFile("f.txt", "base\n", "base");
        Git("branch", "develop");
        Git("checkout", "-qb", "release/2.0", "develop");
        CommitFile("f.txt", "release\n", "release");
        Git("checkout", "-q", "develop");
        CommitFile("f.txt", "develop\n", "develop");

        Assert.Equal(409, Status(Finish("release", "2.0")));
        Assert.Equal("2.0", Git("tag", "--list"));
        Assert.Equal(409, Status(Finish("release", "2.0")));

        Write("f.txt", "resolved\n");
        Git("add", "f.txt");
        Git("commit", "--no-edit", "-q");
        AssertOk(Finish("release", "2.0"));
        Assert.Empty(Git("branch", "--list", "release/*"));
    }

    [Fact]
    public void GitFlow_ValidatesInput()
    {
        CommitFile("f.txt", "base\n", "base");
        Assert.Equal(400, Status(Finish("epic", "x")));
        Assert.Equal(400, Status(Finish("feature", "bad name")));
        Assert.Equal(404, Status(Finish("feature", "missing")));
    }

    // --- Git LFS ---

    private static bool HasLfs => GitCli.Run(Path.GetTempPath(), ["lfs", "version"]).Ok;

    [Fact]
    public void Lfs_ServerOperationsRunTheFilters()
    {
        if (!HasLfs) return;
        var lfs = new LfsController();
        AssertOk(lfs.Track(new(_repo, "*.bin")));
        Git("add", ".gitattributes");
        Git("commit", "-qm", "attributes");
        Write("data.bin", "version one\n");

        AssertOk(_controller.Stage(_repo, "data.bin"));
        Assert.StartsWith("version https://git-lfs", Staged("data.bin"));
        AssertOk(_controller.Commit(new CommitRequest(_repo, "binary", "Ann", "ann@example.com")));

        var status = Assert.IsType<GitRepoStatus>(Assert.IsType<OkObjectResult>(_controller.GetStatus(_repo)).Value);
        Assert.Empty(status.Files);
        AssertOk(_controller.Checkout(_repo, "main"));

        AssertOk(_controller.CreateBranch(_repo, "other"));
        AssertOk(_controller.Checkout(_repo, "other"));
        Write("data.bin", "version two\n");
        Git("commit", "-qam", "two");
        AssertOk(_controller.Checkout(_repo, "main"));
        Assert.Equal("version one\n", Read("data.bin"));
        AssertOk(_controller.Merge(new MergeRequest(_repo, "other", "Ann", "ann@example.com")));
        Assert.Equal("version two\n", Read("data.bin"));

        Write("data.bin", "version three\n");
        var diff = Assert.IsType<GitFileDiff>(Assert.IsType<OkObjectResult>(_controller.GetDiff(_repo, "data.bin")).Value);
        Assert.Equal("version two\n", diff.OriginalContent);
        Assert.True(Assert.IsType<GitFileHunks>(
            Assert.IsType<OkObjectResult>(_controller.GetHunks(_repo, "data.bin")).Value).IsBinary);

        var state = Assert.IsType<LfsStatus>(Assert.IsType<OkObjectResult>(lfs.Status(_repo)).Value);
        Assert.True(state.Installed && state.Used);
        Assert.Equal(["*.bin"], state.Patterns);
        Assert.Equal([new LfsFile("data.bin", true)], state.Files);
    }

    // --- SSH transport ---

    [Fact]
    public void SshRemote_PushFetchAndPullThroughTheCli()
    {
        if (OperatingSystem.IsWindows()) return;
        var bare = Path.Combine(_root, "origin.git");
        Directory.CreateDirectory(bare);
        Assert.True(GitCli.Run(bare, ["init", "-q", "--bare", "-b", "main"]).Ok);

        // Stands in for ssh: runs the requested git command locally.
        var ssh = Path.Combine(_root, "fake-ssh.sh");
        File.WriteAllText(ssh, "#!/bin/sh\nfor last; do :; done\nexec sh -c \"$last\"\n");
        File.SetUnixFileMode(ssh, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        Git("config", "core.sshCommand", ssh);
        Git("config", "ssh.variant", "simple");
        CommitFile("f.txt", "1\n", "one");
        Git("remote", "add", "origin", $"git@example.invalid:{bare}");

        var push = new PushRequest(_repo, false, false, true, null, null);
        AssertOk(_controller.Push(push));
        AssertOk(_controller.Fetch(new FetchRequest(_repo, null, null)));

        CommitFile("f.txt", "2\n", "two");
        AssertOk(_controller.Push(push));
        Git("reset", "-q", "--hard", "HEAD~1");
        AssertOk(_controller.Pull(new PullRequest(_repo, "Ann", "ann@example.com", "ff-only", null, null)));
        Assert.Equal("2\n", Read("f.txt"));

        CommitFile("f.txt", "3\n", "three");
        AssertOk(_controller.Push(push));
        Git("reset", "-q", "--hard", "HEAD~1");
        CommitFile("g.txt", "g\n", "diverged");
        Assert.Equal(409, Status(_controller.Push(push)));
        AssertOk(_controller.Push(push with { ForceWithLease = true }));
    }

    // --- HTTP: SSH keys and GitHub sign-in ---

    private sealed class FakeGitHub : HttpMessageHandler
    {
        public Queue<string> Responses { get; } = new();

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(Responses.Dequeue(), Encoding.UTF8, "application/json")
            });
    }

    private WebApplicationFactory<Program> Host(FakeGitHub github, Dictionary<string, string> settings) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseSetting("GITFORGE_TOKEN", "");
            foreach (var (key, value) in settings) builder.UseSetting(key, value);
            builder.ConfigureServices(services =>
                services.AddHttpClient("github").ConfigurePrimaryHttpMessageHandler(() => github));
        });

    [Fact]
    public async Task Ssh_GeneratesWithoutOverwritingAndNeverReturnsThePrivateKey()
    {
        var directory = Path.Combine(_root, "ssh");
        using var host = Host(new FakeGitHub(), new() { ["GitForge:SshDirectory"] = directory });
        var client = host.CreateClient();
        client.BaseAddress = new Uri("http://localhost");

        var created = await client.PostAsJsonAsync("/api/ssh/keys", new { name = "id_test", comment = "me@host" });
        var body = await created.Content.ReadAsStringAsync();
        Assert.Equal(HttpStatusCode.OK, created.StatusCode);
        Assert.Contains("ssh-ed25519 ", body);
        Assert.DoesNotContain("PRIVATE", body);
        var privateKey = File.ReadAllText(Path.Combine(directory, "id_test"));

        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsJsonAsync("/api/ssh/keys", new { name = "id_test" })).StatusCode);
        Assert.Equal(privateKey, File.ReadAllText(Path.Combine(directory, "id_test")));
        foreach (var name in new[] { "../x", "-x", "x.pub", "config" })
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync("/api/ssh/keys", new { name })).StatusCode);

        var list = await client.GetFromJsonAsync<List<SshKey>>("/api/ssh/keys");
        Assert.Equal("id_test", Assert.Single(list!).Name);
    }

    [Fact]
    public async Task GitHub_DeviceFlowStoresTheTokenInTheCredentialHelper()
    {
        if (OperatingSystem.IsWindows()) return;
        // An isolated git configuration, so the real keychain is never touched.
        var store = Path.Combine(_root, "credentials");
        var config = Path.Combine(_root, "gitconfig");
        File.WriteAllText(config, $"[credential]\n\thelper = store --file={store}\n");

        var github = new FakeGitHub();
        using var host = Host(github, new()
        {
            ["GitForge:GitEnvironment:GIT_CONFIG_GLOBAL"] = config,
            ["GitForge:GitEnvironment:GIT_CONFIG_NOSYSTEM"] = "1",
            ["GitHub:OAuthClientId"] = ""
        });
        var client = host.CreateClient();
        client.BaseAddress = new Uri("http://localhost");

        Assert.Equal(HttpStatusCode.BadRequest,
            (await client.PostAsJsonAsync("/api/auth/github/device/start", new { })).StatusCode);

        github.Responses.Enqueue("""{"device_code":"secret-device","user_code":"AB-12","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}""");
        var start = await (await client.PostAsJsonAsync("/api/auth/github/device/start", new { clientId = "client" }))
            .Content.ReadAsStringAsync();
        Assert.DoesNotContain("secret-device", start);
        var flowId = JsonDocument.Parse(start).RootElement.GetProperty("flowId").GetString();

        async Task<string> Poll() => await (await client.PostAsJsonAsync("/api/auth/github/device/poll", new { flowId }))
            .Content.ReadAsStringAsync();

        github.Responses.Enqueue("""{"error":"slow_down"}""");
        Assert.Contains("\"interval\":10", await Poll());

        github.Responses.Enqueue("""{"access_token":"gho_test"}""");
        github.Responses.Enqueue("""{"login":"octocat"}""");
        var authorized = await Poll();
        Assert.Contains("authorized", authorized);
        Assert.DoesNotContain("gho_test", authorized);
        Assert.Contains("gho_test", File.ReadAllText(store));

        var status = await client.GetFromJsonAsync<GitHubAuthStatus>("/api/auth/github/status");
        Assert.Equal("octocat", status!.Username);

        await client.PostAsync("/api/auth/github/logout", null);
        Assert.DoesNotContain("gho_test", File.ReadAllText(store));
    }
}
