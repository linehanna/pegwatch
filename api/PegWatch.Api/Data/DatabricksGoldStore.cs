using System.Globalization;
using System.Net.Http.Headers;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace PegWatch.Api.Data;

public sealed class DatabricksOptions
{
    /// <summary>Workspace URL, e.g. https://dbc-xxxx.cloud.databricks.com</summary>
    public string Host { get; set; } = "";
    /// <summary>SQL warehouse id (SQL Warehouses → your warehouse → Connection details).</summary>
    public string WarehouseId { get; set; } = "";
    /// <summary>Personal access token. Set with `dotnet user-secrets`, never in appsettings.</summary>
    public string Token { get; set; } = "";
    public string Catalog { get; set; } = "workspace";
}

/// <summary>
/// Databricks backend via the SQL Statement Execution API (REST, no driver needed).
/// A cold serverless warehouse can take a while to start, so PENDING statements are polled.
/// </summary>
public sealed partial class DatabricksGoldStore(IHttpClientFactory httpFactory, IOptions<DatabricksOptions> options) : IGoldStore
{
    public const string HttpClientName = "databricks";
    private static readonly TimeSpan MaxWait = TimeSpan.FromSeconds(90);
    private readonly DatabricksOptions _opt = options.Value;

    public string Name => "databricks";

    public async Task<IReadOnlyList<Row>> QueryAsync(string sql, IReadOnlyList<QueryParam> parameters, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(_opt.Host) || string.IsNullOrWhiteSpace(_opt.WarehouseId) || string.IsNullOrWhiteSpace(_opt.Token))
            throw new InvalidOperationException("Databricks is not configured (Host, WarehouseId, Token). See api/README.md.");

        var http = httpFactory.CreateClient(HttpClientName);
        http.BaseAddress ??= new Uri(_opt.Host.TrimEnd('/'));
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", _opt.Token);

        var body = new JsonObject
        {
            ["statement"] = ToDatabricksSql(sql, _opt.Catalog),
            ["warehouse_id"] = _opt.WarehouseId,
            ["wait_timeout"] = "30s",
            ["on_wait_timeout"] = "CONTINUE",
            ["format"] = "JSON_ARRAY",
            ["disposition"] = "INLINE",
            ["parameters"] = new JsonArray(parameters.Select(ToJson).ToArray<JsonNode?>()),
        };

        // Buffered body (with Content-Length) rather than a chunked stream: friendlier to proxies
        using var content = new StringContent(body.ToJsonString(), System.Text.Encoding.UTF8, "application/json");
        using var resp = await http.PostAsync("/api/2.0/sql/statements", content, ct);
        var doc = await ReadAsync(resp, ct);

        var started = DateTime.UtcNow;
        while (State(doc) is "PENDING" or "RUNNING")
        {
            if (DateTime.UtcNow - started > MaxWait)
                throw new TimeoutException("Databricks statement did not finish in time (warehouse starting?)");
            await Task.Delay(1000, ct);
            using var poll = await http.GetAsync($"/api/2.0/sql/statements/{doc["statement_id"]}", ct);
            doc = await ReadAsync(poll, ct);
        }
        if (State(doc) != "SUCCEEDED")
            throw new InvalidOperationException($"Databricks statement {State(doc)}: {doc["status"]?["error"]?["message"]}");

        var columns = doc["manifest"]!["schema"]!["columns"]!.AsArray()
            .Select(c => (Name: c!["name"]!.GetValue<string>(), Type: c["type_name"]!.GetValue<string>()))
            .ToList();

        var rows = new List<Row>();
        var chunk = doc["result"];
        while (chunk is not null)
        {
            foreach (var r in chunk["data_array"]?.AsArray() ?? [])
                rows.Add(ParseRow(columns, r!.AsArray()));

            var next = chunk["next_chunk_internal_link"]?.GetValue<string>();
            if (next is null) break;
            using var more = await http.GetAsync(next, ct);
            chunk = await ReadAsync(more, ct);
        }
        return rows;
    }

    /// <summary>{gold}/{silver} → catalog schemas; @name → :name (Databricks named-parameter syntax).</summary>
    internal static string ToDatabricksSql(string sql, string catalog) =>
        ParamMarker().Replace(
            sql.Replace("{gold}", $"{catalog}.pegwatch_gold").Replace("{silver}", $"{catalog}.pegwatch_silver"),
            ":$1");

    internal static Row ParseRow(IReadOnlyList<(string Name, string Type)> columns, JsonArray values)
    {
        var dict = new Dictionary<string, object?>(columns.Count);
        for (var i = 0; i < columns.Count; i++)
            dict[columns[i].Name] = ParseValue(columns[i].Type, values[i]?.GetValue<string>());
        return new Row(dict);
    }

    internal static object? ParseValue(string typeName, string? v) => v is null ? null : typeName switch
    {
        "BOOLEAN" => bool.Parse(v),
        "BYTE" or "SHORT" or "INT" or "LONG" or "BIGINT" => long.Parse(v, CultureInfo.InvariantCulture),
        "FLOAT" or "DOUBLE" => double.Parse(v, CultureInfo.InvariantCulture),
        "DECIMAL" => decimal.Parse(v, NumberStyles.Float, CultureInfo.InvariantCulture),
        "TIMESTAMP" or "TIMESTAMP_NTZ" or "DATE" => DateTimeOffset.Parse(v, CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal),
        _ => v,
    };

    private static JsonObject ToJson(QueryParam p) => new()
    {
        ["name"] = p.Name,
        ["type"] = p.Type switch { ParamType.Timestamp => "TIMESTAMP", ParamType.Int64 => "BIGINT", _ => "STRING" },
        ["value"] = p.Value switch
        {
            DateTimeOffset d => d.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture),
            var v => Convert.ToString(v, CultureInfo.InvariantCulture),
        },
    };

    private static string? State(JsonNode doc) => doc["status"]?["state"]?.GetValue<string>();

    private static async Task<JsonNode> ReadAsync(HttpResponseMessage resp, CancellationToken ct)
    {
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new HttpRequestException($"Databricks API {(int)resp.StatusCode}: {text}");
        return JsonNode.Parse(text)!;
    }

    [GeneratedRegex(@"@([A-Za-z_]\w*)")]
    private static partial Regex ParamMarker();
}
