using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

var builder = WebApplication.CreateBuilder(args);

// Add services to the container.
#pragma warning disable IL2026
builder.Services.AddControllers().AddJsonOptions(options => {
    options.JsonSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
});
#pragma warning restore IL2026
// Learn more about configuring OpenAPI at https://aka.ms/aspnet/openapi
builder.Services.AddOpenApi();
builder.Services.AddHttpClient("github", client => client.Timeout = TimeSpan.FromSeconds(30));

// Only the renderer may call this API: Next.js in dev, electron-serve when packaged.
// `npm run dev` moves Next.js to another port when 3000 is taken.
var devOrigin = builder.Configuration["GITFORGE_DEV_ORIGIN"];
if (devOrigin == null || !System.Text.RegularExpressions.Regex.IsMatch(devOrigin, @"^http://localhost:[0-9]+\z"))
{
    devOrigin = "http://localhost:3000";
}
string[] allowedOrigins = [devOrigin, "app://-"];

builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.WithOrigins(allowedOrigins)
              .AllowAnyMethod()
              .AllowAnyHeader();
    });
});

// Rejects foreign Host headers (DNS rebinding).
builder.Configuration["AllowedHosts"] = "localhost;127.0.0.1;[::1]";

if (builder.Environment.IsDevelopment())
{
    builder.WebHost.UseUrls("http://localhost:5030");
}

var app = builder.Build();

// CORS alone does not stop "simple" cross-origin requests, which run without a
// preflight, so foreign origins are refused here as well.
app.Use(async (context, next) =>
{
    var origin = context.Request.Headers.Origin.ToString();
    if (origin.Length > 0 && !allowedOrigins.Contains(origin))
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        return;
    }
    await next();
});

app.UseCors();

// Shared secret handed to the sidecar by the Electron main process.
var apiToken = app.Configuration["GITFORGE_TOKEN"];
if (!string.IsNullOrEmpty(apiToken))
{
    var expected = Encoding.UTF8.GetBytes(apiToken);
    app.Use(async (context, next) =>
    {
        if (context.Request.Path.StartsWithSegments("/api") && !HttpMethods.IsOptions(context.Request.Method))
        {
            var provided = Encoding.UTF8.GetBytes(context.Request.Headers["X-GitForge-Token"].ToString());
            if (!CryptographicOperations.FixedTimeEquals(provided, expected))
            {
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }
        }
        await next();
    });
}

// Configure the HTTP request pipeline.
if (app.Environment.IsDevelopment())
{
    app.MapOpenApi();
}

app.MapControllers();

app.Run();

// Exposed so the tests can host the app with WebApplicationFactory.
public partial class Program { }
