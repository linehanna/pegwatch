namespace PegWatch.Api.Domain;

public sealed record AssetDto(
    string AssetId, string Symbol, string Name, string AssetType,
    string? PegCurrency, string? Issuer, bool? MicaAuthorised);

public sealed record PricePointDto(
    DateTimeOffset TsMinute, decimal PriceUsd, decimal? PriceInPeg, double? PegDeviationBps, string Source);

public sealed record RiskDto(
    string AssetId, DateTimeOffset TsHour, double? AvgPegDevBps, double? MaxAbsPegDevBps, long RiskScore, string RiskLevel);

public sealed record AlertDto(
    string AlertId, string? AssetId, string? PaymentId, DateTimeOffset Ts,
    string AlertType, string Severity, double? MetricValue, double? Threshold);

public sealed record DepegPredictionDto(
    string AssetId, DateTimeOffset Ts, double DepegScore, bool PredictedDepeg, double Threshold, string ModelVersion);

public sealed record FreshnessDto(string Data, DateTimeOffset? Newest, long? AgeMinutes, bool IsStale);

/// <summary>Signal status, most severe first.</summary>
public enum SignalStatus { Depeg, OffPeg, EarlyWarning, Normal, NoData }

/// <summary>
/// The decision view for one stablecoin: the rule watches the LEVEL of the deviation,
/// the stress index catches fast BUILD-UPS (see shared/ml/depeg_model.md).
/// </summary>
public sealed record SignalDto(
    string AssetId,
    SignalStatus Status,
    string Explanation,
    double? CurrentDevBps,
    bool RuleDepeg,
    string? RuleSeverity,
    bool IndexWarning,
    double? DepegScore,
    double? Threshold,
    DateTimeOffset? AsOf,
    /// <summary>Hour-end of the latest stress-index score: which data version this is.</summary>
    DateTimeOffset? PredictionTs,
    /// <summary>Start of the latest risk hour (can be the current, unfinished hour).</summary>
    DateTimeOffset? RiskHour);

/// <summary>Why two platforms disagree about one asset.</summary>
public sealed record SignalDifference(string AssetId, string Reason, string Detail);
