using System.Text.Json.Nodes;
using PegWatch.Api.Domain;

namespace PegWatch.Api.Tests;

/// <summary>
/// Eval set for the assistant's fact-check. The first case is the real Gemini answer for EURC on
/// Monday 7 Dec 2026 (screenshot in the session); the rest are the ways a model can go wrong.
/// </summary>
public class GroundingTests
{
    private static JsonObject EurcFacts(double currentDev = -6.7) => new()
    {
        ["asOfUtc"] = "2026-12-07 08:30 UTC (Monday)",
        ["signal"] = new JsonObject
        {
            ["deviationBpsLastCompleteHour"] = currentDev,
            ["stressIndex"] = 1.2731,
            ["stressThreshold"] = 1.5975,
        },
        ["last24h"] = new JsonObject
        {
            ["hourlyDeviationBps"] = new JsonArray(
                new JsonObject { ["hourStartUtc"] = "Sun 14:00", ["bps"] = -32.2 },
                new JsonObject { ["hourStartUtc"] = "Sun 20:00", ["bps"] = -53.27 },
                new JsonObject { ["hourStartUtc"] = "Mon 08:00", ["bps"] = currentDev }),
            ["depegRuleAlerts48h"] = 3,
        },
        ["decisionFigures"] = AssistantService.DecisionFigures(currentDev),
        ["bankPolicy"] = new JsonObject { ["riskLimit"] = "never more than 100 bps (1%) under water" },
    };

    private static Explanation Answer(string summary, params string[] bullets) =>
        new(summary, bullets, "Uncertain.", "hold", "Within the risk limit.", "medium", []);

    [Fact]
    public void The_real_eurc_answer_from_7_december_passes()
    {
        var e = Answer(
            "Euro Coin experienced a weekend deviation reaching up to -53.3 bps, but has since returned to normal levels with a deviation of -6.7 bps.",
            "Euro Coin showed hourly deviations between -32.2 bps and -53.3 bps throughout Sunday.",
            "By Monday morning, the deviation narrowed to normal levels, registering -6.7 bps at Mon 08:00.") with
        {
            Rationale = "The deviation has normalized to -6.7 bps, well within the risk limit of 100 bps under water.",
        };

        var g = Grounding.Check(e, EurcFacts());

        Assert.True(g.AllFound, string.Join(", ", g.NotFound));
        Assert.Equal(7, g.Checked);
    }

    [Fact]
    public void An_invented_figure_is_flagged()
    {
        var g = Grounding.Check(Answer("EURC fell to -61.4 bps overnight."), EurcFacts());

        Assert.Equal(1, g.NotFound.Count);
        Assert.Equal("-61.4 bps", g.NotFound[0]);
    }

    [Fact]
    public void A_figure_may_be_rounded_but_not_given_false_precision()
    {
        Assert.True(Grounding.Check(Answer("The low was 53 bps under the peg."), EurcFacts()).AllFound);
        Assert.True(Grounding.Check(Answer("The low was -53.3 bps."), EurcFacts()).AllFound);
        Assert.False(Grounding.Check(Answer("The low was -53.30 bps."), EurcFacts()).AllFound);
        Assert.False(Grounding.Check(Answer("The low was -54 bps."), EurcFacts()).AllFound);
    }

    [Fact]
    public void Percentages_may_restate_bps()
    {
        var g = Grounding.Check(Answer("The risk limit is 1% under water; the weekend low was about 0.5%."), EurcFacts());

        Assert.True(g.AllFound, string.Join(", ", g.NotFound));
        Assert.Equal(2, g.Checked);
    }

    [Fact]
    public void Clock_times_dates_and_small_counts_are_not_checked()
    {
        var g = Grounding.Check(Answer("At Mon 08:00 on 2026-12-07 there were 3 alerts in the last 24 hours."), EurcFacts());

        Assert.Equal(0, g.Checked);
    }

    [Fact]
    public void Exit_costs_are_quoted_from_decision_figures_not_computed()
    {
        // 5 bps spread + 0.1 x 46.4 = 9.64 → 9.6; under water 46.4 + 9.6 = 56.0
        var facts = EurcFacts(currentDev: -46.4);

        var quoted = Grounding.Check(Answer("Exiting now costs 9.6 bps, 56 bps in total."), facts);
        var invented = Grounding.Check(Answer("Exiting now costs 12.5 bps."), facts);

        Assert.True(quoted.AllFound, string.Join(", ", quoted.NotFound));
        Assert.Equal(1, invented.NotFound.Count);
        Assert.Equal("12.5 bps", invented.NotFound[0]);
    }

    [Fact]
    public void An_ungrounded_answer_is_downgraded_and_says_why()
    {
        var e = Answer("EURC fell to -61.4 bps.");
        var flagged = AssistantService.FlagUngrounded(e, Grounding.Check(e, EurcFacts()));

        Assert.Equal("low", flagged.Confidence);
        Assert.StartsWith("Fact-check: 1 of 1 figures are not in the facts (-61.4 bps)", flagged.Caveats[0]);
    }

    [Fact]
    public void The_rule_based_fallback_passes_its_own_fact_check()
    {
        var facts = EurcFacts(currentDev: -46.4);
        facts["asset"] = new JsonObject { ["pegCurrency"] = "EUR" };
        ((JsonObject)facts["signal"]!)["status"] = "OffPeg";
        ((JsonObject)facts["signal"]!)["ruleBasedExplanation"] = "Confirmed deviation 45.9 bps and the stress index is rising.";

        var g = Grounding.Check(AssistantService.RuleBased(facts, "No AI model is configured"), facts);

        Assert.True(g.AllFound, string.Join(", ", g.NotFound));
    }
}
