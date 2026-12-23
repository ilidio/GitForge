using LibGit2Sharp;

namespace GitForge.Server;

public static class GitLfs
{
    private static bool Mentions(string text) => text.Contains("filter=lfs", StringComparison.Ordinal);

    /// <summary>True when any attributes file of the repository routes files through LFS.</summary>
    public static bool IsUsed(Repository repo)
    {
        var workingDirectory = repo.Info.WorkingDirectory;
        if (workingDirectory == null) return false;

        var files = new[]
        {
            Path.Combine(workingDirectory, ".gitattributes"),
            Path.Combine(repo.Info.Path, "info", "attributes")
        }.Concat(repo.Index
            .Where(e => e.Path.EndsWith("/.gitattributes", StringComparison.Ordinal))
            .Select(e => Path.Combine(workingDirectory, e.Path)));

        return files.Any(f => File.Exists(f) && Mentions(File.ReadAllText(f)));
    }

    public static bool IsTracked(Repository repo, string filePath) =>
        IsUsed(repo)
        && GitCli.Run(repo.Info.WorkingDirectory, ["check-attr", "-z", "filter", "--", filePath])
            .StdOut.Split('\0').ElementAtOrDefault(2) == "lfs";
}
