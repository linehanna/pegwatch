using System.Globalization;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using PegWatch.Api.Data;

namespace PegWatch.Api.Domain;

public sealed class CoinGeckoOptions
{
    public string BaseUrl { get; set; } = "https://api.coingecko.com/api/v3";
    /// <summary>Demo API key. Set with `dotnet user-secrets` / Secret Manager; empty = keyless public API.</summary>
    public string ApiKey { get; set; } = "";
    /// <summary>Cache lifetime. 5 min keeps a 24/7 feed under ~9k calls/month (Demo plan: 10k).</summary>
    public int CacheSeconds { get; set; } = 300;
    public int Coins { get; set; } = 30;
}

public sealed record MarketCoin(
    int? Rank, string Id, string Symbol, string Name,
    double? PriceUsd, string Peg, double? DevBps,
    double? Change1h, double? Change24h, double? Change7d,
    double? Volume24h, double? MarketCap, IReadOnlyList<double> Sparkline7d, DateTimeOffset? LastUpdated);

public sealed record MarketSnapshot(
    DateTimeOffset FetchedAt, string Source, int CacheSeconds,
    double? EurUsd, string? EurUsdDate, IReadOnlyList<MarketCoin> Coins);

/// <summary>
/// Live stablecoin market table. Prices come from CoinGecko (server-side, so the key never reaches the
/// browser, and cached); the EUR peg uses the Riksbank EUR/USD from the selected platform's gold layer.
/// </summary>
public sealed class MarketService(IHttpClientFactory http, IMemoryCache cache, IOptions<CoinGeckoOptions> options, TimeProvider clock,
                                   ILogger<MarketService> log)
{
    public const string HttpClientName = "coingecko";
    private readonly CoinGeckoOptions _opt = options.Value;

    public async Task<MarketSnapshot> StablecoinsAsync(IGoldStore store, CancellationToken ct)
    {
        var raw = await cache.GetOrCreateAsync("cg-stablecoins", async e =>
        {
            e.AbsoluteExpirationRelativeToNow = TimeSpan.FromSeconds(_opt.CacheSeconds);
            return (Fetched: clock.GetUtcNow(), Data: await FetchAsync(ct));
        });

        var fx = await cache.GetOrCreateAsync<(double? Rate, string? Date)>($"eurusd-{store.Name}", async e =>
        {
            e.AbsoluteExpirationRelativeToNow = TimeSpan.FromHours(1);
            try { return await EurUsdAsync(store, ct); }
            catch (Exception ex)
            {
                // The feed still works; EUR coins just lose their deviation. Retry in 5 min, not 1 h.
                log.LogWarning(ex, "EUR/USD from {Backend} failed", store.Name);
                e.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
                return (Rate: (double?)null, Date: (string?)null);
            }
        });

        var coins = raw.Data.Select(c => ToCoin(c!, fx.Rate)).ToList();
        return new MarketSnapshot(raw.Fetched, "CoinGecko", _opt.CacheSeconds, fx.Rate, fx.Date, coins);
    }

    private async Task<JsonArray> FetchAsync(CancellationToken ct) =>
        (await GetJsonAsync($"coins/markets?vs_currency=usd&category=stablecoins&order=market_cap_desc" +
                            $"&per_page={_opt.Coins}&page=1&sparkline=true&price_change_percentage=1h,24h,7d", ct)).AsArray();

    /// <summary>GET a CoinGecko path (key added server-side). Not cached: callers cache.</summary>
    internal async Task<JsonNode> GetJsonAsync(string pathAndQuery, CancellationToken ct)
    {
        var client = http.CreateClient(HttpClientName);
        var url = $"{_opt.BaseUrl.TrimEnd('/')}/{pathAndQuery}";
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        if (!string.IsNullOrWhiteSpace(_opt.ApiKey)) req.Headers.Add("x-cg-demo-api-key", _opt.ApiKey);
        using var resp = await client.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new HttpRequestException($"CoinGecko {(int)resp.StatusCode}: {text[..Math.Min(200, text.Length)]}");
        return JsonNode.Parse(text)!;
    }

    /// <summary>Latest Riksbank EUR/USD (= EURSEK / USDSEK) from fct_fx_daily on the selected platform.</summary>
    private async Task<(double? Rate, string? Date)> EurUsdAsync(IGoldStore store, CancellationToken ct)
    {
        var rows = await store.QueryAsync("""
            SELECT currency_pair, rate_date, rate
            FROM {gold}.fct_fx_daily
            WHERE rate_date >= CAST(@since AS DATE)  -- rate_date is a DATE; compare like with like
            QUALIFY ROW_NUMBER() OVER (PARTITION BY currency_pair ORDER BY rate_date DESC) = 1
            """, [new("since", clock.GetUtcNow().AddDays(-14), ParamType.Timestamp)], ct);
        var eur = rows.FirstOrDefault(r => r.String("currency_pair") == "EURSEK");
        var usd = rows.FirstOrDefault(r => r.String("currency_pair") == "USDSEK");
        if (eur is null || usd is null) return (null, null);
        return ((double)(eur.Decimal("rate") / usd.Decimal("rate")),
                eur.Timestamp("rate_date").ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
    }

    /// <summary>
    /// Peg detection: priced 0.9-1.1 USD = USD peg; EUR-named and 0.9-1.1 EUR = EUR peg; anything else
    /// (gold-backed, other currencies) gets no deviation.
    /// </summary>
    internal static MarketCoin ToCoin(JsonNode c, double? eurUsd)
    {
        var symbol = c["symbol"]?.GetValue<string>()?.ToUpperInvariant() ?? "";
        var price = Num(c["current_price"]);
        // EUR-named coins are always EUR-pegged: never measure them against $1, even when a
        // EUR price happens to land between 0.9 and 1.1 dollars (EURC at $1.078 did exactly that).
        var eurNamed = symbol.Contains("EUR", StringComparison.Ordinal);
        string peg = "other";
        double? dev = null;
        if (eurNamed)
        {
            if (price is not null && eurUsd is > 0 && price / eurUsd is > 0.9 and < 1.1)
            {
                peg = "EUR";
                dev = (price.Value / eurUsd.Value - 1) * 10_000;
            }
            else if (eurUsd is null) peg = "EUR"; // EUR peg, but no rate to measure it with
        }
        else if (price is > 0.9 and < 1.1)
        {
            peg = "USD";
            dev = (price.Value - 1) * 10_000;
        }

        var spark = c["sparkline_in_7d"]?["price"]?.AsArray().Select(Num).OfType<double>().ToList() ?? [];
        // ~168 hourly points → every 3rd is plenty for a 120 px sparkline
        var thin = spark.Where((_, i) => i % 3 == 0 || i == spark.Count - 1).Select(v => Math.Round(v, 6)).ToList();

        return new MarketCoin(
            Rank: c["market_cap_rank"] is { } r ? (int?)Num(r) : null,
            Id: c["id"]!.GetValue<string>(), Symbol: symbol, Name: c["name"]?.GetValue<string>() ?? symbol,
            PriceUsd: price, Peg: peg, DevBps: dev is null ? null : Math.Round(dev.Value, 1),
            Change1h: Num(c["price_change_percentage_1h_in_currency"]),
            Change24h: Num(c["price_change_percentage_24h_in_currency"]),
            Change7d: Num(c["price_change_percentage_7d_in_currency"]),
            Volume24h: Num(c["total_volume"]), MarketCap: Num(c["market_cap"]),
            Sparkline7d: thin,
            LastUpdated: c["last_updated"]?.GetValue<string>() is { } s ? DateTimeOffset.Parse(s, CultureInfo.InvariantCulture) : null);
    }

    private static double? Num(JsonNode? n) => n is not JsonValue v ? null
        : v.TryGetValue<double>(out var d) ? d
        : v.TryGetValue<long>(out var l) ? l
        : v.TryGetValue<int>(out var i) ? i
        : null;
}
