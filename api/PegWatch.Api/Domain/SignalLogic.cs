using System.Globalization;

namespace PegWatch.Api.Domain;

/// <summary>
/// Combines the rule-based DEPEG alert and the stress-index early warning into one status.
/// Pure function, so it is unit-tested and identical whichever backend supplied the data.
/// </summary>
public static class SignalLogic
{
    /// <param name="prediction">Latest depeg prediction for the asset (may be null).</param>
    /// <param name="risk">Latest hourly risk row (current deviation; may be null).</param>
    /// <param name="recentRuleAlert">Most recent DEPEG alert inside the "still active" window, or null.</param>
    public static SignalDto Combine(string assetId, DepegPredictionDto? prediction, RiskDto? risk, AlertDto? recentRuleAlert)
    {
        var ruleDepeg = recentRuleAlert is not null;
        var indexWarning = prediction?.PredictedDepeg ?? false;
        var asOf = new[] { prediction?.Ts, risk?.TsHour.AddHours(1), recentRuleAlert?.Ts.AddHours(1) }.Max();

        var (status, explanation) = (ruleDepeg, recentRuleAlert?.Severity, indexWarning) switch
        {
            (true, "HIGH", _) => (SignalStatus.Depeg,
                Inv($"Confirmed deviation {Bps(recentRuleAlert!.MetricValue)} (>= 50 bps). Treat as depegged.")),
            (true, _, true) => (SignalStatus.OffPeg,
                Inv($"Confirmed deviation {Bps(recentRuleAlert!.MetricValue)} and the stress index is rising: moving away from the peg.")),
            (true, _, false) => (SignalStatus.OffPeg,
                Inv($"Confirmed deviation {Bps(recentRuleAlert!.MetricValue)} (>= 25 bps), but no fast build-up right now.")),
            (false, _, true) => (SignalStatus.EarlyWarning,
                Inv($"Stress index {prediction!.DepegScore:0.00} >= {prediction.Threshold:0.00}: unusual build-up while still near the peg.")),
            _ when prediction is null && risk is null => (SignalStatus.NoData, "No recent data for this asset."),
            _ => (SignalStatus.Normal, "Within normal range."),
        };

        return new SignalDto(
            assetId, status, explanation,
            CurrentDevBps: risk?.AvgPegDevBps is { } d ? Math.Round(d, 1) : null,
            RuleDepeg: ruleDepeg,
            RuleSeverity: recentRuleAlert?.Severity,
            IndexWarning: indexWarning,
            DepegScore: prediction is null ? null : Math.Round(prediction.DepegScore, 3),
            Threshold: prediction is null ? null : Math.Round(prediction.Threshold, 4),
            AsOf: asOf,
            PredictionTs: prediction?.Ts,
            RiskHour: risk?.TsHour);
    }

    private static string Bps(double? v) => v is { } x ? Inv($"{x:0.0} bps") : "unknown";

    /// <summary>Always "32.1", never the machine's culture ("32,1" on a Swedish PC).</summary>
    private static string Inv(FormattableString s) => s.ToString(CultureInfo.InvariantCulture);
}
