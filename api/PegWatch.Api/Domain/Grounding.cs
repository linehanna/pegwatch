using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace PegWatch.Api.Domain;

/// <summary>Result of checking the figures in an AI answer against the facts it was given.</summary>
public sealed record GroundingReport(int Checked, IReadOnlyList<string> NotFound)
{
    public bool AllFound => NotFound.Count == 0;
}

/// <summary>
/// Fact-check for the alert assistant: every figure the model writes must be a rounding of a number in the facts.
/// <para>
/// A figure "counts" when it carries a decimal point, a sign, a currency or a unit (bps, %) — the kind of number a
/// risk officer would act on. Plain small counts ("3 alerts", "24 hours") and clock times ("Mon 08:00") are skipped.
/// </para>
/// <para>
/// A cited figure matches a fact when it is that fact rounded to the cited precision: "53" matches 53.27,
/// "53.3" matches 53.27, "53.30" does not. Signs are ignored ("down 53.3 bps" = -53.3), and a percentage may be
/// the same value in bps ("0.5%" = 50 bps). This is deliberately strict: a figure the model worked out itself is
/// flagged too, because the officer cannot see where it came from. Flagged ≠ wrong; flagged = check it yourself.
/// </para>
/// </summary>
public static class Grounding
{
    // A number, optionally signed / in dollars / with a unit. Not part of a word, a time (08:00) or a date (2026-12-07).
    private static readonly Regex Figure = new(
        @"(?<![\w.:/\-])(?<sign>[-+−])?(?<cur>[$€])?(?<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\d:])(?!-\d)(?<unit>\s*(?:bps|bp|basis points|%|percent))?",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private static readonly Regex AnyNumber = new(@"\d+(?:\.\d+)?", RegexOptions.Compiled);

    public static GroundingReport Check(Explanation e, JsonNode facts)
    {
        var known = FactNumbers(facts);
        var texts = new[] { e.Summary, e.LikelyCause, e.Rationale }.Concat(e.WhatHappened).Concat(e.Caveats);

        var checkedCount = 0;
        var notFound = new List<string>();
        foreach (var text in texts)
        {
            foreach (Match m in Figure.Matches(text ?? ""))
            {
                var num = m.Groups["num"].Value.Replace(",", ""); // thousands separators
                var hasDecimals = num.Contains('.');
                var unit = m.Groups["unit"].Value.Trim().ToLowerInvariant();
                var counts = hasDecimals || m.Groups["sign"].Success || m.Groups["cur"].Success || unit.Length > 0;
                if (!counts) continue;

                checkedCount++;
                var value = double.Parse(num, CultureInfo.InvariantCulture);
                var decimals = hasDecimals ? num.Length - num.IndexOf('.') - 1 : 0;
                var tolerance = 0.5 * Math.Pow(10, -decimals) + 1e-9;
                var isPercent = unit is "%" or "percent";

                var found = known.Any(k => Math.Abs(k - value) <= tolerance
                                           || (isPercent && Math.Abs(k - value * 100) <= tolerance * 100));
                if (!found) notFound.Add(m.Value.Trim());
            }
        }
        return new GroundingReport(checkedCount, notFound.Distinct().ToList());
    }

    /// <summary>Every number in the facts, as an absolute value: JSON numbers and numbers inside text.</summary>
    internal static HashSet<double> FactNumbers(JsonNode facts)
    {
        var set = new HashSet<double>();
        void Walk(JsonNode? n)
        {
            switch (n)
            {
                case JsonObject o: foreach (var kv in o) Walk(kv.Value); break;
                case JsonArray a: foreach (var x in a) Walk(x); break;
                case JsonValue v when v.GetValueKind() == JsonValueKind.Number:
                    // int, long, double or decimal: read the JSON text, not one CLR type
                    set.Add(Math.Abs(double.Parse(v.ToJsonString(), CultureInfo.InvariantCulture))); break;
                case JsonValue v when v.GetValueKind() == JsonValueKind.String:
                    foreach (Match m in AnyNumber.Matches(v.GetValue<string>()))
                        set.Add(double.Parse(m.Value, CultureInfo.InvariantCulture));
                    break;
            }
        }
        Walk(facts);
        return set;
    }
}
