namespace PegWatch.Api.Domain;

// ---------------------------------------------------------------------------
// Peg outlook for one coin: how often it has been off its peg, and an honest estimate of tomorrow.
//
// We tried predicting depegs with ML (shared/ml/depeg_model.md): with this few events, models overfit or
// point the wrong way. So this is NOT a model. It counts, from the coin's own daily history:
//   - how often a "breach day" (≥ 25 bps below the peg) followed a breach day, and followed a normal day
//     (a two-state Markov chain: depegs come in runs, so today's state matters more than the average);
//   - the chance for tomorrow and for the next 7 days, with a 95 % interval (Wilson);
//   - how good these estimates WOULD have been: every day of the history is predicted from the 60 days
//     before it, and scored (Brier score) against a naive baseline that ignores today's state.
// The page shows all three, so the reader can see how far to trust the number.
// ---------------------------------------------------------------------------

public sealed record PegDay(DateOnly Date, double Price, double DevBps);

public sealed record PegStats(
    int Days, int DaysBelow25, int DaysBelow50, double WorstDevBps, DateOnly? WorstDate,
    double MedianDevBps, int LongestRunBelow25, int CurrentRunBelow25);

public sealed record Probability(double P, double Low, double High, int Basis);

public sealed record CalibrationBin(string Range, int N, double MeanPredicted, double Observed);

public sealed record Calibration(int Predictions, double Brier, double BaselineBrier, double Skill, IReadOnlyList<CalibrationBin> Bins,
                                 bool OutcomesVaried)
{
    /// <summary>Plain-language verdict for the page.</summary>
    public string Verdict =>
        !OutcomesVaried ? "Nothing to test: the coin was in the same state every day of the backtest, so any estimate that said so looks perfect."
        : Predictions < 30 ? "Too little history to judge."
        : Skill > 0.1 ? "Better than the naive baseline: today's state carries real information."
        : Skill > -0.05 ? "About as good as the naive baseline."
        : "Worse than the naive baseline: treat the estimate with caution.";
}

/// <param name="Measure">"peg": below the peg itself; "own_normal": below the coin's own 30-day median.</param>
/// <param name="ReferenceBps">What "normal" is: 0 for the peg, or today's 30-day median deviation.</param>
public sealed record PegOutlook(
    string Measure, double ThresholdBps, double ReferenceBps, bool BreachToday, Probability Tomorrow, double Next7Days,
    Probability AfterBreachDay, Probability AfterNormalDay, int WindowDays, Calibration? Backtest);

public static class Outlook
{
    public const double BreachBps = -25;
    public const int Window = 60;
    /// <summary>Days that make up a coin's "own normal" (median deviation, today excluded).</summary>
    public const int NormalDays = 30;

    public static PegStats Stats(IReadOnlyList<PegDay> days)
    {
        if (days.Count == 0) return new PegStats(0, 0, 0, 0, null, 0, 0, 0);
        var worst = days.MinBy(d => d.DevBps)!;
        var sorted = days.Select(d => d.DevBps).Order().ToList();
        var median = sorted.Count % 2 == 1 ? sorted[sorted.Count / 2] : (sorted[sorted.Count / 2 - 1] + sorted[sorted.Count / 2]) / 2;
        int longest = 0, run = 0;
        foreach (var d in days)
        {
            run = d.DevBps <= BreachBps ? run + 1 : 0;
            longest = Math.Max(longest, run);
        }
        return new PegStats(days.Count, days.Count(d => d.DevBps <= BreachBps), days.Count(d => d.DevBps <= -50),
            Math.Round(worst.DevBps, 1), worst.Date, Math.Round(median, 1), longest, run);
    }

    /// <summary>Breach = 25 bps or more below the peg. Null when the history is shorter than the window plus a day.</summary>
    public static PegOutlook? Estimate(IReadOnlyList<PegDay> days) =>
        FromFlags("peg", days.Select(d => d.DevBps <= BreachBps).ToArray(), 0);

    /// <summary>
    /// Breach = 25 bps or more below the coin's OWN normal (median of the 30 days before). For a coin that always trades
    /// at a discount (USDF sat 30–50 bps below $1 for 180 days), "below the peg" is always true and says nothing;
    /// this asks whether it is worse than usual. For a coin that normally sits at $1 the two measures agree.
    /// </summary>
    public static PegOutlook? EstimateOwnNormal(IReadOnlyList<PegDay> days)
    {
        if (days.Count < NormalDays + Window + 1) return null;
        var flags = new bool[days.Count - NormalDays];
        double reference = 0;
        for (var t = NormalDays; t < days.Count; t++)
        {
            reference = Median(days, t - NormalDays, t);
            flags[t - NormalDays] = days[t].DevBps - reference <= BreachBps;
        }
        return FromFlags("own_normal", flags, Math.Round(Median(days, days.Count - NormalDays, days.Count), 1));
    }

    private static double Median(IReadOnlyList<PegDay> days, int from, int to)
    {
        var v = new List<double>(to - from);
        for (var i = from; i < to; i++) v.Add(days[i].DevBps);
        v.Sort();
        return v.Count % 2 == 1 ? v[v.Count / 2] : (v[v.Count / 2 - 1] + v[v.Count / 2]) / 2;
    }

    private static PegOutlook? FromFlags(string measure, bool[] breach, double reference)
    {
        if (breach.Length < Window + 1) return null;

        var (fromBreach, fromNormal) = Transitions(breach, breach.Length - Window, breach.Length);
        var today = breach[^1];
        var tomorrow = today ? fromBreach : fromNormal;

        // At least one breach day in the next 7: 1 - P(seven normal days in a row)
        var p01 = fromNormal.P;
        var next7 = today
            ? 1 - (1 - fromBreach.P) * Math.Pow(1 - p01, 6)
            : 1 - Math.Pow(1 - p01, 7);

        return new PegOutlook(measure, BreachBps, reference, today, tomorrow, Math.Round(next7, 4), fromBreach, fromNormal, Window, Backtest(breach));
    }

    /// <summary>Breach-after-breach and breach-after-normal, counted over days [from, to).</summary>
    internal static (Probability FromBreach, Probability FromNormal) Transitions(bool[] breach, int from, int to)
    {
        int n10 = 0, n11 = 0, n00 = 0, n01 = 0;
        for (var t = Math.Max(1, from); t < to; t++)
        {
            if (breach[t - 1]) { if (breach[t]) n11++; else n10++; }
            else { if (breach[t]) n01++; else n00++; }
        }
        return (Estimate(n11, n10 + n11), Estimate(n01, n00 + n01));
    }

    /// <summary>
    /// Point estimate (k + 0.5) / (n + 1): never exactly 0 or 1, because 60 days without a breach do not prove
    /// a breach is impossible. Interval: Wilson 95 %. No observations: 50 % with the widest interval.
    /// </summary>
    internal static Probability Estimate(int k, int n)
    {
        if (n == 0) return new Probability(0.5, 0, 1, 0);
        var p = (k + 0.5) / (n + 1);
        const double z = 1.96;
        var phat = (double)k / n;
        var denom = 1 + z * z / n;
        var centre = (phat + z * z / (2 * n)) / denom;
        var half = z * Math.Sqrt(phat * (1 - phat) / n + z * z / (4.0 * n * n)) / denom;
        return new Probability(Math.Round(p, 4), Math.Round(Math.Max(0, centre - half), 3), Math.Round(Math.Min(1, centre + half), 3), n);
    }

    /// <summary>Walk forward: predict each day from the 60 days before it, score with the Brier score.</summary>
    internal static Calibration? Backtest(bool[] breach)
    {
        var preds = new List<(double P, double Baseline, bool Y)>();
        for (var t = Window + 1; t < breach.Length; t++)
        {
            var (fb, fn) = Transitions(breach, t - Window, t);
            var p = breach[t - 1] ? fb.P : fn.P;
            var k = 0;
            for (var i = t - Window; i < t; i++) if (breach[i]) k++;
            var baseline = (k + 0.5) / (Window + 1); // how often it breached lately, whatever today looks like
            preds.Add((p, baseline, breach[t]));
        }
        if (preds.Count == 0) return null;

        double Brier(Func<(double P, double Baseline, bool Y), double> f) =>
            preds.Average(x => Math.Pow(f(x) - (x.Y ? 1 : 0), 2));
        var brier = Brier(x => x.P);
        var baseBrier = Brier(x => x.Baseline);
        var skill = baseBrier == 0 ? 0 : 1 - brier / baseBrier;

        (string, double, double)[] edges = [("under 10 %", 0, 0.1), ("10–50 %", 0.1, 0.5), ("50–90 %", 0.5, 0.9), ("90 % or more", 0.9, 1.01)];
        var bins = edges.Select(e =>
        {
            var inBin = preds.Where(x => x.P >= e.Item2 && x.P < e.Item3).ToList();
            return new CalibrationBin(e.Item1, inBin.Count,
                inBin.Count == 0 ? 0 : Math.Round(inBin.Average(x => x.P), 3),
                inBin.Count == 0 ? 0 : Math.Round(inBin.Average(x => x.Y ? 1.0 : 0.0), 3));
        }).ToList();

        var varied = preds.Any(x => x.Y) && preds.Any(x => !x.Y);
        return new Calibration(preds.Count, Math.Round(brier, 4), Math.Round(baseBrier, 4), varied ? Math.Round(skill, 3) : 0, bins, varied);
    }
}
