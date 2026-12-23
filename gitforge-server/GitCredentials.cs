namespace GitForge.Server;

/// <summary>Decides which remotes may receive the user's access token.</summary>
public static class GitCredentials
{
    private const string DefaultTokenHost = "github.com";

    public static string HostOf(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) ? uri.Authority : "an unknown host";

    /// <param name="tokenHost">"host" or "host:port" the token belongs to; github.com when null.</param>
    public static bool IsTokenAllowed(string url, string? tokenHost) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri)
        && uri.Scheme == Uri.UriSchemeHttps
        && string.Equals(uri.Authority, string.IsNullOrEmpty(tokenHost) ? DefaultTokenHost : tokenHost, StringComparison.OrdinalIgnoreCase);
}
