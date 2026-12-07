using PegWatch.Api.Data;
using PegWatch.Api.Domain;

namespace PegWatch.Api.Tests;

public class OpsTests
{
    private static Row R(params (string, object?)[] cols) => new(cols.ToDictionary(c => c.Item1, c => c.Item2));

    private static Row Total(long explanations, long cached, long fallbacks, long checkedAnswers, long flagged, long? p95) =>
        R(("row_type", "total"), ("day", null), ("explanations", explanations), ("cached", cached), ("fallbacks", fallbacks),
          ("checked", checkedAnswers), ("flagged", flagged), ("p50_ms", 4688L), ("p95_ms", p95), ("decisions", 4L),
          ("approved", 3L), ("last_event", new DateTimeOffset(2026, 12, 7, 11, 0, 0, TimeSpan.Zero)));

    [Fact]
    public void Rates_are_computed_on_fresh_answers_only()
    {
        // 10 explanations, 2 served from cache → 8 fresh: 1 fallback, 7 fact-checked of which 1 flagged
        var s = OpsService.ToStats([Total(10, 2, 1, 7, 1, 9000),
            R(("row_type", "day"), ("day", new DateTime(2026, 12, 7)), ("explanations", 10L), ("cached", null),
              ("fallbacks", 1L), ("checked", null), ("flagged", 1L), ("p50_ms", null), ("p95_ms", null),
              ("decisions", 4L), ("approved", null), ("last_event", null))]);

        Assert.Equal(0.125, s.FallbackRate);
        Assert.Equal(6.0 / 7, s.FactCheckPassRate);
        Assert.Equal(0.75, s.ApprovalRate);
        Assert.Equal("warn", s.Status); // 86% pass rate is under the 90% bar
        Assert.Equal(new DateOnly(2026, 12, 7), s.Days[0].Day);
    }

    [Fact]
    public void A_healthy_week_is_ok_and_an_empty_week_is_none()
    {
        Assert.Equal("ok", OpsService.ToStats([Total(10, 2, 0, 8, 0, 6000)]).Status);
        Assert.Equal("warn", OpsService.ToStats([Total(10, 2, 0, 8, 0, 20_000)]).Status); // p95 over 15 s
        Assert.Equal("none", OpsService.ToStats([Total(0, 0, 0, 0, 0, null)]).Status);
    }
}
