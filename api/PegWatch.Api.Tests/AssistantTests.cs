using System.Text.Json.Nodes;
using PegWatch.Api.Domain;

namespace PegWatch.Api.Tests;

public class AssistantTests
{
    private const string Good = """
        {"summary":"EURC is 46 bps below the euro, but only at the weekend.","whatHappened":["Deviation -46 bps","Index 3.06 over 1.60"],
         "likelyCause":"Weekend EUR/USD reference","recommendation":"Monitor","rationale":"Exiting costs 9.6 bps on a likely artefact.",
         "confidence":"Medium","caveats":["FX markets closed"]}
        """;

    [Fact]
    public void A_valid_answer_is_parsed_normalised_and_labelled_as_ai()
    {
        var e = AssistantService.Validate(AssistantService.Parse(Good));
        Assert.Equal("monitor", e.Recommendation);
        Assert.Equal("medium", e.Confidence);
        Assert.Equal(2, e.WhatHappened.Count);
        Assert.Contains(e.Caveats, c => c.Contains("AI-generated"));
    }

    [Fact]
    public void A_recommendation_outside_the_fixed_set_is_rejected()
    {
        var bad = Good.Replace("\"Monitor\"", "\"Short the coin with 10x leverage\"");
        Assert.Throws<InvalidOperationException>(() => AssistantService.Validate(AssistantService.Parse(bad)));
    }

    [Fact]
    public void An_answer_without_a_rationale_is_rejected()
    {
        var bad = Good.Replace("Exiting costs 9.6 bps on a likely artefact.", "");
        Assert.Throws<InvalidOperationException>(() => AssistantService.Validate(AssistantService.Parse(bad)));
    }

    [Fact]
    public void Thinking_parts_are_skipped_when_reading_the_gemini_response()
    {
        var response = new JsonObject
        {
            ["candidates"] = new JsonArray(new JsonObject
            {
                ["content"] = new JsonObject
                {
                    ["parts"] = new JsonArray(
                        new JsonObject { ["text"] = "Let me think about the weekend…", ["thought"] = true },
                        new JsonObject { ["text"] = Good }),
                },
            }),
        }.ToJsonString();

        Assert.Equal(Good, AssistantService.ExtractText(response));
    }

    [Fact]
    public void An_empty_gemini_response_is_an_error_not_an_empty_answer()
    {
        Assert.Throws<InvalidOperationException>(() => AssistantService.ExtractText("""{"promptFeedback":{"blockReason":"SAFETY"}}"""));
    }

    [Fact]
    public void Rule_based_fallback_is_labelled_and_flags_the_weekend_eur_caveat()
    {
        var facts = new JsonObject
        {
            ["asOfUtc"] = "2026-12-06 18:00 UTC (Sunday)",
            ["asset"] = new JsonObject { ["pegCurrency"] = "EUR" },
            ["signal"] = new JsonObject
            {
                ["status"] = "OffPeg",
                ["deviationBpsLastCompleteHour"] = -46.4,
                ["ruleBasedExplanation"] = "Confirmed deviation 45.9 bps and the stress index is rising.",
            },
        };

        var e = AssistantService.RuleBased(facts, "No AI model is configured");

        Assert.Equal("reduce", e.Recommendation);
        Assert.Equal("low", e.Confidence);
        Assert.Contains(e.Caveats, c => c.Contains("not an AI explanation"));
        Assert.Contains(e.Caveats, c => c.Contains("EUR/USD reference"));
        Assert.Contains("-46.4 bps", e.WhatHappened[1]);
    }
}
