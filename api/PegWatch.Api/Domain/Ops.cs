using System.Diagnostics;
using Microsoft.Extensions.Caching.Memory;
using PegWatch.Api.Data;

namespace PegWatch.Api.Domain;

/// <summary>Ops view: is the AI assistant behaving, and is each data platform fresh and answering?</summary>
public sealed record OpsReport(DateTimeOffset GeneratedAt, AiStats? Ai, string? AiNote, IReadOnlyList<PlatformHealth> Platforms);

/// <summary>Assistant metrics over the last 7 days, from the audit log lines exported to BigQuery.</summary>
public sealed record AiStats(
    long Explanations, long Cached, long Fallbacks, long Checked, long Flagged,
    long? P50Ms, long? P95Ms, long Decisions, long Approved, DateTimeOffset? LastEvent,
    IReadOnlyList<AiDay> Days)
{
    /// <summary>Share of fresh (non-cached) explanations that had to use the rule-based fallback.</summary>
    public double? FallbackRate => Explanations - Cached is var fresh and > 0 ? (double)Fallbacks / fresh : null;
    /// <summary>Share of fact-checked AI answers in which every figure was found in the facts.</summary>
    public double? FactCheckPassRate => Checked > 0 ? (double)(Checked - Flagged) / Checked : null;
    public double? ApprovalRate => Decisions > 0 ? (double)Approved / Decisions : null;

    public string Status =>
        Explanations == 0 ? "none"
        : FallbackRate > 0.2 || FactCheckPassRate < 0.9 || P95Ms > 15_000 ? "warn"
        : "ok";
}

public sealed record AiDay(DateOnly Day, long Explanations, long Fallbacks, long Flagged, long Decisions);

public sealed record PlatformHealth(string Backend, string Status, long QueryMs, int Stale, IReadOnlyList<FreshnessDto> Freshness, string? Error);

public sealed class OpsService(GoldService gold, IServiceProvider sp, IMemoryCache cache, TimeProvider clock, ILogger<OpsService> log)
{
    /// <summary>Cloud Logging sink table (partitioned): Cloud Run stdout lines that start with AUDIT.</summary>
    internal const string AuditTable = "{ops}.run_googleapis_com_stdout";

    // Parsed with regular expressions from the message text, so the SQL does not depend on how the sink names
    // the structured fields. Same format as AssistantService writes (tested there).
    internal const string AiSql = """
        WITH lines AS (
          SELECT timestamp AS ts, jsonPayload.message AS m
          FROM `{table}`
          WHERE timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
            AND STARTS_WITH(jsonPayload.message, 'AUDIT ')
        ),
        x AS (
          SELECT ts,
            REGEXP_EXTRACT(m, r'^AUDIT (\w+)') AS kind,
            REGEXP_EXTRACT(m, r' by=(\w+)') AS by_,
            SAFE_CAST(REGEXP_EXTRACT(m, r' ms=(\d+)') AS INT64) AS ms,
            REGEXP_EXTRACT(m, r' cached=(\w+)') AS cached,
            SAFE_CAST(REGEXP_EXTRACT(m, r' figures_not_found=(\d+)') AS INT64) AS not_found,
            REGEXP_EXTRACT(m, r' decision=(\w+)') AS decision
          FROM lines
        ),
        e AS (SELECT * FROM x WHERE kind = 'assistant_explanation'),
        d AS (SELECT * FROM x WHERE kind = 'assistant_decision')
        SELECT 'total' AS row_type, CAST(NULL AS DATE) AS day,
          (SELECT COUNT(*) FROM e) AS explanations,
          (SELECT COUNTIF(cached = 'True') FROM e) AS cached,
          (SELECT COUNTIF(by_ = 'rules' AND cached = 'False') FROM e) AS fallbacks,
          (SELECT COUNTIF(by_ = 'gemini' AND cached = 'False' AND not_found IS NOT NULL) FROM e) AS checked,
          (SELECT COUNTIF(by_ = 'gemini' AND cached = 'False' AND not_found > 0) FROM e) AS flagged,
          (SELECT APPROX_QUANTILES(ms, 100)[SAFE_OFFSET(50)] FROM e WHERE cached = 'False') AS p50_ms,
          (SELECT APPROX_QUANTILES(ms, 100)[SAFE_OFFSET(95)] FROM e WHERE cached = 'False') AS p95_ms,
          (SELECT COUNT(*) FROM d) AS decisions,
          (SELECT COUNTIF(decision = 'approved') FROM d) AS approved,
          (SELECT MAX(ts) FROM x) AS last_event
        UNION ALL
        SELECT 'day', DATE(ts),
          COUNTIF(kind = 'assistant_explanation'), NULL,
          COUNTIF(kind = 'assistant_explanation' AND by_ = 'rules' AND cached = 'False'), NULL,
          COUNTIF(kind = 'assistant_explanation' AND cached = 'False' AND not_found > 0), NULL, NULL,
          COUNTIF(kind = 'assistant_decision'), NULL, NULL
        FROM x
        GROUP BY DATE(ts)
        ORDER BY row_type DESC, day
        """;

    private static readonly string[] Backends = ["gcp", "databricks"];

    /// <summary>Cached for a minute: the page polls, the warehouses should not.</summary>
    public Task<OpsReport> ReportAsync(CancellationToken ct) =>
        cache.GetOrCreateAsync("ops-report", async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(1);
            var aiTask = AiAsync(ct);
            var platformsTask = Task.WhenAll(Backends.Select(b => PlatformAsync(b, ct)));
            var (ai, note) = await aiTask;
            return new OpsReport(clock.GetUtcNow(), ai, note, await platformsTask);
        })!;

    private async Task<(AiStats?, string?)> AiAsync(CancellationToken ct)
    {
        try
        {
            var rows = await sp.GetRequiredKeyedService<IGoldStore>("gcp")
                .QueryAsync(AiSql.Replace("{table}", AuditTable), [], ct);
            return (ToStats(rows), null);
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            // Before the first audit line is exported the sink has not created the table yet
            if (e.Message.Contains("Not found: Table", StringComparison.OrdinalIgnoreCase))
                return (null, "No assistant activity exported yet. Use “Explain with AI” once and check back in a minute.");
            log.LogWarning(e, "Ops: assistant metrics unavailable");
            return (null, "Assistant metrics are unavailable right now.");
        }
    }

    internal static AiStats ToStats(IReadOnlyList<Row> rows)
    {
        var t = rows.FirstOrDefault(r => r.String("row_type") == "total");
        long L(string c) => t?[c] is null ? 0 : t.Long(c);
        long? N(string c) => t?[c] is null ? null : t.Long(c);

        var days = rows.Where(r => r.String("row_type") == "day" && r["day"] is not null)
            .Select(r => new AiDay(DateOnly.FromDateTime(r.Timestamp("day").UtcDateTime), r.Long("explanations"),
                                   r.Long("fallbacks"), r.Long("flagged"), r.Long("decisions")))
            .ToList();
        return new AiStats(L("explanations"), L("cached"), L("fallbacks"), L("checked"), L("flagged"),
            N("p50_ms"), N("p95_ms"), L("decisions"), L("approved"), t?.TimestampOrNull("last_event"), days);
    }

    private async Task<PlatformHealth> PlatformAsync(string backend, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            var f = await gold.FreshnessAsync(sp.GetRequiredKeyedService<IGoldStore>(backend), ct);
            var stale = f.Count(x => x.IsStale);
            return new PlatformHealth(backend, stale == 0 ? "ok" : "warn", sw.ElapsedMilliseconds, stale, f, null);
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            log.LogWarning(e, "Ops: {Backend} freshness query failed", backend);
            return new PlatformHealth(backend, "bad", sw.ElapsedMilliseconds, 0, [], e.Message);
        }
    }
}
