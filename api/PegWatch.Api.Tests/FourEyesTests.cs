using PegWatch.Api.Domain;

namespace PegWatch.Api.Tests;

public class FourEyesTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 7, 12, 0, 0, TimeSpan.Zero);

    private static PendingDecision Pending(string action, string first = "anna.lind") =>
        new("aaaaaaaaaaaa", "bbbbbbbbbbbb", "eurc", "gcp", action, first, "", Now);

    [Fact]
    public void Only_reduce_and_exit_need_a_second_approval()
    {
        Assert.False(Desk.NeedsSecondApproval("monitor"));
        Assert.False(Desk.NeedsSecondApproval("hold"));
        Assert.True(Desk.NeedsSecondApproval("reduce"));
        Assert.True(Desk.NeedsSecondApproval("exit"));
    }

    [Fact]
    public void Nobody_approves_their_own_decision()
    {
        Assert.NotNull(Desk.WhyNot(Pending("reduce"), Desk.Find("anna.lind")!));
        Assert.Null(Desk.WhyNot(Pending("reduce"), Desk.Find("johan.berg")!));
    }

    [Fact]
    public void An_exit_needs_the_head_of_market_risk()
    {
        Assert.Equal("An exit needs the head of market risk as second approver.",
                     Desk.WhyNot(Pending("exit"), Desk.Find("johan.berg")!));
        Assert.Null(Desk.WhyNot(Pending("exit"), Desk.Find("sara.ek")!));
        // ...and the head of risk cannot be both pairs of eyes
        Assert.NotNull(Desk.WhyNot(Pending("exit", first: "sara.ek"), Desk.Find("sara.ek")!));
    }

    [Fact]
    public void Replay_of_the_audit_log_keeps_only_open_decisions()
    {
        var lines = new (DateTimeOffset, string)[]
        {
            (Now.AddHours(-2), "AUDIT assistant_decision 111111111111 explanation=aaaaaaaaaaaa asset=eurc backend=gcp recommendation=exit decision=approved officer=anna.lind four_eyes=pending note=weekend, but client=x says sell client=1.2.3.4"),
            (Now.AddHours(-1), "AUDIT assistant_decision 222222222222 explanation=aaaaaaaaaaaa asset=usdt backend=gcp recommendation=reduce decision=rejected officer=johan.berg four_eyes=pending note= client=1.2.3.4"),
            (Now.AddMinutes(-30), "AUDIT assistant_second_approval 222222222222 asset=usdt action=reduce first=johan.berg second=anna.lind outcome=confirmed note= client=1.2.3.4"),
            (Now.AddHours(-30), "AUDIT assistant_decision 333333333333 explanation=aaaaaaaaaaaa asset=usdc backend=gcp recommendation=reduce decision=approved officer=anna.lind four_eyes=pending note= client=1.2.3.4"),
            (Now.AddMinutes(-5), "AUDIT assistant_decision 444444444444 explanation=aaaaaaaaaaaa asset=usdc backend=gcp recommendation=hold decision=approved officer=anna.lind four_eyes=not_required note=four_eyes=pending note= client=1.2.3.4"),
        };

        var open = Desk.Replay(lines, Now);

        Assert.Equal(1, open.Count);                         // 222 resolved, 333 lapsed (30 h), 444 never needed it
        Assert.Equal("111111111111", open[0].DecisionId);
        Assert.Equal("exit", open[0].Action);
        Assert.Equal("anna.lind", open[0].FirstOfficer);
        Assert.Equal("weekend, but client=x says sell", open[0].Note); // a note cannot break the parse
    }
}
