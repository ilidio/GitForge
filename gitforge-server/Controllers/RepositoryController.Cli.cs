using LibGit2Sharp;
using Microsoft.AspNetCore.Mvc;
using GitForge.Server.Models;

namespace GitForge.Server.Controllers;

// LibGit2Sharp neither signs commits, runs filters (Git LFS) nor speaks SSH, so
// the operations that need any of those go through the git CLI.
public partial class RepositoryController
{
    private static bool SigningEnabled(Repository repo) =>
        repo.Config.GetValueOrDefault<bool>("commit.gpgsign");

    private static bool UsesCliForMerges(Repository repo) => SigningEnabled(repo) || GitLfs.IsUsed(repo);

    private static bool IsHttpUrl(string url) =>
        url.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
        || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase);

    private static bool IsSshUrl(string url) =>
        url.StartsWith("ssh://", StringComparison.OrdinalIgnoreCase)
        || url.StartsWith("git+ssh://", StringComparison.OrdinalIgnoreCase)
        // scp-like "[user@]host:path"; a single letter before ':' is a Windows drive.
        || (!url.Contains("://") && url.IndexOf(':') > 1 && !url[..url.IndexOf(':')].Contains('/') && !url[..url.IndexOf(':')].Contains('\\'));

    /// <summary>SSH, LFS uploads and the git credential helper all need the CLI.</summary>
    private static bool UsesCliTransport(Repository repo, Remote remote, string? token)
    {
        var url = string.IsNullOrEmpty(remote.PushUrl) ? remote.Url : remote.PushUrl;
        return IsSshUrl(remote.Url) || IsSshUrl(url) || GitLfs.IsUsed(repo)
            || (string.IsNullOrEmpty(token) && (IsHttpUrl(remote.Url) || IsHttpUrl(url)));
    }

    private static Dictionary<string, string> TransportEnvironment(
        Repository repo, Remote remote, string? username, string? token, string? tokenHost)
    {
        var environment = new Dictionary<string, string>();

        if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("GIT_SSH_COMMAND"))
            && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("GIT_SSH"))
            && repo.Config.Get<string>("core.sshCommand") == null)
        {
            environment["GIT_SSH_COMMAND"] = "ssh -o BatchMode=yes";
        }

        var url = string.IsNullOrEmpty(remote.PushUrl) ? remote.Url : remote.PushUrl;
        if (string.IsNullOrEmpty(token) || !IsHttpUrl(url)) return environment;

        if (!GitCredentials.IsTokenAllowed(url, tokenHost))
            throw new InvalidOperationException(
                $"The access token was not sent to '{GitCredentials.HostOf(url)}': it is only used for https remotes on {tokenHost ?? "github.com"}.");

        // A one-off helper scoped to this host; the token stays out of argv and config files.
        var key = $"credential.https://{new Uri(url).Authority}.helper";
        environment["GIT_CONFIG_COUNT"] = "2";
        environment["GIT_CONFIG_KEY_0"] = key;
        environment["GIT_CONFIG_VALUE_0"] = "";
        environment["GIT_CONFIG_KEY_1"] = key;
        environment["GIT_CONFIG_VALUE_1"] =
            "!f() { test \"$1\" = get && printf 'username=%s\\npassword=%s\\n' \"$GITFORGE_GIT_USERNAME\" \"$GITFORGE_GIT_TOKEN\"; }; f";
        environment["GITFORGE_GIT_USERNAME"] = string.IsNullOrEmpty(username) ? "x-access-token" : username;
        environment["GITFORGE_GIT_TOKEN"] = token;
        return environment;
    }

    /// <summary>Runs a merge-like git command; conflicts leave the operation in progress and answer 409.</summary>
    private IActionResult RunMergeCommand(
        string repoPath, string[] arguments, Dictionary<string, string> environment, string conflictMessage, string status)
    {
        var result = GitCli.Run(repoPath, arguments, environment);
        if (result.Ok) return Ok(new { Status = status });

        using var repo = new Repository(repoPath);
        return repo.Index.Conflicts.Any()
            ? StatusCode(409, conflictMessage)
            : StatusCode(500, result.Message);
    }

    private static void CheckoutCommitish(Repository repo, Branch? branch, Commit? commit)
    {
        if (!GitLfs.IsUsed(repo))
        {
            if (branch != null) Commands.Checkout(repo, branch);
            else Commands.Checkout(repo, commit);
            return;
        }

        var target = branch == null ? commit!.Sha : branch.FriendlyName;
        var arguments = branch is { IsRemote: false }
            ? new[] { "checkout", target, "--" }
            : new[] { "checkout", "--detach", target, "--" };
        var result = GitCli.Run(repo.Info.WorkingDirectory, arguments);
        if (!result.Ok) throw new InvalidOperationException(result.Message);
    }

    private static bool IsDirty(Repository repo) => GitLfs.IsUsed(repo)
        ? CliStatus(repo.Info.WorkingDirectory).Any(f => f.Status != nameof(FileStatus.NewInWorkdir))
        : repo.RetrieveStatus(new StatusOptions()).IsDirty;

    /// <summary>git status through the CLI (which applies filters), using LibGit2Sharp's state names.</summary>
    private static List<GitFileStatus> CliStatus(string repoPath)
    {
        var result = GitCli.Run(repoPath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
        if (!result.Ok) throw new InvalidOperationException(result.Message);

        var files = new List<GitFileStatus>();
        var entries = result.StdOut.Split('\0', StringSplitOptions.RemoveEmptyEntries);
        for (var i = 0; i < entries.Length; i++)
        {
            var (index, work, path) = (entries[i][0], entries[i][1], entries[i][3..]);
            if (index is 'R' or 'C') i++; // the next entry is the original path

            var states = new List<string>();
            if (index == '?') states.Add(nameof(FileStatus.NewInWorkdir));
            else if (index == 'U' || work == 'U' || (index == work && index is 'A' or 'D')) states.Add(nameof(FileStatus.Conflicted));
            else
            {
                if (index == 'A') states.Add(nameof(FileStatus.NewInIndex));
                if (index == 'M') states.Add(nameof(FileStatus.ModifiedInIndex));
                if (index == 'D') states.Add(nameof(FileStatus.DeletedFromIndex));
                if (index is 'R' or 'C') states.Add(nameof(FileStatus.RenamedInIndex));
                if (index == 'T') states.Add(nameof(FileStatus.TypeChangeInIndex));
                if (work == 'M') states.Add(nameof(FileStatus.ModifiedInWorkdir));
                if (work == 'D') states.Add(nameof(FileStatus.DeletedFromWorkdir));
                if (work == 'T') states.Add(nameof(FileStatus.TypeChangeInWorkdir));
            }
            files.Add(new GitFileStatus(path, string.Join(", ", states)));
        }
        return files;
    }
}
