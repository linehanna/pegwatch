using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Caching.Memory;
using PegWatch.Api.Data;

namespace PegWatch.Api.Domain;

public sealed record Backing(string Type, string Risk, IReadOnlyList<string> Categories);

public sealed record MicaCheck(bool? InRegister, string? Match, DateTimeOffset? RegisterFetchedAt, string Method);

public sealed record CoinDeepDive(
    string Id, string Symbol, string Name, string? Homepage, string? Description,
    string Peg, double? PriceUsd, double? DevBps, double? MarketCap, double? Volume24h, double? TurnoverPct,
    Backing Backing, MicaCheck Mica, string? TrackedAssetId,
    IReadOnlyList<PegDay> History, PegStats Stats, PegOutlook? Outlook, PegOutlook? OutlookOwnNormal,
    string HistorySource, DateTimeOffset FetchedAt);

/// <summary>
/// Everything a risk officer wants to know about one stablecoin from the market feed: how it is backed,
/// how it has held its peg for 180 days, whether its issuer is in the EU MiCA register, and an outlook.
/// </summary>
public sealed class CoinDeepDiveService(MarketService market, IMemoryCache cache, TimeProvider clock, ILogger<CoinDeepDiveService> log)
{
    public const int HistoryDays = 180;

    /// <summary>CoinGecko ids of the coins the gold layer tracks hourly (shared/pegwatch_shared/assets.py).</summary>
    private static readonly Dictionary<string, string> Tracked = new()
    {
        ["usd-coin"] = "usdc", ["tether"] = "usdt", ["euro-coin"] = "eurc",
    };

    public static bool ValidId(string id) => Regex.IsMatch(id, "^[a-z0-9-]{1,80}$");

    public async Task<CoinDeepDive> LoadAsync(IGoldStore store, string id, CancellationToken ct)
    {
        // CoinGecko: 2 calls per coin, cached 30 min (the Demo plan allows 10k calls a month)
        var (coin, chart) = await cache.GetOrCreateAsync($"coin-{id}", async e =>
        {
            e.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(30);
            var c = market.GetJsonAsync($"coins/{id}?localization=false&tickers=false&market_data=true&community_data=false&developer_data=false&sparkline=false", ct);
            var h = market.GetJsonAsync($"coins/{id}/market_chart?vs_currency=usd&days={HistoryDays}&interval=daily", ct);
            return (await c, await h);
        });

        var symbol = coin["symbol"]?.GetValue<string>()?.ToUpperInvariant() ?? id;
        var name = coin["name"]?.GetValue<string>() ?? symbol;
        var md = coin["market_data"];
        var price = Num(md?["current_price"]?["usd"]);
        var mcap = Num(md?["market_cap"]?["usd"]);
        var vol = Num(md?["total_volume"]?["usd"]);
        var categories = coin["categories"]?.AsArray().Select(x => x?.GetValue<string>()).OfType<string>().ToList() ?? [];

        // Same peg rule as the market feed: EUR-named coins against the Riksbank EUR/USD, others against $1
        var eurNamed = symbol.Contains("EUR", StringComparison.Ordinal);
        var fx = eurNamed ? await EurUsdHistoryAsync(store, ct) : null;
        var peg = eurNamed ? "EUR" : price is > 0.9 and < 1.1 ? "USD" : "other";
        // No peg to measure against: gold-backed / other currency, or a EUR coin without EUR/USD rates.
        // Never fall back to $1 for a EUR coin (EURC at $1.078 is not +780 bps off its peg).
        var history = peg == "other" || (eurNamed && fx is not { Count: > 0 }) ? [] : ToHistory(chart, eurNamed ? fx : null);

        double? dev = history.Count > 0 ? history[^1].DevBps : null;

        return new CoinDeepDive(
            id, symbol, name,
            coin["links"]?["homepage"]?.AsArray().Select(x => x?.GetValue<string>()).FirstOrDefault(s => !string.IsNullOrWhiteSpace(s)),
            FirstSentences(coin["description"]?["en"]?.GetValue<string>()),
            peg, price, dev, mcap, vol, mcap is > 0 && vol is not null ? Math.Round(vol.Value / mcap.Value * 100, 3) : null,
            ClassifyBacking(categories), await MicaAsync(store, symbol, name, ct), Tracked.GetValueOrDefault(id),
            history, Outlook.Stats(history), Outlook.Estimate(history), Outlook.EstimateOwnNormal(history),
            "CoinGecko daily price (00:00 UTC), last point = now", clock.GetUtcNow());
    }

    /// <summary>One point per UTC day (the last one = now), deviation from the peg in bps.</summary>
    internal static List<PegDay> ToHistory(JsonNode chart, SortedList<DateOnly, double>? eurUsd)
    {
        var byDay = new SortedDictionary<DateOnly, double>();
        foreach (var p in chart["prices"]?.AsArray() ?? [])
        {
            if (p is not JsonArray a || a.Count < 2 || Num(a[0]) is not { } ms || Num(a[1]) is not { } px || px <= 0) continue;
            byDay[DateOnly.FromDateTime(DateTimeOffset.FromUnixTimeMilliseconds((long)ms).UtcDateTime)] = px; // last of the day wins
        }

        var days = new List<PegDay>();
        foreach (var (date, px) in byDay)
        {
            double peg = 1;
            if (eurUsd is not null)
            {
                // Riksbank publishes on bank days: use the latest rate on or before this day
                var rate = LatestOnOrBefore(eurUsd, date);
                if (rate is null) continue;
                peg = rate.Value;
            }
            days.Add(new PegDay(date, Math.Round(px, 6), Math.Round((px / peg - 1) * 10_000, 1)));
        }
        return days;
    }

    private static double? LatestOnOrBefore(SortedList<DateOnly, double> rates, DateOnly date)
    {
        double? found = null;
        foreach (var (d, r) in rates)
        {
            if (d > date) break;
            found = r;
        }
        return found;
    }

    /// <summary>
    /// CoinGecko categories → backing type, riskiest mechanism first (a coin can carry several categories).
    /// The risk line names the failure mode PegWatch has a scenario for, where there is one.
    /// </summary>
    internal static Backing ClassifyBacking(IReadOnlyList<string> categories)
    {
        bool Has(string s) => categories.Any(c => c.Contains(s, StringComparison.OrdinalIgnoreCase));
        var (type, risk) =
            Has("algorithmic") ? ("Algorithmic", "Held near the peg by code and incentives, not by full reserves. Failure mode: a confidence spiral (Terra, May 2022).")
            : Has("synthetic") ? ("Synthetic dollar", "Held near the peg by hedged positions and collateral strategies. Failure modes: funding costs, exchange or strategy losses, thin liquidity.")
            : Has("crypto-backed") || Has("crypto backed") ? ("Crypto-collateralised", "Backed by crypto locked as collateral, usually more than 100 %. Failure mode: the collateral falls faster than it can be sold.")
            : Has("commodity") || Has("gold") ? ("Commodity-backed", "Backed by a commodity such as gold; it tracks that price, not a currency.")
            : Has("fiat-backed") || Has("fiat backed") ? ("Fiat-backed", "Backed by cash and short-term government debt held by the issuer. Failure mode: a problem at the issuer or its banks (USDC and SVB, March 2023).")
            : ("Unknown", "CoinGecko does not say how this coin is backed. Check the issuer's own reserve reports.");
        return new Backing(type, risk, categories);
    }

    /// <summary>
    /// v1, like the gold layer's issuer check: is the token's symbol or name in ESMA's register of e-money tokens
    /// authorised under MiCA? A text match, not a legal opinion; the matching register line is shown.
    /// </summary>
    private async Task<MicaCheck> MicaAsync(IGoldStore store, string symbol, string name, CancellationToken ct)
    {
        const string method = "Symbol or name found in ESMA's MiCA register of e-money tokens (text match)";
        try
        {
            var reg = await cache.GetOrCreateAsync($"mica-{store.Name}", async e =>
            {
                e.AbsoluteExpirationRelativeToNow = TimeSpan.FromHours(6);
                var rows = await store.QueryAsync("SELECT csv_text, fetched_at FROM {silver}.mica_emt_latest", [], ct);
                return rows.Count == 0 ? (Text: "", At: (DateTimeOffset?)null) : (Text: rows[0].String("csv_text"), At: rows[0].TimestampOrNull("fetched_at"));
            });
            if (reg.At is null) return new MicaCheck(null, null, null, method);
            var match = MicaMatch(reg.Text, symbol, name);
            return new MicaCheck(match is not null, match, reg.At, method);
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            log.LogWarning(e, "MiCA register unavailable on {Backend}", store.Name);
            return new MicaCheck(null, null, null, method);
        }
    }

    /// <summary>The first register line with the symbol as a whole word, or the full name. Null = not found.</summary>
    internal static string? MicaMatch(string csv, string symbol, string name)
    {
        var sym = new Regex($@"(?<![A-Za-z0-9]){Regex.Escape(symbol)}(?![A-Za-z0-9])", RegexOptions.IgnoreCase);
        foreach (var raw in csv.Split('\n'))
        {
            var line = raw.Trim();
            if (line.Length == 0) continue;
            if ((symbol.Length >= 3 && sym.IsMatch(line)) || line.Contains(name, StringComparison.OrdinalIgnoreCase))
                return line.Length > 240 ? line[..240] + "…" : line;
        }
        return null;
    }

    /// <summary>Daily Riksbank EUR/USD (EURSEK / USDSEK) for the history window.</summary>
    private async Task<SortedList<DateOnly, double>?> EurUsdHistoryAsync(IGoldStore store, CancellationToken ct)
    {
        try
        {
            return await cache.GetOrCreateAsync($"eurusd-hist-{store.Name}", async e =>
            {
                e.AbsoluteExpirationRelativeToNow = TimeSpan.FromHours(1);
                var rows = await store.QueryAsync("""
                    SELECT currency_pair, rate_date, rate
                    FROM {gold}.fct_fx_daily
                    WHERE rate_date >= CAST(@since AS DATE) AND currency_pair IN ('EURSEK', 'USDSEK')
                    """, [new("since", clock.GetUtcNow().AddDays(-HistoryDays - 10), ParamType.Timestamp)], ct);
                var eur = rows.Where(r => r.String("currency_pair") == "EURSEK")
                    .ToDictionary(r => DateOnly.FromDateTime(r.Timestamp("rate_date").UtcDateTime), r => (double)r.Decimal("rate"));
                var usd = rows.Where(r => r.String("currency_pair") == "USDSEK")
                    .ToDictionary(r => DateOnly.FromDateTime(r.Timestamp("rate_date").UtcDateTime), r => (double)r.Decimal("rate"));
                var list = new SortedList<DateOnly, double>();
                foreach (var (d, e1) in eur) if (usd.TryGetValue(d, out var u) && u > 0) list[d] = e1 / u;
                return list;
            });
        }
        catch (Exception e) when (!ct.IsCancellationRequested)
        {
            log.LogWarning(e, "EUR/USD history from {Backend} failed", store.Name);
            return null;
        }
    }

    private static string? FirstSentences(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return null;
        var plain = Regex.Replace(text, "<[^>]+>", "").Replace("\r", "").Trim();
        var cut = plain.Split('\n')[0];
        return cut.Length > 400 ? cut[..400].TrimEnd() + "…" : cut;
    }

    private static double? Num(JsonNode? n) => n is not JsonValue v ? null
        : v.TryGetValue<double>(out var d) ? d
        : v.TryGetValue<long>(out var l) ? l
        : v.TryGetValue<int>(out var i) ? i
        : null;
}
