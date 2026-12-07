using System.Collections.Concurrent;
using System.Text.RegularExpressions;
using PegWatch.Api.Data;

namespace PegWatch.Api.Domain;

// ---------------------------------------------------------------------------
// Four-eyes principle (segregation of duties) for the risk desk.
//
//   monitor / hold  → one officer decides
//   reduce          → a second, DIFFERENT officer must confirm
//   exit            → the second officer must be the head of market risk (higher authority)
//
// A decision that needs four eyes and is not confirmed within 24 hours lapses and must be decided again.
// The audit log is the source of truth: pending decisions are kept in memory (Cloud Run runs at most one
// instance) and rebuilt from the AUDIT lines in BigQuery (pegwatch_ops) after a cold start.
//
// Identity is a demo roster picked in the browser, NOT authentication. In a bank the officer would come
// from the identity provider (e.g. Entra ID via IAP) and the same rules would apply.
// ---------------------------------------------------------------------------

public sealed record Officer(string Id, string Name, string Role, bool HeadOfRisk);

public sealed record PendingDecision(
    string DecisionId, string ExplanationId, string AssetId, string Backend, string Action,
    string FirstOfficer, string Note, DateTimeOffset CreatedAt)
{
    public DateTimeOffset LapsesAt => CreatedAt + Desk.PendingLifetime;
    public string Requirement => Desk.Requirement(Action);
}

public sealed record SecondApprovalRequest(string Officer, string Outcome, string? Note);

public sealed record SecondApprovalLogged(string DecisionId, string AssetId, string Action, string FirstOfficer,
                                          string SecondOfficer, string Outcome, DateTimeOffset LoggedAt);

public static class Desk
{
    public static readonly TimeSpan PendingLifetime = TimeSpan.FromHours(24);

    /// <summary>The fictional bank's risk desk.</summary>
    public static readonly Officer[] Roster =
    [
        new("anna.lind", "Anna Lind", "Risk officer", false),
        new("johan.berg", "Johan Berg", "Risk officer", false),
        new("sara.ek", "Sara Ek", "Head of market risk", true),
    ];

    public static Officer? Find(string? id) => Roster.FirstOrDefault(o => o.Id == id);

    public static bool NeedsSecondApproval(string action) => action is "reduce" or "exit";

    public static string Requirement(string action) => action switch
    {
        "exit" => "Second approval by the head of market risk",
        "reduce" => "Second approval by a different officer",
        _ => "One officer",
    };

    /// <summary>Why this officer may not give the second approval, or null if they may.</summary>
    public static string? WhyNot(PendingDecision p, Officer second) =>
        second.Id == p.FirstOfficer ? "Four eyes: the second approver must be a different person than the first."
        : p.Action == "exit" && !second.HeadOfRisk ? "An exit needs the head of market risk as second approver."
        : null;

    // ---- Replay of the audit log -------------------------------------------------------------

    private static readonly Regex PendingLine = new(
        @"^AUDIT assistant_decision (?<id>[a-f0-9]{12}) explanation=(?<exp>\S*) asset=(?<asset>\S+) backend=(?<backend>\S+) " +
        @"recommendation=(?<action>\w+) decision=\w+ officer=(?<officer>\S+) four_eyes=pending note=(?<note>.*) client=\S+$",
        RegexOptions.Compiled);

    private static readonly Regex ResolvedLine = new(
        @"^AUDIT assistant_second_approval (?<id>[a-f0-9]{12}) ", RegexOptions.Compiled);

    /// <summary>
    /// Rebuild the open four-eyes decisions from audit lines (oldest first): every pending decision without a
    /// second-approval line that has not lapsed yet.
    /// </summary>
    public static IReadOnlyList<PendingDecision> Replay(IEnumerable<(DateTimeOffset Ts, string Message)> lines, DateTimeOffset now)
    {
        var open = new Dictionary<string, PendingDecision>();
        foreach (var (ts, m) in lines)
        {
            if (PendingLine.Match(m) is { Success: true } p)
                open[p.Groups["id"].Value] = new PendingDecision(p.Groups["id"].Value, p.Groups["exp"].Value,
                    p.Groups["asset"].Value, p.Groups["backend"].Value, p.Groups["action"].Value,
                    p.Groups["officer"].Value, p.Groups["note"].Value, ts);
            else if (ResolvedLine.Match(m) is { Success: true } r)
                open.Remove(r.Groups["id"].Value);
        }
        return open.Values.Where(p => p.LapsesAt > now).OrderBy(p => p.CreatedAt).ToList();
    }
}

public sealed class FourEyesService(IServiceProvider sp, TimeProvider clock, ILogger<FourEyesService> log)
{
    private readonly ConcurrentDictionary<string, PendingDecision> _pending = new();
    private readonly ConcurrentDictionary<string, byte> _resolved = new();
    private readonly SemaphoreSlim _restoreLock = new(1, 1);
    private DateTimeOffset? _restored;

    internal const string ReplaySql = """
        SELECT timestamp AS ts, jsonPayload.message AS m
        FROM `{ops}.run_googleapis_com_stdout`
        WHERE timestamp >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 25 HOUR)
          AND (STARTS_WITH(jsonPayload.message, 'AUDIT assistant_second_approval ')
               OR (STARTS_WITH(jsonPayload.message, 'AUDIT assistant_decision ')
                   AND STRPOS(jsonPayload.message, ' four_eyes=pending ') > 0))
        ORDER BY timestamp
        """;

    public void Add(DecisionRequest d, DecisionLogged logged) =>
        _pending[logged.DecisionId] = new PendingDecision(logged.DecisionId, d.ExplanationId, d.AssetId, d.Backend,
            d.Recommendation, logged.Officer, AssistantService.Clean(d.Note), logged.LoggedAt);

    public async Task<IReadOnlyList<PendingDecision>> PendingAsync(CancellationToken ct)
    {
        await RestoreAsync(ct);
        var now = clock.GetUtcNow();
        return _pending.Values.Where(p => p.LapsesAt > now && !_resolved.ContainsKey(p.DecisionId))
            .OrderBy(p => p.CreatedAt).ToList();
    }

    /// <summary>Second officer confirms or vetoes. Returns the logged result, or an error and its HTTP status.</summary>
    public async Task<(SecondApprovalLogged? Result, string? Error, int Status)> ResolveAsync(
        string decisionId, SecondApprovalRequest r, string? clientIp, CancellationToken ct)
    {
        if (Desk.Find(r.Officer) is not { } second) return (null, "Unknown officer", 400);
        if (r.Outcome is not ("confirmed" or "vetoed")) return (null, "Outcome must be 'confirmed' or 'vetoed'", 400);

        await RestoreAsync(ct);
        if (_resolved.ContainsKey(decisionId)) return (null, "This decision already has its second approval.", 409);
        if (!_pending.TryGetValue(decisionId, out var p) || p.LapsesAt <= clock.GetUtcNow())
            return (null, "No open four-eyes decision with this id (it may have lapsed after 24 hours).", 404);
        if (Desk.WhyNot(p, second) is { } why) return (null, why, 403);

        // Only one second approval per decision, even with two clicks at once
        if (!_resolved.TryAdd(decisionId, 0)) return (null, "This decision already has its second approval.", 409);
        _pending.TryRemove(decisionId, out _);

        var logged = new SecondApprovalLogged(decisionId, p.AssetId, p.Action, p.FirstOfficer, second.Id, r.Outcome, clock.GetUtcNow());
        log.LogInformation(
            "AUDIT assistant_second_approval {DecisionId} asset={AssetId} action={Action} first={First} second={Second} " +
            "outcome={Outcome} note={Note} client={Client}",
            decisionId, p.AssetId, p.Action, p.FirstOfficer, second.Id, r.Outcome, AssistantService.Clean(r.Note), clientIp ?? "unknown");
        return (logged, null, 200);
    }

    /// <summary>After a cold start, rebuild from BigQuery. Retried at most every 5 minutes if it fails.</summary>
    private async Task RestoreAsync(CancellationToken ct)
    {
        if (_restored is { } t && clock.GetUtcNow() - t < TimeSpan.FromMinutes(5) || _restored == DateTimeOffset.MaxValue) return;
        await _restoreLock.WaitAsync(ct);
        try
        {
            if (_restored == DateTimeOffset.MaxValue) return;
            var rows = await sp.GetRequiredKeyedService<IGoldStore>("gcp").QueryAsync(ReplaySql, [], ct);
            var lines = rows.Select(r => (r.Timestamp("ts"), r.String("m"))).ToList();
            foreach (var p in Desk.Replay(lines, clock.GetUtcNow()))
                if (!_resolved.ContainsKey(p.DecisionId)) _pending.TryAdd(p.DecisionId, p);
            // Second approvals given before this instance started are resolved too
            foreach (var (_, m) in lines)
                if (Regex.Match(m, @"^AUDIT assistant_second_approval (?<id>[a-f0-9]{12}) ") is { Success: true } x)
                {
                    _resolved.TryAdd(x.Groups["id"].Value, 0);
                    _pending.TryRemove(x.Groups["id"].Value, out _);
                }
            _restored = DateTimeOffset.MaxValue; // done for the life of this instance
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            if (!e.Message.Contains("Not found: Table", StringComparison.OrdinalIgnoreCase))
                log.LogWarning(e, "Four-eyes: could not replay the audit log; showing this instance's decisions only");
            _restored = clock.GetUtcNow(); // try again in 5 minutes
        }
        finally
        {
            _restoreLock.Release();
        }
    }
}
