using System.Text.RegularExpressions;
using LibGit2Sharp;
using Microsoft.AspNetCore.Mvc;
using GitForge.Server.Models;

namespace GitForge.Server.Controllers;

public partial class RepositoryController
{
    // ------------------------------------------------------------------
    // Line-level staging
    // ------------------------------------------------------------------

    [HttpPost("lines/stage")]
    public IActionResult StageLines([FromBody] LineActionRequest request)
        => ApplyLines(request, fromStagedDiff: false, reverse: false, "--cached");

    [HttpPost("lines/unstage")]
    public IActionResult UnstageLines([FromBody] LineActionRequest request)
        => ApplyLines(request, fromStagedDiff: true, reverse: true, "--cached", "--reverse");

    [HttpPost("lines/discard")]
    public IActionResult DiscardLines([FromBody] LineActionRequest request)
        => ApplyLines(request, fromStagedDiff: false, reverse: true, "--reverse");

    private IActionResult ApplyLines(LineActionRequest request, bool fromStagedDiff, bool reverse, params string[] applyFlags)
    {
        if (string.IsNullOrEmpty(request.HunkId)) return BadRequest("hunkId is required.");
        if (request.Lines is not { Count: > 0 }) return BadRequest("Select at least one line.");

        return ApplyPatch(
            new HunkActionRequest(request.RepoPath, request.FilePath, request.HunkIndex, request.HunkId),
            fromStagedDiff,
            (header, hunk) => BuildLinePatch(header, hunk, request.Lines.ToHashSet(), reverse),
            applyFlags);
    }

    private sealed record PatchLine(char Kind, string Text, bool NoNewline);

    /// <summary>
    /// Builds a patch holding only the selected lines of a hunk. The side that already
    /// exists where the patch is applied must stay intact: for a forward apply that is
    /// the old side, for a reverse apply the new one. Returns null if nothing is selected.
    /// </summary>
    private static string? BuildLinePatch(string header, string rawHunk, HashSet<int> selected, bool reverse)
    {
        var raw = rawHunk.Split('\n');
        var lines = new List<PatchLine>();
        var changes = 0;
        var index = 0; // position in GitDiffHunk.Lines, which includes the "\ No newline" markers

        for (var i = 1; i < raw.Length; i++, index++)
        {
            if (raw[i].StartsWith('\\')) continue;

            var kind = raw[i].Length > 0 ? raw[i][0] : ' ';
            var text = raw[i].Length > 0 ? raw[i][1..] : "";
            var noNewline = i + 1 < raw.Length && raw[i + 1].StartsWith('\\');

            if (kind is '+' or '-')
            {
                if (selected.Contains(index)) changes++;
                else if (kind == (reverse ? '+' : '-')) kind = ' ';
                else continue;
            }
            lines.Add(new PatchLine(kind, text, noNewline));
        }
        if (changes == 0) return null;

        // A line that had no newline may now be followed by others on one side only.
        for (var i = 0; i < lines.Count; i++)
        {
            if (lines[i] is not { Kind: ' ', NoNewline: true }) continue;
            var oldContinues = lines.Skip(i + 1).Any(l => l.Kind != '+');
            var newContinues = lines.Skip(i + 1).Any(l => l.Kind != '-');
            if (oldContinues == newContinues) continue;

            var text = lines[i].Text;
            lines[i] = new PatchLine('-', text, !oldContinues);
            lines.Insert(i + 1, new PatchLine('+', text, !newContinues));
        }

        var match = HunkHeaderRegex.Match(raw[0]);
        var oldCount = lines.Count(l => l.Kind != '+');
        var newCount = lines.Count(l => l.Kind != '-');

        // An empty side is addressed by the line before it, a non-empty one by its first line.
        static int Start(System.Text.RegularExpressions.Group start, System.Text.RegularExpressions.Group count, int newSize)
        {
            var value = int.Parse(start.Value);
            var oldSize = count.Success ? int.Parse(count.Value) : 1;
            if (oldSize == 0 && newSize > 0) return value + 1;
            if (oldSize > 0 && newSize == 0) return value - 1;
            return value;
        }

        var hunkHeader = $"@@ -{Start(match.Groups[1], match.Groups[2], oldCount)},{oldCount} "
                       + $"+{Start(match.Groups[3], match.Groups[4], newCount)},{newCount} @@";

        // A partially applied creation or deletion is an ordinary modification.
        var keepsOld = lines.Any(l => l.Kind != '+');
        var keepsNew = lines.Any(l => l.Kind != '-');
        if (keepsOld && header.Contains("\n--- /dev/null"))
        {
            var path = Regex.Match(header, @"^\+\+\+ b/(.*)$", RegexOptions.Multiline).Groups[1].Value;
            header = Regex.Replace(header, @"^new file mode .*\n", "", RegexOptions.Multiline)
                .Replace("--- /dev/null", $"--- a/{path}");
        }
        if (keepsNew && header.Contains("\n+++ /dev/null"))
        {
            var path = Regex.Match(header, @"^--- a/(.*)$", RegexOptions.Multiline).Groups[1].Value;
            header = Regex.Replace(header, @"^deleted file mode .*\n", "", RegexOptions.Multiline)
                .Replace("+++ /dev/null", $"+++ b/{path}");
        }

        var body = lines.Select(l => l.Kind + l.Text + (l.NoNewline ? "\n\\ No newline at end of file" : ""));
        return header + "\n" + hunkHeader + "\n" + string.Join("\n", body) + "\n";
    }
}
