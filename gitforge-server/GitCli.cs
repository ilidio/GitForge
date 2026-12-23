using System.Diagnostics;
using System.Text;

namespace GitForge.Server;

public record GitResult(int ExitCode, string StdOut, string StdErr)
{
    public bool Ok => ExitCode == 0;
    public string Message => string.IsNullOrWhiteSpace(StdErr) ? StdOut.Trim() : StdErr.Trim();
}

/// <summary>Runs the system git CLI without a shell and without any interactive prompt.</summary>
public static class GitCli
{
    private static readonly TimeSpan Timeout = TimeSpan.FromMinutes(10);

    public static GitResult Run(
        string workingDirectory,
        IEnumerable<string> arguments,
        IReadOnlyDictionary<string, string>? environment = null,
        string? input = null) =>
        RunProcess("git", workingDirectory, arguments, environment, input);

    public static GitResult RunProcess(
        string fileName,
        string workingDirectory,
        IEnumerable<string> arguments,
        IReadOnlyDictionary<string, string>? environment = null,
        string? input = null)
    {
        var psi = new ProcessStartInfo
        {
            FileName = fileName,
            WorkingDirectory = workingDirectory,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (var argument in arguments) psi.ArgumentList.Add(argument);

        // Nobody can answer a prompt from a background sidecar: fail instead of hanging.
        psi.Environment["GIT_TERMINAL_PROMPT"] = "0";
        psi.Environment["GCM_INTERACTIVE"] = "never";
        psi.Environment["GIT_EDITOR"] = "true";
        foreach (var (key, value) in environment ?? new Dictionary<string, string>())
            psi.Environment[key] = value;

        using var process = Process.Start(psi)
            ?? throw new InvalidOperationException($"Failed to start {fileName}");
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        try
        {
            if (input != null) process.StandardInput.Write(input);
            process.StandardInput.Close();
        }
        catch (IOException)
        {
            // The process exited without reading its input.
        }

        if (!process.WaitForExit((int)Timeout.TotalMilliseconds))
        {
            process.Kill(entireProcessTree: true);
            return new GitResult(-1, "", $"{fileName} timed out.");
        }
        return new GitResult(process.ExitCode, stdout.GetAwaiter().GetResult(), stderr.GetAwaiter().GetResult());
    }

    public static Dictionary<string, string> Identity(string? name, string? email, bool author = true)
    {
        var environment = new Dictionary<string, string>();
        if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(email)) return environment;

        environment["GIT_COMMITTER_NAME"] = name;
        environment["GIT_COMMITTER_EMAIL"] = email;
        if (author)
        {
            environment["GIT_AUTHOR_NAME"] = name;
            environment["GIT_AUTHOR_EMAIL"] = email;
        }
        return environment;
    }
}
