using System.Net;
using System.Net.Http.Json;
using GitForge.Server.Models;
using LibGit2Sharp;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;

namespace GitForge.Server.Tests;

public class ApiSecurityTests : IDisposable
{
    private const string Token = "test-token";
    private readonly string _root;
    private readonly string _repo;
    private readonly WebApplicationFactory<Program> _factory;

    public ApiSecurityTests()
    {
        _root = Path.Combine(Path.GetTempPath(), Path.GetRandomFileName());
        _repo = Path.Combine(_root, "repo");
        Directory.CreateDirectory(Path.Combine(_repo, "sub"));
        File.WriteAllText(Path.Combine(_root, "outside.txt"), "secret\n");
        Repository.Init(_repo);
        using var repo = new Repository(_repo);
        File.WriteAllText(Path.Combine(_repo, "sub", "in.txt"), "inside\n");
        Commands.Stage(repo, "sub/in.txt");
        var signature = new Signature("Test", "test@test.com", DateTimeOffset.Now);
        repo.Commit("Initial commit", signature, signature);

        _factory = new WebApplicationFactory<Program>()
            .WithWebHostBuilder(b => b.UseSetting("GITFORGE_TOKEN", Token));
    }

    public void Dispose()
    {
        _factory.Dispose();
        // Never walk into links: "dirlink" points at a parent of the repository, which
        // Windows follows forever. Hidden files (.git) still have to be included.
        var withoutLinks = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint };
        foreach (var file in Directory.EnumerateFiles(_repo, "*", withoutLinks))
        {
            File.SetAttributes(file, FileAttributes.Normal);
        }
        Directory.Delete(_root, true);
    }

    private string Url(string route, string extra = "") =>
        $"/api/repository/{route}?repoPath={Uri.EscapeDataString(_repo)}{extra}";

    private async Task<HttpResponseMessage> Send(HttpMethod method, string url, string? token = Token, string? origin = null, string? host = null)
    {
        using var request = new HttpRequestMessage(method, url);
        if (token != null) request.Headers.Add("X-GitForge-Token", token);
        if (origin != null) request.Headers.Add("Origin", origin);
        if (host != null) request.Headers.Host = host;
        return await _factory.CreateClient().SendAsync(request);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("wrong")]
    public async Task Request_WithoutValidToken_IsUnauthorized(string? token)
    {
        var response = await Send(HttpMethod.Get, Url("status"), token);
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Theory]
    [InlineData("http://localhost:3000")]
    [InlineData("app://-")]
    public async Task Request_FromRendererOrigin_IsAllowedWithCorsHeader(string origin)
    {
        var response = await Send(HttpMethod.Get, Url("status"), origin: origin);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(origin, Assert.Single(response.Headers.GetValues("Access-Control-Allow-Origin")));
    }

    [Theory]
    [InlineData("https://example.com")]
    [InlineData("null")]
    public async Task SimplePost_FromForeignOrigin_IsForbiddenAndHasNoEffect(string origin)
    {
        var response = await Send(HttpMethod.Post, Url("branch/create", "&branchName=evil"), origin: origin);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.False(response.Headers.Contains("Access-Control-Allow-Origin"));
        using var repo = new Repository(_repo);
        Assert.Null(repo.Branches["evil"]);
    }

    [Fact]
    public async Task Preflight_FromRendererOrigin_PassesWithoutToken()
    {
        using var request = new HttpRequestMessage(HttpMethod.Options, Url("status"));
        request.Headers.Add("Origin", "app://-");
        request.Headers.Add("Access-Control-Request-Method", "GET");
        request.Headers.Add("Access-Control-Request-Headers", "x-gitforge-token");

        var response = await _factory.CreateClient().SendAsync(request);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.True(response.Headers.Contains("Access-Control-Allow-Headers"));
    }

    [Fact]
    public async Task Request_WithForeignHost_IsRejected()
    {
        var response = await Send(HttpMethod.Get, Url("status"), host: "attacker.example:5030");
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task CreateBranch_WithoutFromCommit_Succeeds()
    {
        var response = await Send(HttpMethod.Post, Url("branch/create", "&branchName=feat"));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var repo = new Repository(_repo);
        Assert.NotNull(repo.Branches["feat"]);
    }

    [Fact]
    public async Task Diff_InsideRepository_ReturnsContent()
    {
        var response = await Send(HttpMethod.Get, Url("diff", "&filePath=sub/in.txt"));

        var diff = await response.Content.ReadFromJsonAsync<GitFileDiff>();
        Assert.Equal("inside\n", diff!.ModifiedContent);
    }

    [Theory]
    [InlineData("../outside.txt")]
    [InlineData("sub/../../outside.txt")]
    [InlineData("ABSOLUTE")]
    [InlineData("filelink")]
    [InlineData("dirlink/outside.txt")]
    public async Task PathsOutsideRepository_AreRefused(string filePath)
    {
        var outside = Path.Combine(_root, "outside.txt");
        if (filePath == "ABSOLUTE") filePath = outside;
        if (filePath == "filelink") File.CreateSymbolicLink(Path.Combine(_repo, "filelink"), outside);
        if (filePath.StartsWith("dirlink")) Directory.CreateSymbolicLink(Path.Combine(_repo, "dirlink"), _root);
        var query = $"&filePath={Uri.EscapeDataString(filePath)}";

        foreach (var route in new[] { "diff", "diff/hunks" })
        {
            var response = await Send(HttpMethod.Get, Url(route, query));
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            Assert.DoesNotContain("secret", await response.Content.ReadAsStringAsync());
        }

        foreach (var route in new[] { "hunk/stage", "hunk/unstage", "hunk/discard" })
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/repository/{route}")
            {
                Content = JsonContent.Create(new HunkActionRequest(_repo, filePath, 0))
            };
            request.Headers.Add("X-GitForge-Token", Token);
            var response = await _factory.CreateClient().SendAsync(request);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        }
        Assert.Equal("secret\n", File.ReadAllText(outside));
    }
}
