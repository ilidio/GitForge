using System.Text.Json;
using LibGit2Sharp;
using Microsoft.AspNetCore.Mvc;
using GitForge.Server.Models;

namespace GitForge.Server.Controllers;

[ApiController]
[Route("api/lfs")]
public class LfsController : ControllerBase
{
    private const string NotInstalled = "Git LFS is not installed. Install git-lfs and try again.";

    private static bool Installed(string repoPath) => GitCli.Run(repoPath, ["lfs", "version"]).Ok;

    [HttpGet("status")]
    public IActionResult Status([FromQuery] string repoPath) => InRepository(repoPath, repo =>
    {
        var used = GitLfs.IsUsed(repo);
        var installed = Installed(repoPath);
        var patterns = new List<string>();
        var files = new List<LfsFile>();

        var attributes = Path.Combine(repo.Info.WorkingDirectory, ".gitattributes");
        if (System.IO.File.Exists(attributes))
        {
            patterns = System.IO.File.ReadAllLines(attributes)
                .Where(line => line.Contains("filter=lfs") && !line.StartsWith('#'))
                .Select(line => line.Split(' ', '\t')[0].Replace("[[:space:]]", " "))
                .ToList();
        }
        if (used && installed)
        {
            var listing = GitCli.Run(repoPath, ["lfs", "ls-files", "--json"]);
            using var json = JsonDocument.Parse(listing.StdOut);
            if (json.RootElement.TryGetProperty("files", out var entries) && entries.ValueKind == JsonValueKind.Array)
            {
                files = entries.EnumerateArray()
                    .Select(e => new LfsFile(e.GetProperty("name").GetString()!, e.GetProperty("downloaded").GetBoolean()))
                    .ToList();
            }
        }
        return Ok(new LfsStatus(installed, used, patterns, files));
    });

    [HttpPost("track")]
    public IActionResult Track([FromBody] LfsTrackRequest request) => InRepository(request.RepoPath, repo =>
    {
        if (string.IsNullOrWhiteSpace(request.Pattern) || request.Pattern.Contains('\n'))
            return BadRequest("Invalid pattern.");
        if (!Installed(request.RepoPath)) return StatusCode(409, NotInstalled);

        // Makes sure the filters and the pre-push hook exist for this repository.
        var install = GitCli.Run(request.RepoPath, ["lfs", "install", "--local"]);
        if (!install.Ok) return StatusCode(500, install.Message);

        var track = GitCli.Run(request.RepoPath, ["lfs", "track", "--", request.Pattern]);
        return track.Ok ? Ok() : StatusCode(500, track.Message);
    });

    [HttpPost("pull")]
    public IActionResult Pull([FromQuery] string repoPath) => InRepository(repoPath, repo =>
    {
        if (!Installed(repoPath)) return StatusCode(409, NotInstalled);

        var environment = new Dictionary<string, string>();
        if (repo.Config.Get<string>("core.sshCommand") == null
            && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("GIT_SSH_COMMAND")))
            environment["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes";

        var result = GitCli.Run(repoPath, ["lfs", "pull"], environment);
        return result.Ok ? Ok() : StatusCode(500, result.Message);
    });

    private IActionResult InRepository(string repoPath, Func<Repository, IActionResult> action)
    {
        try
        {
            using var repo = new Repository(repoPath);
            return action(repo);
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
}
