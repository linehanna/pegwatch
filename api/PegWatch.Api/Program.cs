using System.Diagnostics;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.HttpOverrides;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using PegWatch.Api.Data;
using PegWatch.Api.Domain;

var builder = WebApplication.CreateBuilder(args);

// On Cloud Run, JSON log lines become structured entries in Cloud Logging (the assistant's audit trail)
if (!builder.Environment.IsDevelopment())
{
    builder.Logging.ClearProviders();
    builder.Logging.AddJsonConsole(o => { o.TimestampFormat = "yyyy-MM-ddTHH:mm:ss.fffZ"; o.UseUtcTimestamp = true; });
}

builder.Services.Configure<BigQueryOptions>(builder.Configuration.GetSection("BigQuery"));
builder.Services.Configure<DatabricksOptions>(builder.Configuration.GetSection("Databricks"));
builder.Services.AddHttpClient(DatabricksGoldStore.HttpClientName, c => c.Timeout = TimeSpan.FromSeconds(120));

// One store per platform; the request picks one with ?backend=gcp|databricks
builder.Services.AddKeyedSingleton<IGoldStore, BigQueryGoldStore>("gcp");
builder.Services.AddKeyedSingleton<IGoldStore, DatabricksGoldStore>("databricks");
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<GoldService>();
builder.Services.AddSingleton<ScenarioService>();
builder.Services.Configure<CoinGeckoOptions>(builder.Configuration.GetSection("CoinGecko"));
builder.Services.AddHttpClient(MarketService.HttpClientName, c =>
{
    c.Timeout = TimeSpan.FromSeconds(20);
    // CoinGecko rejects requests without a descriptive User-Agent (HTTP 403)
    c.DefaultRequestHeaders.UserAgent.ParseAdd("PegWatch/0.5 (+https://github.com/linehanna/pegwatch)");
    c.DefaultRequestHeaders.Accept.ParseAdd("application/json");
});
builder.Services.AddMemoryCache();
builder.Services.AddSingleton<MarketService>();
builder.Services.Configure<AssistantOptions>(builder.Configuration.GetSection("Assistant"));
builder.Services.AddHttpClient(AssistantService.HttpClientName, c =>
{
    c.Timeout = TimeSpan.FromSeconds(90); // per-attempt limits (10 s) live in AssistantService
    c.DefaultRequestHeaders.UserAgent.ParseAdd("PegWatch/0.6 (+https://github.com/linehanna/pegwatch)");
});
builder.Services.AddSingleton<AssistantService>();
builder.Services.AddSingleton<OpsService>();
builder.Services.AddSingleton<FourEyesService>();
builder.Services.AddSingleton<CoinDeepDiveService>();

builder.Services.AddProblemDetails();

// Public demo on Cloud Run: limit each visitor so nobody can burn the BigQuery/Databricks/CoinGecko quotas.
// Behind Cloud Run's proxy the client IP arrives in X-Forwarded-For.
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    o.KnownIPNetworks.Clear();
    o.KnownProxies.Clear();
});
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.AddPolicy("per-ip", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
    // The AI assistant uses a free-tier quota per project: a much tighter limit per visitor
    o.AddPolicy("assistant", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 5, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 }));
});
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
builder.Services.AddCors(o => o.AddDefaultPolicy(p => p
    .WithOrigins(builder.Configuration.GetSection("Cors:Origins").Get<string[]>() ?? ["http://localhost:5173"])
    .AllowAnyHeader().WithMethods("GET", "POST")
    .WithExposedHeaders("X-PegWatch-Backend", "X-Query-Ms")));

var app = builder.Build();
app.UseForwardedHeaders();
app.UseExceptionHandler();
app.UseCors();
app.UseRateLimiter();

// In the container the built React app lives in wwwroot: serve it, and let the SPA handle its own routes
app.UseDefaultFiles();
app.UseStaticFiles();

var defaultBackend = app.Configuration["PegWatch:DefaultBackend"] ?? "gcp";
string[] backends = ["gcp", "databricks"];

var api = app.MapGroup("/api").RequireRateLimiting("per-ip");

api.MapGet("/", () => Results.Ok(new
{
    name = "PegWatch Decision API",
    backends,
    defaultBackend,
    endpoints = new[]
    {
        "/api/signals", "/api/compare/signals", "/api/health", "/api/assets", "/api/prices/{assetId}?hours=24",
        "/api/risk/latest", "/api/alerts?hours=24&type=DEPEG", "/api/depeg/latest", "/api/depeg/{assetId}?hours=48",
        "/api/scenarios", "/api/scenarios/{id}", "/api/market/stablecoins",
        "POST /api/assistant/explain/{assetId}", "POST /api/assistant/decision", "/api/assistant/pending",
        "POST /api/assistant/decision/{id}/second", "/api/assistant/officers", "/api/coins/{coingeckoId}", "/api/ops",
    },
    hint = "Add ?backend=gcp or ?backend=databricks to any /api endpoint",
}));

api.MapGet("/health", (HttpContext ctx, GoldService gold, string? backend, CancellationToken ct) =>
    Run(ctx, backend, async s => Results.Ok(new { backend = s.Name, freshness = await gold.FreshnessAsync(s, ct) })));

api.MapGet("/assets", (HttpContext ctx, GoldService gold, string? backend, CancellationToken ct) =>
    Run(ctx, backend, async s => Results.Ok(await gold.AssetsAsync(s, ct))));

api.MapGet("/prices/{assetId}", (HttpContext ctx, GoldService gold, string assetId, string? backend, int? hours, CancellationToken ct) =>
    !ValidId(assetId) ? Bad("Invalid asset id")
        : Run(ctx, backend, async s => Results.Ok(await gold.PricesAsync(s, assetId, Clamp(hours, 24, 168), ct))));

api.MapGet("/risk/latest", (HttpContext ctx, GoldService gold, string? backend, CancellationToken ct) =>
    Run(ctx, backend, async s => Results.Ok(await gold.LatestRiskAsync(s, ct))));

api.MapGet("/alerts", (HttpContext ctx, GoldService gold, string? backend, int? hours, string? type, CancellationToken ct) =>
    type is not null && !Regex.IsMatch(type, "^[A-Z_]{1,30}$") ? Bad("Invalid alert type")
        : Run(ctx, backend, async s => Results.Ok(await gold.AlertsAsync(s, Clamp(hours, 24, 720), type, ct))));

api.MapGet("/depeg/latest", (HttpContext ctx, GoldService gold, string? backend, CancellationToken ct) =>
    Run(ctx, backend, async s => Results.Ok(await gold.LatestDepegAsync(s, ct))));

api.MapGet("/depeg/{assetId}", (HttpContext ctx, GoldService gold, string assetId, string? backend, int? hours, CancellationToken ct) =>
    !ValidId(assetId) ? Bad("Invalid asset id")
        : Run(ctx, backend, async s => Results.Ok(await gold.DepegHistoryAsync(s, assetId, Clamp(hours, 48, 720), ct))));

// The decision view: rule (level) + stress index (build-up), one status per stablecoin
api.MapGet("/signals", (HttpContext ctx, GoldService gold, string? backend, CancellationToken ct) =>
    Run(ctx, backend, async s => Results.Ok(await gold.SignalsAsync(s, ct))));

// Coin deep dive: backing, 180-day peg history, MiCA register check and a backtested outlook
api.MapGet("/coins/{id}", (HttpContext ctx, CoinDeepDiveService coins, string id, string? backend, CancellationToken ct) =>
    !CoinDeepDiveService.ValidId(id)
        ? Task.FromResult(Results.Problem("Invalid coin id", statusCode: 400))
        : Run(ctx, backend, async s => Results.Ok(await coins.LoadAsync(s, id, ct))));

// Live stablecoin market table (CoinGecko, cached; EUR peg via the platform's Riksbank FX)
api.MapGet("/market/stablecoins", (HttpContext ctx, MarketService market, string? backend, CancellationToken ct) =>
    Run(ctx, backend, async s => Results.Ok(await market.StablecoinsAsync(s, ct))));

// AI alert assistant: explains and recommends, a human decides, every decision is audit-logged
api.MapPost("/assistant/explain/{assetId}", (HttpContext ctx, AssistantService assistant, string assetId, string? backend, CancellationToken ct) =>
    !ValidId(assetId) ? Bad("Invalid asset id")
        : Run(ctx, backend, async s => await assistant.ExplainAsync(s, assetId, ct) is { } a
            ? Results.Ok(a)
            : Results.Problem($"No recent signal for '{assetId}'", statusCode: 404)))
   .RequireRateLimiting("assistant");

api.MapPost("/assistant/decision", (HttpContext ctx, AssistantService assistant, FourEyesService fourEyes, DecisionRequest d) =>
{
    if (Desk.Find(d.Officer) is null) return Results.Problem("Pick who you are on the desk (officer)", statusCode: 400);
    if (d.Decision is not ("approved" or "rejected")) return Results.Problem("Decision must be 'approved' or 'rejected'", statusCode: 400);
    if (!Recommendations.All.Contains(d.Recommendation)) return Results.Problem("Unknown recommendation", statusCode: 400);
    if (!ValidId(d.AssetId) || !Regex.IsMatch(d.ExplanationId ?? "", "^[a-f0-9]{12}$") || !backends.Contains(d.Backend))
        return Results.Problem("Invalid request", statusCode: 400);
    var logged = assistant.LogDecision(d, ctx.Connection.RemoteIpAddress?.ToString());
    if (logged.Status == "pending_second_approval") fourEyes.Add(d, logged);
    return Results.Ok(logged);
}); // decisions cost no AI quota: the normal per-visitor limit applies

// Four-eyes: reduce/exit need a second, different officer (exit: the head of market risk)
api.MapGet("/assistant/officers", () => Results.Ok(Desk.Roster));

api.MapGet("/assistant/pending", async (FourEyesService fourEyes, CancellationToken ct) =>
    Results.Ok(await fourEyes.PendingAsync(ct)));

api.MapPost("/assistant/decision/{decisionId}/second", async (HttpContext ctx, FourEyesService fourEyes, string decisionId,
                                                              SecondApprovalRequest r, CancellationToken ct) =>
{
    if (!Regex.IsMatch(decisionId, "^[a-f0-9]{12}$")) return Results.Problem("Invalid decision id", statusCode: 400);
    var (result, error, status) = await fourEyes.ResolveAsync(decisionId, r, ctx.Connection.RemoteIpAddress?.ToString(), ct);
    return result is not null ? Results.Ok(result) : Results.Problem(error, statusCode: status);
});

// Game scenarios: hour-by-hour replays of real depeg episodes, scored with the live stress-index parameters
api.MapGet("/scenarios", () => Results.Ok(ScenarioCatalog.All));

api.MapGet("/scenarios/{id}", (HttpContext ctx, ScenarioService scenarios, string id, string? backend, CancellationToken ct) =>
    ScenarioCatalog.Find(id) is not { } info
        ? Task.FromResult(Results.Problem($"Unknown scenario '{id}'", statusCode: 404))
        : Run(ctx, backend, async s => Results.Ok(await scenarios.LoadAsync(s, info, ct))));

// Platform comparison: the same question to both backends, side by side, with timings
api.MapGet("/compare/signals", async (IServiceProvider sp, GoldService gold, CancellationToken ct) =>
{
    var runs = await Task.WhenAll(backends.Select(async name =>
    {
        var sw = Stopwatch.StartNew();
        try
        {
            var signals = await gold.SignalsAsync(sp.GetRequiredKeyedService<IGoldStore>(name), ct);
            return new CompareRun(name, sw.ElapsedMilliseconds, signals, null);
        }
        catch (Exception e)
        {
            return new CompareRun(name, sw.ElapsedMilliseconds, [], e.Message);
        }
    }));

    var (gcp, dbx) = (runs[0], runs[1]);
    var differences = gcp.Signals.Select(g => g.AssetId).Union(dbx.Signals.Select(d => d.AssetId)).Order()
        .Select(id => Diff(id, gcp.Signals.FirstOrDefault(s => s.AssetId == id), dbx.Signals.FirstOrDefault(s => s.AssetId == id)))
        .OfType<SignalDifference>()
        .ToList();

    return Results.Ok(new
    {
        // identical = same answer; sameData = both platforms had refreshed to the same hours
        identical = gcp.Error is null && dbx.Error is null && differences.Count == 0,
        sameData = differences.All(d => d.Reason != "timing"),
        differences,
        runs,
    });
});

// Ops: assistant metrics (7 days, from the audit log in BigQuery) and freshness + query time of both platforms
api.MapGet("/ops", async (OpsService ops, CancellationToken ct) => Results.Ok(await ops.ReportAsync(ct)));

// Unknown /api paths are real 404s; every other unknown path is a page of the React app
app.MapFallback("/api/{**rest}", () => Results.Problem("Unknown API endpoint", statusCode: 404));
app.MapFallbackToFile("index.html");

app.Run();

// ---------------------------------------------------------------------------

async Task<IResult> Run(HttpContext ctx, string? backend, Func<IGoldStore, Task<IResult>> action)
{
    var name = (backend ?? defaultBackend).ToLowerInvariant();
    if (!backends.Contains(name))
        return Results.Problem($"Unknown backend '{backend}'. Use gcp or databricks.", statusCode: 400);

    var store = ctx.RequestServices.GetRequiredKeyedService<IGoldStore>(name);
    var sw = Stopwatch.StartNew();
    try
    {
        var result = await action(store);
        ctx.Response.Headers["X-PegWatch-Backend"] = name;
        ctx.Response.Headers["X-Query-Ms"] = sw.ElapsedMilliseconds.ToString();
        return result;
    }
    catch (OperationCanceledException) when (ctx.RequestAborted.IsCancellationRequested)
    {
        return Results.StatusCode(499); // the visitor closed the request: not an error
    }
    catch (Exception e) when (e is not OperationCanceledException)
    {
        app.Logger.LogError(e, "Query failed on {Backend}", name);
        return Results.Problem($"{name} query failed: {e.Message}", statusCode: 502);
    }
}

static Task<IResult> Bad(string message) => Task.FromResult(Results.Problem(message, statusCode: 400));

static bool ValidId(string id) => Regex.IsMatch(id, "^[a-z0-9_-]{1,20}$");

static int Clamp(int? value, int fallback, int max) => Math.Clamp(value ?? fallback, 1, max);

// Classify a disagreement: missing on one side, different data version (timing), or a real difference
static SignalDifference? Diff(string id, SignalDto? g, SignalDto? d)
{
    if (g is null || d is null)
        return new(id, "missing", g is null ? "not returned by gcp" : "not returned by databricks");
    if (g.PredictionTs != d.PredictionTs || g.RiskHour != d.RiskHour)
        return new(id, "timing", FormattableString.Invariant(
            $"gcp scored {g.PredictionTs:HH:mm} / risk hour {g.RiskHour:HH:mm}, databricks {d.PredictionTs:HH:mm} / {d.RiskHour:HH:mm} (UTC): refreshed at different times"));
    var same = g.Status == d.Status && g.RuleDepeg == d.RuleDepeg && g.IndexWarning == d.IndexWarning
               && Math.Abs((g.DepegScore ?? 0) - (d.DepegScore ?? 0)) < 0.001
               && Math.Abs((g.CurrentDevBps ?? 0) - (d.CurrentDevBps ?? 0)) < 0.05;
    return same ? null : new(id, "result", FormattableString.Invariant(
        $"same hours, different answer: gcp {g.Status} {g.DepegScore} / {g.CurrentDevBps} bps, databricks {d.Status} {d.DepegScore} / {d.CurrentDevBps} bps"));
}

internal sealed record CompareRun(string Backend, long Ms, IReadOnlyList<SignalDto> Signals, string? Error);

/// <summary>Exposed so the test project can use WebApplicationFactory later.</summary>
public partial class Program;
