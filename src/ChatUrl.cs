using System.Text.RegularExpressions;

namespace LiveCommentOverlay;

/// <summary>
/// Finds the video ID in whatever the operator pastes: a chat popup link, any other YouTube link to the
/// stream, or the bare ID. Only the ID is ever used, so no other part of the input reaches a request.
/// </summary>
public static partial class ChatUrl
{
    public static string? FindVideoId(string? input)
    {
        var value = input?.Trim() ?? "";
        if (IsVideoId(value))
        {
            return value;
        }

        if (!value.Contains("://", StringComparison.Ordinal))
        {
            value = $"https://{value}";
        }

        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
        {
            return null;
        }

        var segments = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);
        string? candidate = null;
        if (uri.Host == "youtu.be")
        {
            candidate = segments.FirstOrDefault();
        }
        else if (uri.Host == "youtube.com" || uri.Host.EndsWith(".youtube.com", StringComparison.Ordinal))
        {
            candidate = System.Web.HttpUtility.ParseQueryString(uri.Query)["v"];
            if (candidate is null && segments is ["live" or "video" or "embed", var id, ..])
            {
                candidate = id;
            }
        }

        return IsVideoId(candidate) ? candidate : null;
    }

    public static bool IsVideoId(string? value) => value is not null && VideoId().IsMatch(value);

    [GeneratedRegex(@"\A[A-Za-z0-9_-]{11}\z")]
    private static partial Regex VideoId();
}
