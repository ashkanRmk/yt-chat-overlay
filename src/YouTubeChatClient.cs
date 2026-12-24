using System.Text.Json;
using System.Text.Json.Nodes;

namespace LiveCommentOverlay;

public interface IYouTubeChatClient
{
    /// <summary>Opens a chat. Throws <see cref="HttpError"/> with a readable reason when it cannot be read.</summary>
    Task<ChatCursor> OpenAsync(string videoId, CancellationToken cancellationToken);

    /// <summary>Reads what happened since the cursor. The first read returns the recent history.</summary>
    Task<ChatPage> ReadAsync(ChatCursor cursor, CancellationToken cancellationToken);
}

/// <summary>
/// Reads a public or unlisted live chat the way YouTube's own popup does, signed out. Being signed out
/// also means messages arrive in their original language, never translated. See
/// <c>docs/adr/0002-read-live-chat-like-the-youtube-popup.md</c>.
/// </summary>
public sealed class YouTubeChatClient(HttpClient http) : IYouTubeChatClient
{
    private const string UpdatesUrl = "https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?prettyPrint=false";

    public static void Configure(HttpClient http)
    {
        http.Timeout = TimeSpan.FromSeconds(15);
        // YouTube serves the full chat page only to browsers it recognises.
        http.DefaultRequestHeaders.UserAgent.ParseAdd(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36");
        http.DefaultRequestHeaders.AcceptLanguage.ParseAdd("en");
    }

    public async Task<ChatCursor> OpenAsync(string videoId, CancellationToken cancellationToken)
    {
        var html = await RequestAsync(async () =>
            await http.GetStringAsync($"https://www.youtube.com/live_chat?is_popout=1&v={videoId}", cancellationToken), cancellationToken);
        return YouTubeChatParser.ParsePage(html);
    }

    public async Task<ChatPage> ReadAsync(ChatCursor cursor, CancellationToken cancellationToken)
    {
        var request = new
        {
            context = new { client = new { clientName = "WEB", clientVersion = cursor.ClientVersion, hl = "en" } },
            continuation = cursor.Continuation,
        };
        var update = await RequestAsync(async () =>
        {
            using var response = await http.PostAsJsonAsync(UpdatesUrl, request, cancellationToken);
            response.EnsureSuccessStatusCode();
            return await response.Content.ReadFromJsonAsync<JsonNode>(cancellationToken);
        }, cancellationToken);
        return YouTubeChatParser.ParseUpdate(update, cursor.ClientVersion);
    }

    private static async Task<T> RequestAsync<T>(Func<Task<T>> send, CancellationToken cancellationToken)
    {
        try
        {
            return await send();
        }
        catch (Exception error) when (
            error is HttpRequestException or JsonException
            || (error is OperationCanceledException && !cancellationToken.IsCancellationRequested))
        {
            throw new HttpError(StatusCodes.Status502BadGateway, "Could not reach YouTube. Check your connection and try again.");
        }
    }
}
