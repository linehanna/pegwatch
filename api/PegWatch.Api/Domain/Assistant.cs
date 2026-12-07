using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using PegWatch.Api.Data;

namespace PegWatch.Api.Domain;

// ---------------------------------------------------------------------------
// The alert assistant. Responsible-AI rules, enforced in code:
//   1. It explains and RECOMMENDS; it never acts. A human approves or rejects.
//   2. It only sees facts PegWatch computed, and the facts are shown next to the answer.
//   3. Its recommendation must be one of a fixed set; anything else is rejected.
//   4. If the model is unavailable, a clearly labelled rule-based explanation is returned instead.
//   4b. Every figure in the answer is fact-checked against the facts (Grounding.cs); a figure that is not
//      found is shown to the officer, and the answer's confidence drops to low.
//   5. Every explanation served and every human decision is written to the audit log
//      (Cloud Logging on Cloud Run), linked by the explanation id.
// Only public market data and fictional bank data are sent: Gemini's free tier may use prompts
// to improve Google's products, so nothing personal or confidential may ever go in.
// ---------------------------------------------------------------------------

public sealed class AssistantOptions
{
    /// <summary>Gemini API key (Google AI Studio). Empty = rule-based explanations only.</summary>
    public string ApiKey { get; set; } = "";
    /// <summary>First choice. Flash-Lite answers in ~2 s; the facts are small and the output schema is strict,
    /// so the larger Flash model adds latency (and 503s on the free tier) without a better answer.</summary>
    public string Model { get; set; } = "gemini-flash-lite-latest";
    /// <summary>Tried when the main model is overloaded (503), rate-limited (429) or slow.</summary>
    public string FallbackModel { get; set; } = "gemini-flash-latest";
    public string BaseUrl { get; set; } = "https://generativelanguage.googleapis.com/v1beta";
    /// <summary>Same asset + same data hour + same backend → reuse the explanation (saves free-tier quota).</summary>
    public int CacheMinutes { get; set; } = 30;
}

public static class Recommendations
{
    public static readonly string[] All = ["monitor", "hold", "reduce", "exit"];
}

public sealed record Explanation(
    string Summary,
    IReadOnlyList<string> WhatHappened,
    string LikelyCause,
    string Recommendation,
    string Rationale,
    string Confidence,
    IReadOnlyList<string> Caveats);

public sealed record AssistantAnswer(
    string Id, string AssetId, string Backend, string GeneratedBy, string Model, long Ms,
    DateTimeOffset CreatedAt, Explanation Explanation, JsonObject Facts, GroundingReport Grounding);

public sealed record DecisionRequest(string ExplanationId, string AssetId, string Backend, string Recommendation,
                                     string Decision, string? Note, string? Officer = null);

/// <summary>Status: "final", or "pending_second_approval" when the action needs four eyes (see FourEyes.cs).</summary>
public sealed record DecisionLogged(string DecisionId, DateTimeOffset LoggedAt, string Decision, string Recommendation,
                                    string Officer = "", string Status = "final");

public sealed class AssistantService(
    GoldService gold, IHttpClientFactory http, IMemoryCache cache, IOptions<AssistantOptions> options,
    TimeProvider clock, ILogger<AssistantService> log)
{
    public const string HttpClientName = "gemini";
    private readonly AssistantOptions _opt = options.Value;

    public bool ModelConfigured => !string.IsNullOrWhiteSpace(_opt.ApiKey);

    public async Task<AssistantAnswer?> ExplainAsync(IGoldStore store, string assetId, CancellationToken ct)
    {
        var facts = await BuildFactsAsync(store, assetId, ct);
        if (facts is null) return null;

        var key = $"assist|{store.Name}|{assetId}|{facts["signal"]?["dataUpTo"]}|{_opt.Model}";
        if (cache.TryGetValue(key, out AssistantAnswer? cached) && cached is not null)
        {
            LogExplanation(cached, cached: true);
            return cached;
        }

        var sw = System.Diagnostics.Stopwatch.StartNew();
        Explanation explanation;
        string by, model;
        if (ModelConfigured)
        {
            try
            {
                (explanation, model) = await AskWithFallbackAsync(facts, ct);
                by = "gemini";
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                log.LogWarning("Gemini unavailable for {Asset}; falling back to rules: {Reason}", assetId, ex.Message);
                explanation = RuleBased(facts, "The AI model was unavailable");
                (by, model) = ("rules", "rule-based fallback");
            }
        }
        else
        {
            explanation = RuleBased(facts, "No AI model is configured");
            (by, model) = ("rules", "rule-based fallback");
        }

        var grounding = Grounding.Check(explanation, facts);
        if (!grounding.AllFound)
        {
            log.LogWarning("Fact-check: {Count} figure(s) in the {Model} answer for {Asset} not found in the facts: {Figures}",
                grounding.NotFound.Count, model, assetId, string.Join(", ", grounding.NotFound));
            explanation = FlagUngrounded(explanation, grounding);
        }

        var answer = new AssistantAnswer(Guid.NewGuid().ToString("N")[..12], assetId, store.Name, by, model,
            sw.ElapsedMilliseconds, clock.GetUtcNow(), explanation, facts, grounding);
        // Only cache real model answers: a fallback should be retried soon
        if (by == "gemini") cache.Set(key, answer, TimeSpan.FromMinutes(_opt.CacheMinutes));
        LogExplanation(answer, cached: false);
        return answer;
    }

    /// <summary>What the assistant told the desk, so a later decision can be traced back to it.</summary>
    private void LogExplanation(AssistantAnswer a, bool cached) =>
        log.LogInformation(
            "AUDIT assistant_explanation {ExplanationId} asset={AssetId} backend={Backend} by={GeneratedBy} " +
            "model={Model} recommendation={Recommendation} confidence={Confidence} " +
            "figures_checked={Checked} figures_not_found={NotFound} ms={Ms} cached={Cached}",
            a.Id, a.AssetId, a.Backend, a.GeneratedBy, a.Model, a.Explanation.Recommendation,
            a.Explanation.Confidence, a.Grounding.Checked, a.Grounding.NotFound.Count, cached ? 0 : a.Ms, cached);

    /// <summary>An answer with unverifiable figures is never silently passed on: it is flagged and downgraded.</summary>
    internal static Explanation FlagUngrounded(Explanation e, GroundingReport g) => e with
    {
        Confidence = "low",
        Caveats = [$"Fact-check: {g.NotFound.Count} of {g.Checked} figures are not in the facts " +
                   $"({string.Join(", ", g.NotFound)}). Check them before acting; confidence lowered to low.", .. e.Caveats],
    };

    /// <summary>Human decision → audit log. On Cloud Run, JSON logs land in Cloud Logging (append-only for the app).</summary>
    /// The officer is a name picked in the browser (a demo desk roster, not authentication).
    public DecisionLogged LogDecision(DecisionRequest d, string? clientIp)
    {
        var officer = d.Officer ?? "unknown";
        var status = Desk.NeedsSecondApproval(d.Recommendation) ? "pending_second_approval" : "final";
        var logged = new DecisionLogged(Guid.NewGuid().ToString("N")[..12], clock.GetUtcNow(), d.Decision, d.Recommendation,
                                        officer, status);
        // Free-text note last but one: the replay in FourEyes.cs reads it up to the final " client="
        log.LogInformation(
            "AUDIT assistant_decision {DecisionId} explanation={ExplanationId} asset={AssetId} backend={Backend} " +
            "recommendation={Recommendation} decision={Decision} officer={Officer} four_eyes={FourEyes} note={Note} client={Client}",
            logged.DecisionId, d.ExplanationId, d.AssetId, d.Backend, d.Recommendation, d.Decision,
            officer, status == "final" ? "not_required" : "pending", Clean(d.Note), clientIp ?? "unknown");
        return logged;
    }

    /// <summary>Notes are free text from the public: one line, max 280 characters.</summary>
    internal static string Clean(string? note) =>
        note is null ? "" : new string(note.Select(c => char.IsControl(c) ? ' ' : c).Take(280).ToArray()).Trim();

    // -----------------------------------------------------------------------
    // Facts: everything the model may use, computed by PegWatch on the selected platform
    // -----------------------------------------------------------------------

    internal async Task<JsonObject?> BuildFactsAsync(IGoldStore store, string assetId, CancellationToken ct)
    {
        var signalsTask = gold.SignalsAsync(store, ct);
        var historyTask = gold.DepegHistoryAsync(store, assetId, 24, ct);
        var devTask = gold.RiskHistoryAsync(store, assetId, 24, ct);
        var alertsTask = gold.AlertsAsync(store, 48, "DEPEG", ct);
        var assetsTask = gold.AssetsAsync(store, ct);
        await Task.WhenAll(signalsTask, historyTask, devTask, alertsTask, assetsTask);

        var s = signalsTask.Result.FirstOrDefault(x => x.AssetId == assetId);
        if (s is null) return null;
        var asset = assetsTask.Result.FirstOrDefault(a => a.AssetId == assetId);
        var alerts = alertsTask.Result.Where(a => a.AssetId == assetId).ToList();
        var now = clock.GetUtcNow();

        return new JsonObject
        {
            ["asOfUtc"] = now.ToString("yyyy-MM-dd HH:mm 'UTC' (dddd)", CultureInfo.InvariantCulture),
            ["asset"] = new JsonObject
            {
                ["id"] = assetId,
                ["name"] = asset?.Name,
                ["pegCurrency"] = asset?.PegCurrency,
                ["issuer"] = asset?.Issuer,
                ["issuerInEsmaMicaRegister"] = asset?.MicaAuthorised,
            },
            ["signal"] = new JsonObject
            {
                ["status"] = s.Status.ToString(),
                ["deviationBpsLastCompleteHour"] = s.CurrentDevBps,
                ["ruleAlertActive"] = s.RuleDepeg,
                ["ruleSeverity"] = s.RuleSeverity,
                ["stressIndex"] = s.DepegScore,
                ["stressThreshold"] = s.Threshold,
                ["stressIndexWarning"] = s.IndexWarning,
                ["ruleBasedExplanation"] = s.Explanation,
                ["dataUpTo"] = s.PredictionTs?.ToString("yyyy-MM-ddTHH:mm'Z'", CultureInfo.InvariantCulture),
            },
            ["last24h"] = new JsonObject
            {
                ["hourlyDeviationBps"] = new JsonArray(devTask.Result.Select(r => (JsonNode)new JsonObject
                {
                    ["hourStartUtc"] = r.TsHour.ToString("ddd HH:mm", CultureInfo.InvariantCulture),
                    ["bps"] = r.AvgPegDevBps is { } v ? Math.Round(v, 1) : null,
                }).ToArray()),
                ["hourlyStressIndex"] = new JsonArray(historyTask.Result.Select(p => (JsonNode)new JsonObject
                {
                    ["hourEndUtc"] = p.Ts.ToString("ddd HH:mm", CultureInfo.InvariantCulture),
                    ["score"] = Math.Round(p.DepegScore, 2),
                    ["warning"] = p.PredictedDepeg,
                }).ToArray()),
                ["depegRuleAlerts48h"] = alerts.Count,
                ["maxConfirmedDeviation48hBps"] = alerts.Count == 0 ? null : Math.Round(alerts.Max(a => a.MetricValue ?? 0), 1),
            },
            // Worked out here, so the model never has to do arithmetic (and every figure it quotes can be checked)
            ["decisionFigures"] = DecisionFigures(s.CurrentDevBps),
            ["bankPolicy"] = new JsonObject
            {
                ["treasury"] = "10 million coins (fictional bank)",
                ["riskLimit"] = "never more than 100 bps (1%) under water",
                ["tradingCost"] = "5 bps spread + 0.1 x |deviation| in bps of slippage",
                ["ruleLevels"] = "confirmed deviation >= 25 bps = off peg (MEDIUM), >= 50 bps = depeg (HIGH)",
                ["stressIndex"] = "mean of 7 standardised stress signals vs calm 2022; threshold = 99th percentile of calm hours; it measures the BUILD-UP of stress, not the level",
            },
            ["knownDataCaveats"] = new JsonArray(
                "EUR stablecoins are priced via a EUR/USD reference. FX markets close at weekends; PegWatch has observed a weekend 'depeg' of EURC (-40 to -50 bps) that disappeared when FX reopened, so a weekend EUR deviation may be a reference-rate artefact.",
                "Prices are hourly aggregates of Coinbase 1-minute candles or CoinGecko 5-minute points; one bad print is ignored by the confirmed-deviation rule."),
        };
    }

    /// <summary>The bank-policy arithmetic for exiting now, so the model can quote it instead of computing it.</summary>
    internal static JsonObject DecisionFigures(double? devBps)
    {
        if (devBps is not { } dev) return new JsonObject { ["note"] = "no deviation measured in the last complete hour" };
        var underWater = Math.Max(0, -dev);
        var cost = 5 + 0.1 * Math.Abs(dev);
        return new JsonObject
        {
            ["underWaterBps"] = Math.Round(underWater, 1),
            ["headroomToRiskLimitBps"] = Math.Round(100 - underWater, 1),
            ["tradingCostToExitNowBps"] = Math.Round(cost, 1),
            ["totalCostIfExitNowBps"] = Math.Round(underWater + cost, 1),
        };
    }

    // -----------------------------------------------------------------------
    // Gemini (Google AI Studio, generateContent with a JSON response schema)
    // -----------------------------------------------------------------------

    internal const string SystemPrompt = """
        You are the alert assistant on a bank's stablecoin risk desk (a fictional bank in a portfolio project).
        A human risk officer makes every decision; you explain and recommend, you never act.
        Rules:
        - Use ONLY the facts in the user message. Never invent prices, events, news or numbers. If the facts do not
          show the cause, say the cause is uncertain and list the possibilities the facts support.
        - Quote numbers exactly as given (bps = basis points, 0.01%). Do not calculate new figures: the costs and
          headroom you need are in decisionFigures. Every figure you write is checked against the facts.
        - Recommend exactly one of: monitor, hold, reduce, exit. Judge against the bank's risk limit and trading cost:
          exits are cheap early and expensive in a crash; never recommend trading on a known data artefact without saying so.
        - Consider the known data caveats and the day of the week.
        - Plain English for a risk officer, short sentences. No investment advice to the public; this is an internal desk tool.
        """;

    /// <summary>
    /// Free-tier models are often "experiencing high demand" (503), rate-limited (429) or simply slow.
    /// Plan: main model → (2 s pause) main model again → fallback model, each attempt capped at 10 s.
    /// Measured on Cloud Run: Flash-Lite answers in ~2 s and its 503s clear within seconds, while the larger
    /// Flash model often hangs past 20 s on the free tier. So the quick model gets the second chance, not Flash.
    /// A busy or slow model never blocks the visitor for long, and any other error fails at once.
    /// </summary>
    private static readonly TimeSpan AttemptTimeout = TimeSpan.FromSeconds(10);

    private async Task<(Explanation, string)> AskWithFallbackAsync(JsonObject facts, CancellationToken ct)
    {
        var plan = new[] { _opt.Model, _opt.Model, _opt.FallbackModel }
            .Where(m => !string.IsNullOrWhiteSpace(m)).ToList();
        Exception? last = null;
        for (var i = 0; i < plan.Count; i++)
        {
            if (i == 1) await Task.Delay(TimeSpan.FromSeconds(2), ct); // a 503 usually clears within seconds
            using var attempt = CancellationTokenSource.CreateLinkedTokenSource(ct);
            attempt.CancelAfter(AttemptTimeout);
            try
            {
                return (Validate(await AskGeminiAsync(plan[i], facts, attempt.Token)), plan[i]);
            }
            catch (GeminiBusyException ex)
            {
                last = ex;
                log.LogInformation("Gemini {Model} busy ({Status}), trying the next option", plan[i], ex.Status);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                // Our own per-attempt cap, not the visitor leaving: treat a slow model like a busy one
                last = new TimeoutException($"Gemini {plan[i]} did not answer within {AttemptTimeout.TotalSeconds:0} s");
                log.LogInformation("Gemini {Model} timed out, trying the next option", plan[i]);
            }
        }
        throw last ?? new InvalidOperationException("No Gemini model configured");
    }

    private sealed class GeminiBusyException(int status, string message) : Exception(message)
    {
        public int Status { get; } = status;
    }

    private async Task<Explanation> AskGeminiAsync(string model, JsonObject facts, CancellationToken ct)
    {
        var body = new JsonObject
        {
            ["systemInstruction"] = new JsonObject { ["parts"] = new JsonArray(new JsonObject { ["text"] = SystemPrompt }) },
            ["contents"] = new JsonArray(new JsonObject
            {
                ["role"] = "user",
                ["parts"] = new JsonArray(new JsonObject
                {
                    ["text"] = "Explain the current situation for this stablecoin and recommend an action.\nFACTS (JSON):\n" +
                               facts.ToJsonString(new JsonSerializerOptions { WriteIndented = true }),
                }),
            }),
            ["generationConfig"] = new JsonObject
            {
                ["temperature"] = 0.2,
                ["responseMimeType"] = "application/json",
                ["responseSchema"] = ResponseSchema(),
            },
        };

        var client = http.CreateClient(HttpClientName);
        using var req = new HttpRequestMessage(HttpMethod.Post,
            $"{_opt.BaseUrl.TrimEnd('/')}/models/{Uri.EscapeDataString(model)}:generateContent");
        req.Headers.Add("x-goog-api-key", _opt.ApiKey);
        req.Content = new StringContent(body.ToJsonString(), System.Text.Encoding.UTF8, "application/json");
        using var resp = await client.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        var snippet = text[..Math.Min(300, text.Length)];
        if ((int)resp.StatusCode is 503 or 429) throw new GeminiBusyException((int)resp.StatusCode, $"Gemini {(int)resp.StatusCode}: {snippet}");
        if (!resp.IsSuccessStatusCode) throw new HttpRequestException($"Gemini {(int)resp.StatusCode}: {snippet}");
        return Parse(ExtractText(text));
    }

    internal static string ExtractText(string geminiResponse)
    {
        var parts = JsonNode.Parse(geminiResponse)?["candidates"]?[0]?["content"]?["parts"]?.AsArray()
                    ?? throw new InvalidOperationException("Gemini returned no candidates (blocked or empty)");
        // Thinking models may return several parts; the answer is the text that is not a thought
        return string.Concat(parts.Where(p => p?["thought"]?.GetValue<bool>() != true).Select(p => p?["text"]?.GetValue<string>() ?? ""));
    }

    internal static Explanation Parse(string json)
    {
        var o = JsonNode.Parse(json)?.AsObject() ?? throw new InvalidOperationException("Model answer is not a JSON object");
        static IReadOnlyList<string> List(JsonNode? n) =>
            n is JsonArray a ? a.Select(x => x?.GetValue<string>() ?? "").Where(x => x.Length > 0).ToList() : [];
        string Str(string k) => o[k]?.GetValue<string>()?.Trim() ?? "";
        return new Explanation(Str("summary"), List(o["whatHappened"]), Str("likelyCause"),
            Str("recommendation").ToLowerInvariant(), Str("rationale"), Str("confidence").ToLowerInvariant(), List(o["caveats"]));
    }

    /// <summary>Reject answers that break the contract instead of showing them.</summary>
    internal static Explanation Validate(Explanation e)
    {
        if (!Recommendations.All.Contains(e.Recommendation))
            throw new InvalidOperationException($"Recommendation '{e.Recommendation}' is not one of {string.Join(", ", Recommendations.All)}");
        if (string.IsNullOrWhiteSpace(e.Summary) || string.IsNullOrWhiteSpace(e.Rationale))
            throw new InvalidOperationException("Model answer is missing a summary or rationale");
        var confidence = e.Confidence is "low" or "medium" or "high" ? e.Confidence : "low";
        return e with { Confidence = confidence, Caveats = [.. e.Caveats, "AI-generated from the facts shown; may be wrong. The decision is yours."] };
    }

    private static JsonObject ResponseSchema()
    {
        static JsonObject Str(string d) => new() { ["type"] = "STRING", ["description"] = d };
        static JsonObject Arr(string d) => new() { ["type"] = "ARRAY", ["description"] = d, ["items"] = new JsonObject { ["type"] = "STRING" } };
        return new JsonObject
        {
            ["type"] = "OBJECT",
            ["properties"] = new JsonObject
            {
                ["summary"] = Str("One or two sentences: the situation right now"),
                ["whatHappened"] = Arr("2-4 short bullet points, each grounded in the facts"),
                ["likelyCause"] = Str("Most likely cause given the facts, or 'uncertain' with the options"),
                ["recommendation"] = new JsonObject { ["type"] = "STRING", ["enum"] = new JsonArray("monitor", "hold", "reduce", "exit") },
                ["rationale"] = Str("Why this action, referring to the risk limit and trading cost"),
                ["confidence"] = new JsonObject { ["type"] = "STRING", ["enum"] = new JsonArray("low", "medium", "high") },
                ["caveats"] = Arr("What could make this wrong"),
            },
            ["required"] = new JsonArray("summary", "whatHappened", "likelyCause", "recommendation", "rationale", "confidence", "caveats"),
        };
    }

    // -----------------------------------------------------------------------
    // Fallback: deterministic, from the same facts. Clearly labelled, never pretends to be AI.
    // -----------------------------------------------------------------------

    internal static Explanation RuleBased(JsonObject facts, string why)
    {
        var sig = facts["signal"]!;
        var status = sig["status"]?.GetValue<string>() ?? "NoData";
        var dev = sig["deviationBpsLastCompleteHour"]?.GetValue<double>();
        var peg = facts["asset"]?["pegCurrency"]?.GetValue<string>();
        var weekend = facts["asOfUtc"]?.GetValue<string>() is { } t && (t.Contains("Saturday") || t.Contains("Sunday"));
        var rec = status switch { "Depeg" => "exit", "OffPeg" => "reduce", "EarlyWarning" => "monitor", _ => "hold" };
        var caveats = new List<string> { $"{why}: this is PegWatch's rule-based summary, not an AI explanation." };
        if (peg == "EUR" && weekend) caveats.Add("Weekend + EUR coin: the deviation may come from the EUR/USD reference while FX markets are closed.");
        return new Explanation(
            Summary: sig["ruleBasedExplanation"]?.GetValue<string>() ?? "No explanation available.",
            WhatHappened: [$"Status: {status}", $"Deviation last complete hour: {(dev is null ? "n/a" : dev.Value.ToString("0.0", CultureInfo.InvariantCulture) + " bps")}"],
            LikelyCause: "Not assessed (rule-based mode).",
            Recommendation: rec,
            Rationale: rec switch
            {
                "exit" => "Confirmed deviation at the depeg level; the risk limit is at stake.",
                "reduce" => "Off peg: reducing early is cheaper than exiting in a crash.",
                "monitor" => "Stress is building near the peg; watch the next hours.",
                _ => "Within normal range.",
            },
            Confidence: "low",
            Caveats: caveats);
    }
}
