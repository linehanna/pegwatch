using System.Text.Json.Nodes;
using PegWatch.Api.Data;

namespace PegWatch.Api.Tests;

public class DatabricksParsingTests
{
    [Fact]
    public void Placeholders_and_parameters_are_rewritten_for_databricks()
    {
        var sql = DatabricksGoldStore.ToDatabricksSql(
            "SELECT * FROM {gold}.fct_alert JOIN {silver}.x WHERE ts >= @since AND alert_type = @alert_type", "workspace");

        Assert.Equal(
            "SELECT * FROM workspace.pegwatch_gold.fct_alert JOIN workspace.pegwatch_silver.x WHERE ts >= :since AND alert_type = :alert_type",
            sql);
    }

    [Fact]
    public void Values_are_parsed_by_column_type()
    {
        var columns = new List<(string, string)>
        {
            ("asset_id", "STRING"), ("risk_score", "BIGINT"), ("score", "DOUBLE"),
            ("price", "DECIMAL"), ("flag", "BOOLEAN"), ("ts", "TIMESTAMP"), ("missing", "DOUBLE"),
        };
        var values = JsonNode.Parse("""["eurc","42","2.33","0.995800000","true","2026-12-05T17:00:00.000Z",null]""")!.AsArray();

        var row = DatabricksGoldStore.ParseRow(columns, values);

        Assert.Equal("eurc", row.String("asset_id"));
        Assert.Equal(42L, row.Long("risk_score"));
        Assert.Equal(2.33, row.Double("score"));
        Assert.Equal(0.9958m, row.Decimal("price"));
        Assert.True(row.Bool("flag"));
        Assert.Equal(new DateTimeOffset(2026, 12, 5, 17, 0, 0, TimeSpan.Zero), row.Timestamp("ts"));
        Assert.Null(row.DoubleOrNull("missing"));
    }
}
