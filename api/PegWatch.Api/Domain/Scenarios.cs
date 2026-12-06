using PegWatch.Api.Data;

namespace PegWatch.Api.Domain;

/// <summary>Where a scenario's hourly data comes from.</summary>
public enum ScenarioSource
{
    /// <summary>Coinbase hourly candles 2022-2023 (silver.depeg_training), scored with the stress-index parameters.</summary>
    History,
    /// <summary>PegWatch's own live gold tables (fct_risk_hourly + fct_depeg_prediction).</summary>
    Live,
}

public sealed record ScenarioInfo(
    string Id, string Title, string AssetId, string PegCurrency, string Summary, string Briefing,
    DateTimeOffset Start, DateTimeOffset End, ScenarioSource Source, string? Caveat);

/// <summary>One playable hour: the state of the market when that hour has just closed.</summary>
public sealed record ScenarioStep(DateTimeOffset HourEnd, double DevBps, double Score, double Threshold);

public sealed record ScenarioDto(ScenarioInfo Info, IReadOnlyList<ScenarioStep> Steps);

public static class ScenarioCatalog
{
    private static DateTimeOffset Utc(int y, int m, int d, int h = 0) => new(y, m, d, h, 0, 0, TimeSpan.Zero);

    public static readonly IReadOnlyList<ScenarioInfo> All =
    [
        new("svb-2023", "SVB weekend", "DAI-USD", "USD",
            "March 2023: Silicon Valley Bank fails with USDC reserves inside. DAI, backed largely by USDC, follows.",
            "It is Friday 10 March 2023. News about Silicon Valley Bank is spreading. Your treasury holds 10 million DAI. Markets never close for stablecoins.",
            Utc(2023, 3, 10, 6), Utc(2023, 3, 13, 18), ScenarioSource.History,
            "Out-of-sample: the stress index was calibrated on 2022 only."),
        new("terra-2022", "Terra/LUNA collapse", "USDT-USD", "USD",
            "May 2022: the algorithmic stablecoin UST collapses and panic spreads to the biggest stablecoin, Tether.",
            "It is Monday 9 May 2022. UST has started to wobble. Your treasury holds 10 million USDT.",
            Utc(2022, 5, 9), Utc(2022, 5, 14), ScenarioSource.History,
            "In-sample: 2022 was used to calibrate the stress index, so it has seen this episode."),
        new("ftx-2022", "FTX collapse", "USDT-USD", "USD",
            "November 2022: the FTX exchange collapses within days; USDT briefly trades below a dollar.",
            "It is Monday 7 November 2022. Rumours about FTX's balance sheet are circulating. Your treasury holds 10 million USDT.",
            Utc(2022, 11, 7), Utc(2022, 11, 12), ScenarioSource.History,
            "In-sample: 2022 was used to calibrate the stress index."),
        new("eurc-weekend-2026", "EURC weekend discount", "eurc", "EUR",
            "December 2026, recorded live by PegWatch: EURC slides to a 40 bps discount over a weekend.",
            "It is Friday 4 December 2026, lunchtime. Your treasury holds 10 million EURC. FX markets are about to close for the weekend.",
            Utc(2026, 12, 4, 12), Utc(2026, 12, 7, 12), ScenarioSource.Live,
            "Live PegWatch data; deviation is the hourly average. The cause (real discount or weekend EUR reference) is open."),
    ];

    public static ScenarioInfo? Find(string id) => All.FirstOrDefault(s => s.Id == id);
}

/// <summary>
/// Scenario timelines. Written once in SQL both platforms accept (UNPIVOT, + INTERVAL),
/// using the same stress-index parameters table as the live scoring.
/// </summary>
public sealed class ScenarioService
{
    private const string Features = "abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio";

    public async Task<ScenarioDto> LoadAsync(IGoldStore store, ScenarioInfo s, CancellationToken ct)
    {
        IReadOnlyList<QueryParam> p =
        [
            new("asset", s.AssetId, ParamType.String),
            new("start", s.Start, ParamType.Timestamp),
            new("end", s.End, ParamType.Timestamp),
        ];

        var rows = s.Source == ScenarioSource.History
            ? await store.QueryAsync(HistorySql, p, ct)
            : await store.QueryAsync(LiveSql, p, ct);

        var steps = rows.Select(r => new ScenarioStep(
                r.Timestamp("hour_end"),
                Math.Round(r.Double("dev_bps"), 2),
                Math.Round(r.Double("score"), 3),
                Math.Round(r.Double("threshold"), 4)))
            .ToList();
        return new ScenarioDto(s, steps);
    }

    // Each training row is one hourly candle; its features describe the hour's close, so the
    // decision moment is the end of that hour. Missing features drop out of UNPIVOT (= 0 contribution).
    private const string HistorySql = $"""
        WITH base AS (
          SELECT ts_hour, dev_bps, {Features}
          FROM {"{silver}"}.depeg_training
          WHERE product = @asset AND ts_hour >= @start AND ts_hour < @end
        ),
        scored AS (
          SELECT ts_hour, SUM((value - mean) / std) / 7 AS score, MAX(threshold) AS threshold
          FROM base UNPIVOT (value FOR feature IN ({Features}))
          JOIN {"{silver}"}.depeg_index_params USING (feature)
          GROUP BY ts_hour
        )
        SELECT b.ts_hour + INTERVAL 1 HOUR AS hour_end, b.dev_bps, s.score, s.threshold
        FROM base AS b
        JOIN scored AS s ON s.ts_hour = b.ts_hour
        ORDER BY hour_end
        """;

    // fct_depeg_prediction.ts is already the hour end; the deviation is that hour's average.
    private const string LiveSql = """
        SELECT p.ts AS hour_end, r.avg_peg_dev_bps AS dev_bps, p.depeg_score AS score, p.threshold
        FROM {gold}.fct_depeg_prediction AS p
        JOIN {gold}.fct_risk_hourly AS r
          ON r.asset_id = p.asset_id AND r.ts_hour + INTERVAL 1 HOUR = p.ts
        WHERE p.asset_id = @asset AND p.ts > @start AND p.ts <= @end AND r.avg_peg_dev_bps IS NOT NULL
        ORDER BY hour_end
        """;
}
