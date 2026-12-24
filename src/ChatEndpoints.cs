using System.Text.Json.Nodes;

namespace LiveCommentOverlay;

/// <summary>
/// The live chat stream: <c>POST /api/chat/connect</c> turns a pasted chat link into the page to use in
/// OBS (after checking the chat can be read), and <c>/ws/chat?v=ID</c> feeds that page.
/// </summary>
public static class ChatEndpoints
{
    private const long MaxBodyBytes = 4 * 1024;

    public static IEndpointRouteBuilder MapChatEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapPost("/api/chat/connect", async (HttpRequest request, HttpResponse response, IYouTubeChatClient youTube) =>
        {
            response.Headers.CacheControl = "no-store";
            var body = await JsonBody.ReadAsync(request, MaxBodyBytes) as JsonObject;
            var url = body?["url"] is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;
            var videoId = ChatUrl.FindVideoId(url)
                ?? throw new HttpError(StatusCodes.Status400BadRequest, "That is not a YouTube live chat link.");

            await youTube.OpenAsync(videoId, request.HttpContext.RequestAborted);
            return Results.Json(new { ok = true, path = $"/chat?v={videoId}" }, contentType: "application/json; charset=utf-8");
        });

        endpoints.Map("/ws/chat", async (HttpContext context, ChatFeedHub hub) =>
        {
            var videoId = context.Request.Query["v"].ToString();
            if (!context.WebSockets.IsWebSocketRequest || !ChatUrl.IsVideoId(videoId))
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            await hub.HandleClientAsync(videoId, socket, context.RequestAborted);
        });

        return endpoints;
    }
}
