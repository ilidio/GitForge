using LibGit2Sharp;
using Microsoft.AspNetCore.Mvc;
using GitForge.Server.Models;

namespace GitForge.Server.Controllers;

[ApiController]
[Route("api/gitflow")]
public class GitFlowController : ControllerBase
{
    private sealed class StepFailed(int status, object body) : Exception
    {
        public int Status { get; } = status;
        public object Body { get; } = body;
    }

    /// <summary>
    /// Finishes a feature, release or hotfix. Every step is skipped when already done, so
    /// after resolving and committing a conflict the same call completes the rest.
    /// </summary>
    [HttpPost("finish")]
    public IActionResult Finish([FromBody] GitFlowFinishRequest request)
    {
        try
        {
            var type = request.Type.ToLowerInvariant();
            if (type is not ("feature" or "release" or "hotfix"))
                return BadRequest("Type must be feature, release or hotfix.");

            using var repo = new Repository(request.RepoPath);
            string Setting(string key, string fallback) => repo.Config.Get<string>(key)?.Value ?? fallback;

            var develop = Setting("gitflow.branch.develop", "develop");
            var main = Setting("gitflow.branch.master", repo.Branches["main"] != null ? "main" : "master");
            var branch = Setting($"gitflow.prefix.{type}", $"{type}/") + request.Name;
            var tag = Setting("gitflow.prefix.versiontag", "") + request.Name;

            if (string.IsNullOrWhiteSpace(request.Name) || request.Name.StartsWith('-')
                || !Reference.IsValidName($"refs/heads/{branch}") || !Reference.IsValidName($"refs/tags/{tag}"))
                return BadRequest("Invalid name.");
            var required = type == "feature" ? new[] { branch, develop } : [branch, main, develop];
            foreach (var name in required)
                if (name.StartsWith('-') || repo.Branches[name] == null) return NotFound($"Branch '{name}' not found.");

            if (repo.Info.CurrentOperation != CurrentOperation.None)
                return StatusCode(409, "Finish or abort the operation in progress first.");

            var environment = GitCli.Identity(request.AuthorName, request.AuthorEmail);
            var path = request.RepoPath;

            GitResult Git(params string[] arguments) => GitCli.Run(path, arguments, environment);
            void Require(GitResult result)
            {
                if (!result.Ok) throw new StepFailed(500, result.Message);
            }

            var status = Git("status", "--porcelain", "--untracked-files=no");
            Require(status);
            if (status.StdOut.Length > 0) return BadRequest("Working tree must be clean to finish a branch.");

            void MergeInto(string target)
            {
                Require(Git("checkout", target, "--"));
                var merge = Git("merge", "--no-ff", "--no-edit", branch);
                if (merge.Ok) return;

                var conflicts = Git("diff", "--name-only", "--diff-filter=U", "-z").StdOut
                    .Split('\0', StringSplitOptions.RemoveEmptyEntries);
                if (conflicts.Length == 0) throw new StepFailed(500, merge.Message);
                throw new StepFailed(409, new
                {
                    message = $"Merging {branch} into {target} has conflicts. Resolve and commit them, then finish again.",
                    target,
                    conflicts
                });
            }

            if (type != "feature")
            {
                var tagExists = Git("rev-parse", "--verify", "--quiet", $"refs/tags/{tag}").Ok;
                if (tagExists && !Git("merge-base", "--is-ancestor", branch, $"refs/tags/{tag}").Ok)
                    return StatusCode(409, $"Tag '{tag}' already exists and does not contain {branch}.");

                if (!tagExists)
                {
                    MergeInto(main);
                    Require(Git("tag", "-a", "-m", string.IsNullOrEmpty(request.TagMessage) ? tag : request.TagMessage, "--", tag, main));
                }
            }

            MergeInto(develop);
            if (!request.KeepBranch) Require(Git("branch", "-d", "--", branch));

            return Ok(new { status = "Finished", branch, tag = type == "feature" ? null : tag });
        }
        catch (StepFailed failure)
        {
            return StatusCode(failure.Status, failure.Body);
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
