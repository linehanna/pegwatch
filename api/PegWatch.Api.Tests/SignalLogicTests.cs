using PegWatch.Api.Domain;

namespace PegWatch.Api.Tests;

public class SignalLogicTests
{
    private static readonly DateTimeOffset Hour = new(2026, 12, 5, 16, 0, 0, TimeSpan.Zero);

    private static DepegPredictionDto Prediction(double score, bool warning) =>
        new("eurc", Hour.AddHours(1), score, warning, 1.5975, "v3");

    private static RiskDto Risk(double dev) => new("eurc", Hour, dev, Math.Abs(dev), 0, "LOW");

    private static AlertDto Rule(string severity, double dev) =>
        new("id", "eurc", null, Hour, "DEPEG", severity, dev, 25);

    [Fact]
    public void High_rule_alert_means_depeg_whatever_the_index_says()
    {
        var s = SignalLogic.Combine("eurc", Prediction(0.2, false), Risk(-62), Rule("HIGH", 62));
        Assert.Equal(SignalStatus.Depeg, s.Status);
        Assert.True(s.RuleDepeg);
        Assert.False(s.IndexWarning);
    }

    [Fact]
    public void Medium_rule_plus_index_is_off_peg_and_moving()
    {
        var s = SignalLogic.Combine("eurc", Prediction(2.3, true), Risk(-35), Rule("MEDIUM", 35));
        Assert.Equal(SignalStatus.OffPeg, s.Status);
        Assert.Contains("rising", s.Explanation);
    }

    [Fact]
    public void Medium_rule_on_a_plateau_is_off_peg_without_build_up()
    {
        // The EURC weekend case: -30 bps but no longer moving, so the index is quiet
        var s = SignalLogic.Combine("eurc", Prediction(0.9, false), Risk(-30), Rule("MEDIUM", 30));
        Assert.Equal(SignalStatus.OffPeg, s.Status);
        Assert.Contains("no fast build-up", s.Explanation);
    }

    [Fact]
    public void Index_alone_is_an_early_warning()
    {
        // The SVB case: still near the peg, but stress building fast
        var s = SignalLogic.Combine("dai", Prediction(3.6, true), Risk(-13), null);
        Assert.Equal(SignalStatus.EarlyWarning, s.Status);
    }

    [Fact]
    public void Nothing_flagged_is_normal()
    {
        var s = SignalLogic.Combine("usdc", Prediction(0.1, false), Risk(-1), null);
        Assert.Equal(SignalStatus.Normal, s.Status);
        Assert.Equal(-1, s.CurrentDevBps);
        Assert.Equal(Hour.AddHours(1), s.AsOf);
    }

    [Fact]
    public void No_inputs_is_no_data()
    {
        var s = SignalLogic.Combine("usdc", null, null, null);
        Assert.Equal(SignalStatus.NoData, s.Status);
        Assert.Null(s.AsOf);
    }
}
