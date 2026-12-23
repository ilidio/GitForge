using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using GitForge.Server.Models;

namespace GitForge.Server.Controllers;

/// <summary>Lists and creates SSH keys. Private keys are never read or returned.</summary>
[ApiController]
[Route("api/ssh")]
public partial class SshController(IConfiguration configuration) : ControllerBase
{
    [GeneratedRegex("^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$")]
    private static partial Regex KeyName();

    private string Directory_ => configuration["GitForge:SshDirectory"]
        ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ssh");

    [HttpGet("keys")]
    public IActionResult List()
    {
        try
        {
            if (!Directory.Exists(Directory_)) return Ok(Array.Empty<SshKey>());
            return Ok(Directory.GetFiles(Directory_, "*.pub").Order().Select(Read).ToList());
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    [HttpPost("keys")]
    public IActionResult Generate([FromBody] SshKeyRequest request)
    {
        if (!KeyName().IsMatch(request.Name) || request.Name.EndsWith(".pub", StringComparison.OrdinalIgnoreCase)
            || request.Name is "config" or "known_hosts" or "authorized_keys")
            return BadRequest("Invalid key name.");

        try
        {
            if (OperatingSystem.IsWindows()) Directory.CreateDirectory(Directory_);
            else Directory.CreateDirectory(Directory_, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);

            var path = Path.Combine(Directory_, request.Name);
            if (System.IO.File.Exists(path) || System.IO.File.Exists(path + ".pub"))
                return StatusCode(409, "A key with that name already exists.");

            var result = GitCli.RunProcess("ssh-keygen", Directory_,
                ["-q", "-t", "ed25519", "-f", path, "-C", request.Comment ?? "gitforge", "-N", request.Passphrase ?? ""]);
            return result.Ok ? Ok(Read(path + ".pub")) : StatusCode(500, result.Message);
        }
        catch (Exception ex)
        {
            return StatusCode(500, ex.Message);
        }
    }

    private static SshKey Read(string publicKeyPath) => new(
        Path.GetFileNameWithoutExtension(publicKeyPath),
        publicKeyPath,
        System.IO.File.ReadAllText(publicKeyPath).Trim());
}
