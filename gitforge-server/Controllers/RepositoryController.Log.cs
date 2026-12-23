using LibGit2Sharp;
using Microsoft.AspNetCore.Mvc;
using GitForge.Server.Models;

namespace GitForge.Server.Controllers;

public partial class RepositoryController
{
    private const int MaxPageSize = 500;

    /// <summary>One page of the history of all branches, with signature states.</summary>
    [HttpGet("log/page")]
    public IActionResult GetLogPage([FromQuery] string repoPath, [FromQuery] int skip = 0, [FromQuery] int count = 50)
    {
        if (skip < 0 || count < 1) return BadRequest("skip must be >= 0 and count >= 1.");
        count = Math.Min(count, MaxPageSize);

        try
        {
            using var repo = new Repository(repoPath);
            var page = repo.Commits.QueryBy(new CommitFilter
                {
                    SortBy = CommitSortStrategies.Topological | CommitSortStrategies.Time,
                    IncludeReachableFrom = repo.Branches
                })
                .Skip(skip)
                .Take(count + 1)
                .ToList();

            var commits = page.Take(count).ToList();
            var states = SignatureStates(repoPath, commits);

            return Ok(new GitLogPage(commits.Select(c => new GitLogEntry(
                c.Sha,
                c.Author.Name,
                c.MessageShort,
                c.Author.When,
                c.Parents.Select(p => p.Sha).ToList(),
                states.GetValueOrDefault(c.Sha, "N"))).ToList(), page.Count > count));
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

    /// <summary>git's %G? codes. A signature git cannot verify is "E" rather than "N".</summary>
    private static Dictionary<string, string> SignatureStates(string repoPath, List<Commit> commits)
    {
        var signed = commits.Where(c => HasSignature(c)).Select(c => c.Sha).ToList();
        if (signed.Count == 0) return new Dictionary<string, string>();

        var result = GitCli.Run(repoPath,
            ["-c", "log.showSignature=false", "log", "--no-walk=unsorted", "--format=%H %G?", .. signed, "--"]);
        var states = result.StdOut.Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => line.Trim().Split(' '))
            .Where(parts => parts.Length == 2)
            .ToDictionary(parts => parts[0], parts => parts[1]);

        return signed.ToDictionary(sha => sha, sha => states.TryGetValue(sha, out var s) && s != "N" ? s : "E");
    }

    // The signature lives in the commit's "gpgsig" header, for GPG and SSH alike.
    private static bool HasSignature(Commit commit)
    {
        try
        {
            var repository = ((IBelongToARepository)commit).Repository;
            return !string.IsNullOrEmpty(LibGit2Sharp.Commit.ExtractSignature((Repository)repository, commit.Id).Signature);
        }
        catch (LibGit2SharpException)
        {
            return false;
        }
    }
}
