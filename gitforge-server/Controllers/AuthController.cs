using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using GitForge.Server.Models;

namespace GitForge.Server.Controllers;

/// <summary>
/// GitHub sign-in with the OAuth device flow. The token goes straight to the git
/// credential helper (the OS keychain) and is never returned, stored or logged here.
/// </summary>
[ApiController]
[Route("api/auth/github")]
public class AuthController(IHttpClientFactory clients, IConfiguration configuration) : ControllerBase
{
    private sealed record Flow(string ClientId, string DeviceCode, DateTimeOffset Expires, int Interval);

    // The device code stays on the server; the UI only holds a random handle.
    private static readonly ConcurrentDictionary<string, Flow> Flows = new();

    private string? ConfiguredClientId =>
        configuration["GitHub:OAuthClientId"] ?? configuration["GITFORGE_GITHUB_CLIENT_ID"];

    private Dictionary<string, string> GitEnvironment => configuration
        .GetSection("GitForge:GitEnvironment").GetChildren()
        .Where(c => c.Value != null)
        .ToDictionary(c => c.Key, c => c.Value!);

    [HttpGet("status")]
    public IActionResult Status()
    {
        var stored = Credential("fill", "protocol=https\nhost=github.com\n\n");
        var loggedIn = stored.ContainsKey("password");
        return Ok(new GitHubAuthStatus(
            !string.IsNullOrEmpty(ConfiguredClientId),
            loggedIn,
            loggedIn ? stored.GetValueOrDefault("username") : null));
    }

    [HttpPost("device/start")]
    public async Task<IActionResult> Start([FromBody] DeviceStartRequest request)
    {
        var clientId = string.IsNullOrWhiteSpace(request.ClientId) ? ConfiguredClientId : request.ClientId.Trim();
        if (string.IsNullOrEmpty(clientId))
            return BadRequest("No GitHub OAuth client id is configured. Register an OAuth app with device flow enabled and provide its client id.");

        try
        {
            using var json = await PostForm("https://github.com/login/device/code",
                new() { ["client_id"] = clientId, ["scope"] = "repo" });
            var root = json.RootElement;
            if (!root.TryGetProperty("device_code", out var deviceCode))
                return StatusCode(502, $"GitHub refused the request: {Text(root, "error") ?? "unknown error"}");

            var expiresIn = root.GetProperty("expires_in").GetInt32();
            var interval = root.TryGetProperty("interval", out var i) ? i.GetInt32() : 5;

            foreach (var (key, flow) in Flows)
                if (flow.Expires < DateTimeOffset.UtcNow) Flows.TryRemove(key, out _);

            var flowId = Guid.NewGuid().ToString("N");
            Flows[flowId] = new Flow(clientId, deviceCode.GetString()!, DateTimeOffset.UtcNow.AddSeconds(expiresIn), interval);

            return Ok(new DeviceStartResponse(flowId, Text(root, "user_code")!, Text(root, "verification_uri")!, expiresIn, interval));
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or TaskCanceledException)
        {
            return StatusCode(502, $"Could not reach GitHub: {ex.Message}");
        }
    }

    [HttpPost("device/poll")]
    public async Task<IActionResult> Poll([FromBody] DevicePollRequest request)
    {
        if (!Flows.TryGetValue(request.FlowId, out var flow)) return NotFound("Unknown sign-in attempt. Start again.");
        if (flow.Expires < DateTimeOffset.UtcNow)
        {
            Flows.TryRemove(request.FlowId, out _);
            return Ok(new DevicePollResponse("expired", flow.Interval, null));
        }

        try
        {
            using var json = await PostForm("https://github.com/login/oauth/access_token", new()
            {
                ["client_id"] = flow.ClientId,
                ["device_code"] = flow.DeviceCode,
                ["grant_type"] = "urn:ietf:params:oauth:grant-type:device_code"
            });
            var root = json.RootElement;

            var token = Text(root, "access_token");
            if (token == null)
            {
                var error = Text(root, "error");
                if (error is "authorization_pending" or "slow_down")
                {
                    var interval = error == "slow_down" ? flow.Interval + 5 : flow.Interval;
                    Flows[request.FlowId] = flow with { Interval = interval };
                    return Ok(new DevicePollResponse("pending", interval, null));
                }
                Flows.TryRemove(request.FlowId, out _);
                return Ok(new DevicePollResponse(error == "access_denied" ? "denied" : "expired", flow.Interval, null));
            }

            var username = await FetchLogin(token);
            Flows.TryRemove(request.FlowId, out _);

            var entry = $"protocol=https\nhost=github.com\nusername={username}\npassword={token}\n\n";
            Credential("approve", entry);
            // "approve" succeeds silently when no helper is configured: check it was kept.
            var stored = Credential("fill", $"protocol=https\nhost=github.com\nusername={username}\n\n");
            if (stored.GetValueOrDefault("password") != token)
                return StatusCode(409, "Git has no credential helper to store the token. Configure credential.helper and sign in again.");

            return Ok(new DevicePollResponse("authorized", flow.Interval, username));
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or TaskCanceledException)
        {
            return StatusCode(502, $"Could not reach GitHub: {ex.Message}");
        }
    }

    [HttpPost("logout")]
    public IActionResult Logout()
    {
        var stored = Credential("fill", "protocol=https\nhost=github.com\n\n");
        if (stored.TryGetValue("password", out var password))
            Credential("reject",
                $"protocol=https\nhost=github.com\nusername={stored.GetValueOrDefault("username")}\npassword={password}\n\n");
        return Ok();
    }

    private Dictionary<string, string> Credential(string action, string input)
    {
        var result = GitCli.Run(Path.GetTempPath(), ["credential", action], GitEnvironment, input);
        if (!result.Ok) return new Dictionary<string, string>();

        return result.StdOut.Split('\n')
            .Select(line => line.TrimEnd('\r').Split('=', 2))
            .Where(parts => parts.Length == 2)
            .ToDictionary(parts => parts[0], parts => parts[1]);
    }

    private async Task<JsonDocument> PostForm(string url, Dictionary<string, string> fields)
    {
        using var message = new HttpRequestMessage(HttpMethod.Post, url) { Content = new FormUrlEncodedContent(fields) };
        message.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        using var response = await clients.CreateClient("github").SendAsync(message);
        return JsonDocument.Parse(await response.Content.ReadAsStringAsync());
    }

    private async Task<string> FetchLogin(string token)
    {
        using var message = new HttpRequestMessage(HttpMethod.Get, "https://api.github.com/user");
        message.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        message.Headers.UserAgent.ParseAdd("GitForge");
        using var response = await clients.CreateClient("github").SendAsync(message);
        response.EnsureSuccessStatusCode();
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var login = Text(json.RootElement, "login");
        // The value is written into the line-based credential protocol.
        return string.IsNullOrEmpty(login) || login.Any(char.IsControl) ? "x-access-token" : login;
    }

    private static string? Text(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) ? value.GetString() : null;
}
