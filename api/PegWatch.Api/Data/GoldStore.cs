using System.Globalization;

namespace PegWatch.Api.Data;

/// <summary>Parameter types both backends understand.</summary>
public enum ParamType { String, Timestamp, Int64 }

public sealed record QueryParam(string Name, object Value, ParamType Type);

/// <summary>
/// Read access to the gold layer of one platform. SQL is written once in a dialect both
/// BigQuery and Databricks SQL accept, with {gold}/{silver} placeholders and @named parameters.
/// </summary>
public interface IGoldStore
{
    /// <summary>"gcp" or "databricks".</summary>
    string Name { get; }

    Task<IReadOnlyList<Row>> QueryAsync(string sql, IReadOnlyList<QueryParam> parameters, CancellationToken ct);
}

/// <summary>
/// One result row with values normalised to string, long, double, decimal, bool,
/// DateTimeOffset (UTC) or null, whatever the backend returned.
/// </summary>
public sealed class Row(IReadOnlyDictionary<string, object?> values)
{
    public object? this[string column] =>
        values.TryGetValue(column, out var v) ? v : throw new KeyNotFoundException($"Column '{column}' not in result");

    public string String(string c) => StringOrNull(c) ?? throw Null(c);
    public string? StringOrNull(string c) => this[c] is { } v ? Convert.ToString(v, CultureInfo.InvariantCulture) : null;

    public double Double(string c) => DoubleOrNull(c) ?? throw Null(c);
    public double? DoubleOrNull(string c) => this[c] is { } v ? Convert.ToDouble(v, CultureInfo.InvariantCulture) : null;

    public decimal Decimal(string c) => DecimalOrNull(c) ?? throw Null(c);
    public decimal? DecimalOrNull(string c) => this[c] is { } v ? Convert.ToDecimal(v, CultureInfo.InvariantCulture) : null;

    public long Long(string c) => this[c] is { } v ? Convert.ToInt64(v, CultureInfo.InvariantCulture) : throw Null(c);

    public bool Bool(string c) => BoolOrNull(c) ?? throw Null(c);
    public bool? BoolOrNull(string c) => this[c] is { } v ? Convert.ToBoolean(v, CultureInfo.InvariantCulture) : null;

    public DateTimeOffset Timestamp(string c) => TimestampOrNull(c) ?? throw Null(c);
    public DateTimeOffset? TimestampOrNull(string c) => this[c] switch
    {
        null => null,
        DateTimeOffset d => d.ToUniversalTime(),
        DateTime d => new DateTimeOffset(DateTime.SpecifyKind(d, DateTimeKind.Utc)),
        var v => DateTimeOffset.Parse(Convert.ToString(v, CultureInfo.InvariantCulture)!, CultureInfo.InvariantCulture,
                                      DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal),
    };

    private static InvalidOperationException Null(string c) => new($"Column '{c}' is NULL");
}
