using System.Globalization;
using Google.Cloud.BigQuery.V2;
using Microsoft.Extensions.Options;

namespace PegWatch.Api.Data;

public sealed class BigQueryOptions
{
    public string ProjectId { get; set; } = "pegwatch";
}

/// <summary>
/// BigQuery backend. Authenticates with Application Default Credentials:
/// locally `gcloud auth application-default login`, on Cloud Run the service account.
/// </summary>
public sealed class BigQueryGoldStore(IOptions<BigQueryOptions> options) : IGoldStore
{
    private readonly string _projectId = options.Value.ProjectId;
    private readonly Lazy<BigQueryClient> _client = new(() => BigQueryClient.Create(options.Value.ProjectId), LazyThreadSafetyMode.PublicationOnly);  // retries after a failed login

    public string Name => "gcp";

    public async Task<IReadOnlyList<Row>> QueryAsync(string sql, IReadOnlyList<QueryParam> parameters, CancellationToken ct)
    {
        var text = sql.Replace("{gold}", $"{_projectId}.pegwatch_gold").Replace("{silver}", $"{_projectId}.pegwatch_silver")
            .Replace("{ops}", $"{_projectId}.pegwatch_ops"); // Cloud Logging sink (GCP only)
        var bqParams = parameters.Select(p => new BigQueryParameter(p.Name, p.Type switch
        {
            ParamType.Timestamp => BigQueryDbType.Timestamp,
            ParamType.Int64 => BigQueryDbType.Int64,
            _ => BigQueryDbType.String,
        }, p.Value)).ToList();

        var result = await _client.Value.ExecuteQueryAsync(text, bqParams, cancellationToken: ct);
        var fields = result.Schema.Fields.Select(f => f.Name).ToList();

        var rows = new List<Row>();
        await foreach (var r in result.GetRowsAsync().WithCancellation(ct))
        {
            var values = new Dictionary<string, object?>(fields.Count);
            foreach (var name in fields) values[name] = Normalise(r[name]);
            rows.Add(new Row(values));
        }
        return rows;
    }

    private static object? Normalise(object? v) => v switch
    {
        null => null,
        DateTime dt => new DateTimeOffset(DateTime.SpecifyKind(dt, DateTimeKind.Utc)),
        BigQueryNumeric n => decimal.Parse(n.ToString(), CultureInfo.InvariantCulture),
        _ => v,
    };
}
