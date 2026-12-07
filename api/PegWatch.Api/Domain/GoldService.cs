using PegWatch.Api.Data;

namespace PegWatch.Api.Domain;

/// <summary>
/// Gold-layer queries, written once in SQL that both BigQuery and Databricks accept
/// ({gold}/{silver} placeholders, @parameters, QUALIFY). The store decides where they run.
/// </summary>
public sealed class GoldService(TimeProvider clock)
{
    /// <summary>A rule DEPEG alert counts as "active" if it is from the last N hours.</summary>
    public const int RuleActiveHours = 2;

    private DateTimeOffset HoursAgo(int h) => clock.GetUtcNow().AddHours(-h);

    public async Task<IReadOnlyList<AssetDto>> AssetsAsync(IGoldStore store, CancellationToken ct) =>
        (await store.QueryAsync("""
            SELECT asset_id, symbol, name, asset_type, peg_currency, issuer, mica_authorised
            FROM {gold}.dim_asset
            ORDER BY asset_id
            """, [], ct))
        .Select(r => new AssetDto(r.String("asset_id"), r.String("symbol"), r.String("name"), r.String("asset_type"),
                                  r.StringOrNull("peg_currency"), r.StringOrNull("issuer"), r.BoolOrNull("mica_authorised")))
        .ToList();

    public async Task<IReadOnlyList<PricePointDto>> PricesAsync(IGoldStore store, string assetId, int hours, CancellationToken ct) =>
        (await store.QueryAsync("""
            SELECT ts_minute, price_usd, price_in_peg, peg_deviation_bps, source
            FROM {gold}.fct_price_minute
            WHERE asset_id = @asset_id AND ts_minute >= @since
            ORDER BY ts_minute
            LIMIT 10080
            """, [new("asset_id", assetId, ParamType.String), new("since", HoursAgo(hours), ParamType.Timestamp)], ct))
        .Select(r => new PricePointDto(r.Timestamp("ts_minute"), r.Decimal("price_usd"), r.DecimalOrNull("price_in_peg"),
                                       r.DoubleOrNull("peg_deviation_bps"), r.String("source")))
        .ToList();

    /// <param name="completeHoursOnly">
    /// true = ignore the current, unfinished hour. The decision view uses this, so its inputs are
    /// identical on both platforms (they refresh a few minutes apart) and consistent with the stress index.
    /// </param>
    public async Task<IReadOnlyList<RiskDto>> LatestRiskAsync(IGoldStore store, CancellationToken ct, bool completeHoursOnly = false)
    {
        List<QueryParam> p = [new("since", HoursAgo(48), ParamType.Timestamp)];
        var hourFilter = "";
        if (completeHoursOnly)
        {
            var now = clock.GetUtcNow();
            hourFilter = "AND ts_hour < @hour_start";
            p.Add(new("hour_start", new DateTimeOffset(now.Year, now.Month, now.Day, now.Hour, 0, 0, TimeSpan.Zero), ParamType.Timestamp));
        }
        return (await store.QueryAsync($"""
            SELECT asset_id, ts_hour, avg_peg_dev_bps, max_abs_peg_dev_bps, risk_score, risk_level
            FROM {"{gold}"}.fct_risk_hourly
            WHERE ts_hour >= @since {hourFilter}
            QUALIFY ROW_NUMBER() OVER (PARTITION BY asset_id ORDER BY ts_hour DESC) = 1
            ORDER BY asset_id
            """, p, ct))
            .Select(ToRisk)
            .ToList();
    }

    public async Task<IReadOnlyList<AlertDto>> AlertsAsync(IGoldStore store, int hours, string? alertType, CancellationToken ct)
    {
        List<QueryParam> p = [new("since", HoursAgo(hours), ParamType.Timestamp)];
        var typeFilter = "";
        if (alertType is not null)
        {
            typeFilter = "AND alert_type = @alert_type";
            p.Add(new("alert_type", alertType, ParamType.String));
        }
        return (await store.QueryAsync($"""
            SELECT alert_id, asset_id, payment_id, ts, alert_type, severity, metric_value, threshold
            FROM {"{gold}"}.fct_alert
            WHERE ts >= @since {typeFilter}
            ORDER BY ts DESC, alert_id
            LIMIT 500
            """, p, ct))
            .Select(ToAlert)
            .ToList();
    }

    public async Task<IReadOnlyList<DepegPredictionDto>> LatestDepegAsync(IGoldStore store, CancellationToken ct) =>
        (await store.QueryAsync("""
            SELECT asset_id, ts, depeg_score, predicted_depeg, threshold, model_version
            FROM {gold}.fct_depeg_prediction
            WHERE ts >= @since
            QUALIFY ROW_NUMBER() OVER (PARTITION BY asset_id ORDER BY ts DESC) = 1
            ORDER BY asset_id
            """, [new("since", HoursAgo(48), ParamType.Timestamp)], ct))
        .Select(ToPrediction)
        .ToList();

    public async Task<IReadOnlyList<DepegPredictionDto>> DepegHistoryAsync(IGoldStore store, string assetId, int hours, CancellationToken ct) =>
        (await store.QueryAsync("""
            SELECT asset_id, ts, depeg_score, predicted_depeg, threshold, model_version
            FROM {gold}.fct_depeg_prediction
            WHERE asset_id = @asset_id AND ts >= @since
            ORDER BY ts
            """, [new("asset_id", assetId, ParamType.String), new("since", HoursAgo(hours), ParamType.Timestamp)], ct))
        .Select(ToPrediction)
        .ToList();

    /// <summary>Hourly risk rows for one asset (complete hours only), oldest first.</summary>
    public async Task<IReadOnlyList<RiskDto>> RiskHistoryAsync(IGoldStore store, string assetId, int hours, CancellationToken ct)
    {
        var now = clock.GetUtcNow();
        return (await store.QueryAsync("""
            SELECT asset_id, ts_hour, avg_peg_dev_bps, max_abs_peg_dev_bps, risk_score, risk_level
            FROM {gold}.fct_risk_hourly
            WHERE asset_id = @asset_id AND ts_hour >= @since AND ts_hour < @hour_start
            ORDER BY ts_hour
            """, [new("asset_id", assetId, ParamType.String), new("since", HoursAgo(hours), ParamType.Timestamp),
                  new("hour_start", new DateTimeOffset(now.Year, now.Month, now.Day, now.Hour, 0, 0, TimeSpan.Zero), ParamType.Timestamp)], ct))
            .Select(ToRisk)
            .ToList();
    }

    public async Task<IReadOnlyList<FreshnessDto>> FreshnessAsync(IGoldStore store, CancellationToken ct) =>
        (await store.QueryAsync("""
            SELECT data, newest, age_minutes, is_stale
            FROM {silver}.ops_freshness
            ORDER BY data
            """, [], ct))
        .Select(r => new FreshnessDto(r.String("data"), r.TimestampOrNull("newest"),
                                      r["age_minutes"] is null ? null : r.Long("age_minutes"), r.Bool("is_stale")))
        .ToList();

    /// <summary>One decision row per stablecoin: rule (level) + stress index (build-up).</summary>
    public async Task<IReadOnlyList<SignalDto>> SignalsAsync(IGoldStore store, CancellationToken ct)
    {
        // The three queries are independent; run them in parallel
        var predictionsTask = LatestDepegAsync(store, ct);
        var riskTask = LatestRiskAsync(store, ct, completeHoursOnly: true);
        var rulesTask = AlertsAsync(store, RuleActiveHours, "DEPEG", ct);
        await Task.WhenAll(predictionsTask, riskTask, rulesTask);

        var predictions = predictionsTask.Result.ToDictionary(p => p.AssetId);
        var risk = riskTask.Result.ToDictionary(r => r.AssetId);
        var rules = rulesTask.Result.Where(a => a.AssetId is not null)
                                    .GroupBy(a => a.AssetId!)
                                    .ToDictionary(g => g.Key, g => g.MaxBy(a => a.Ts)!);

        // Stablecoins = assets the depeg model scores
        return predictions.Keys.Order()
            .Select(id => SignalLogic.Combine(id, predictions[id], risk.GetValueOrDefault(id), rules.GetValueOrDefault(id)))
            .ToList();
    }

    private static RiskDto ToRisk(Row r) => new(r.String("asset_id"), r.Timestamp("ts_hour"), r.DoubleOrNull("avg_peg_dev_bps"),
        r.DoubleOrNull("max_abs_peg_dev_bps"), r.Long("risk_score"), r.String("risk_level"));

    private static AlertDto ToAlert(Row r) => new(r.String("alert_id"), r.StringOrNull("asset_id"), r.StringOrNull("payment_id"),
        r.Timestamp("ts"), r.String("alert_type"), r.String("severity"), r.DoubleOrNull("metric_value"), r.DoubleOrNull("threshold"));

    private static DepegPredictionDto ToPrediction(Row r) => new(r.String("asset_id"), r.Timestamp("ts"), r.Double("depeg_score"),
        r.Bool("predicted_depeg"), r.Double("threshold"), r.String("model_version"));
}
