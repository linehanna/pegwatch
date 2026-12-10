using System.Text.Json.Nodes;
using PegWatch.Api.Domain;

namespace PegWatch.Api.Tests;

public class OutlookTests
{
    private static List<PegDay> Days(params double[] devBps) =>
        devBps.Select((d, i) => new PegDay(new DateOnly(2026, 6, 1).AddDays(i), 1 + d / 10_000, d)).ToList();

    [Fact]
    public void Stats_count_breach_days_and_runs()
    {
        var s = Outlook.Stats(Days(-5, -30, -60, -10, -26, -27));

        Assert.Equal(6, s.Days);
        Assert.Equal(4, s.DaysBelow25);
        Assert.Equal(1, s.DaysBelow50);
        Assert.Equal(-60, s.WorstDevBps);
        Assert.Equal(2, s.LongestRunBelow25);
        Assert.Equal(2, s.CurrentRunBelow25);
        Assert.Equal(-26.5, s.MedianDevBps);
    }

    [Fact]
    public void Wilson_interval_by_hand()
    {
        // 8 of 10: Wilson 95 % ≈ 0.490–0.943; point estimate (8 + 0.5) / 11 = 0.773
        var p = Outlook.Estimate(8, 10);

        Assert.Equal(0.773, p.P, 3);
        Assert.Equal(0.49, p.Low, 2);
        Assert.Equal(0.943, p.High, 2);
    }

    [Fact]
    public void Never_certain_from_a_clean_history()
    {
        var p = Outlook.Estimate(0, 60);

        Assert.True(p.P > 0, "60 calm days do not make a depeg impossible");
        Assert.Equal(0, p.Low);
    }

    [Fact]
    public void A_coin_that_stays_below_the_peg_is_expected_to_stay_there()
    {
        // Like USDF in December 2026: below 25 bps every day for months
        var o = Outlook.Estimate(Days(Enumerable.Repeat(-38.9, 180).ToArray()))!;

        Assert.True(o.BreachToday);
        Assert.True(o.Tomorrow.P > 0.95);
        Assert.True(o.Next7Days > 0.99);
        Assert.Equal(0.5, o.AfterNormalDay.P); // never seen a normal day: no opinion, widest interval
        Assert.Equal(0, o.AfterNormalDay.Basis);
    }

    [Fact]
    public void Runs_make_todays_state_informative_and_the_backtest_shows_it()
    {
        // Ten-day episodes below the peg, then ten calm days, repeated: state today predicts tomorrow well
        var pattern = Enumerable.Range(0, 180).Select(i => (i / 10) % 2 == 0 ? -40.0 : -2.0).ToArray();

        var o = Outlook.Estimate(Days(pattern))!;

        Assert.True(o.AfterBreachDay.P > 0.8);
        Assert.True(o.AfterNormalDay.P < 0.2);
        Assert.NotNull(o.Backtest);
        Assert.Equal(119, o.Backtest!.Predictions); // days 61..179
        Assert.True(o.Backtest.Skill > 0.5, $"skill {o.Backtest.Skill}");
        Assert.StartsWith("Better than", o.Backtest.Verdict);
    }

    [Fact]
    public void A_permanent_discount_has_nothing_to_backtest()
    {
        // USDF, real data on 10 Dec 2026: 180 of 180 days 25+ bps below $1
        var o = Outlook.Estimate(Days(Enumerable.Repeat(-40.0, 180).ToArray()))!;

        Assert.False(o.Backtest!.OutcomesVaried);
        Assert.StartsWith("Nothing to test", o.Backtest.Verdict);
        Assert.Equal(0, o.Backtest.Skill);
    }

    [Fact]
    public void Own_normal_ignores_a_steady_discount_but_catches_a_drop_below_it()
    {
        // Steady at −40 bps (its own normal), then a sharp drop to −88 like USDF on 31 Oct 2026
        var devs = Enumerable.Repeat(-40.0, 179).Append(-88.0).ToArray();

        var peg = Outlook.Estimate(Days(devs))!;
        var own = Outlook.EstimateOwnNormal(Days(devs))!;

        Assert.True(peg.BreachToday);          // below the peg: every day, no news
        Assert.True(own.BreachToday);          // 48 bps under its own −40 normal: news
        Assert.Equal(-40, own.ReferenceBps);
        Assert.Equal("own_normal", own.Measure);

        var calm = Outlook.EstimateOwnNormal(Days(Enumerable.Repeat(-40.0, 180).ToArray()))!;
        Assert.False(calm.BreachToday);        // −40 is just its normal
    }

    [Fact]
    public void Too_short_a_history_gives_no_outlook()
    {
        Assert.Null(Outlook.Estimate(Days(Enumerable.Repeat(-1.0, 60).ToArray())));
    }

    [Fact]
    public void History_takes_the_last_point_of_each_day_and_measures_eur_coins_against_eur()
    {
        var chart = JsonNode.Parse("""
            { "prices": [
                [1765238400000, 1.0010],
                [1765324800000, 0.9950],
                [1765360000000, 0.9961]
            ] }
            """)!;

        var usd = CoinDeepDiveService.ToHistory(chart, null);
        Assert.Equal(2, usd.Count);
        Assert.Equal(-39, usd[1].DevBps, 1); // 0.9961 → −39 bps (the later point of 10 Dec wins)

        var eur = CoinDeepDiveService.ToHistory(chart, new SortedList<DateOnly, double> { [new DateOnly(2025, 12, 1)] = 1.0 });
        Assert.Equal(2, eur.Count); // weekend/holiday: the latest earlier rate is used
    }

    [Fact]
    public void Backing_type_picks_the_riskiest_mechanism()
    {
        Assert.Equal("Synthetic dollar", CoinDeepDiveService.ClassifyBacking(["Stablecoins", "Synthetic Dollar", "Yield-Bearing Stablecoins"]).Type);
        Assert.Equal("Fiat-backed", CoinDeepDiveService.ClassifyBacking(["Stablecoins", "Fiat-backed Stablecoin"]).Type);
        Assert.Equal("Algorithmic", CoinDeepDiveService.ClassifyBacking(["Crypto-backed Stablecoin", "Algorithmic Stablecoin"]).Type);
        Assert.Equal("Unknown", CoinDeepDiveService.ClassifyBacking(["Stablecoins"]).Type);
    }

    [Fact]
    public void Mica_match_is_a_whole_word_or_the_full_name()
    {
        const string register = "ae_lei;ae_name;ac_tokenName\nXYZ123;Circle Internet Financial Europe SAS;EURC, USDC\nABC;Some Bank;USDCX token";

        Assert.StartsWith("XYZ123", CoinDeepDiveService.MicaMatch(register, "USDC", "USD Coin"));
        Assert.Null(CoinDeepDiveService.MicaMatch(register, "USDF", "Falcon USD"));
        Assert.Null(CoinDeepDiveService.MicaMatch(register, "SDC", "nope")); // not inside USDC
    }
}
