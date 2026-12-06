using System.Text.Json.Nodes;
using PegWatch.Api.Domain;

namespace PegWatch.Api.Tests;

public class MarketTests
{
    private static JsonNode Coin(string symbol, double price) => new JsonObject
    {
        ["id"] = symbol.ToLowerInvariant(),
        ["symbol"] = symbol.ToLowerInvariant(),
        ["name"] = symbol,
        ["current_price"] = price,
        ["market_cap_rank"] = 3,
        ["sparkline_in_7d"] = new JsonObject { ["price"] = new JsonArray(1.0, 0.999, 1.001, 0.998) },
    };

    [Fact]
    public void Usd_stablecoin_gets_a_deviation_in_bps()
    {
        var c = MarketService.ToCoin(Coin("USDT", 0.9993), eurUsd: 1.16);
        Assert.Equal("USD", c.Peg);
        Assert.Equal(-7.0, c.DevBps);
        Assert.Equal(3, c.Rank);
    }

    [Fact]
    public void Eur_stablecoin_is_measured_against_the_euro()
    {
        // 1.1554 USD at EUR/USD 1.16 = 0.99603 EUR → about -39.7 bps (the EURC weekend)
        var c = MarketService.ToCoin(Coin("EURC", 1.1554), eurUsd: 1.16);
        Assert.Equal("EUR", c.Peg);
        Assert.Equal(-39.7, c.DevBps);
    }

    [Fact]
    public void Gold_backed_or_unknown_pegs_get_no_deviation()
    {
        var c = MarketService.ToCoin(Coin("XAUT", 2650), eurUsd: 1.16);
        Assert.Equal("other", c.Peg);
        Assert.Null(c.DevBps);
    }

    [Fact]
    public void Eur_coin_without_fx_rate_gets_no_deviation()
    {
        var c = MarketService.ToCoin(Coin("EURC", 1.1554), eurUsd: null);
        Assert.Null(c.DevBps);
        Assert.Equal("EUR", c.Peg);
    }

    [Fact]
    public void Eur_coin_priced_near_one_dollar_is_never_measured_against_the_dollar()
    {
        // Regression: EURC at $1.078 with no FX rate was reported as +780 bps against $1
        var c = MarketService.ToCoin(Coin("EURC", 1.078), eurUsd: null);
        Assert.Equal("EUR", c.Peg);
        Assert.Null(c.DevBps);
    }
}
