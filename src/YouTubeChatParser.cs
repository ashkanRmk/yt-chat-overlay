using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace LiveCommentOverlay;

/// <summary>
/// Turns YouTube's chat page and chat updates into <see cref="ChatEvent"/>s. The format is undocumented
/// and changes without notice, so anything unrecognised is skipped rather than treated as an error.
/// </summary>
public static partial class YouTubeChatParser
{
    private const string FallbackClientVersion = "2.20261222.00.00";
    private static readonly TimeSpan DefaultDelay = TimeSpan.FromSeconds(2);

    /// <summary>Reads the popup page. Throws <see cref="HttpError"/> when the video has no readable chat.</summary>
    public static ChatCursor ParsePage(string html)
    {
        var contents = ReadInitialData(html)?["contents"];
        var renderer = contents?["liveChatRenderer"];
        if (renderer is null)
        {
            var reason = JoinText(contents?["messageRenderer"]?["text"]);
            throw new HttpError(422, reason.Length > 0 ? reason : "This video has no live chat right now.");
        }

        // The second view is "Live chat" (every message); the page itself defaults to a filtered "Top chat".
        var views = renderer["header"]?["liveChatHeaderRenderer"]?["viewSelector"]?["sortFilterSubMenuRenderer"]?["subMenuItems"] as JsonArray;
        var everything = views is { Count: > 1 } ? ReadContinuation(views[1]?["continuation"]) : null;
        var (continuation, _) = everything ?? ReadContinuation(FirstItem(renderer["continuations"])) ?? (null, DefaultDelay);
        if (continuation is null)
        {
            throw new HttpError(422, "This live chat has ended.");
        }

        var version = ClientVersion().Match(html);
        return new ChatCursor(continuation, version.Success ? version.Groups[1].Value : FallbackClientVersion, TimeSpan.Zero);
    }

    public static ChatPage ParseUpdate(JsonNode? update, string clientVersion)
    {
        var chat = update?["continuationContents"]?["liveChatContinuation"];
        var (continuation, delay) = ReadContinuation(FirstItem(chat?["continuations"])) ?? (null, DefaultDelay);
        var events = (chat?["actions"] as JsonArray ?? [])
            .Select(ParseAction)
            .OfType<ChatEvent>()
            .ToList();
        return new ChatPage(new ChatCursor(continuation, clientVersion, delay), events);
    }

    private static ChatEvent? ParseAction(JsonNode? action)
    {
        if (action?["addChatItemAction"]?["item"] is JsonObject item)
        {
            return ParseItem(item);
        }

        var removedId = Text(action?["removeChatItemAction"]?["targetItemId"])
            ?? Text(action?["markChatItemAsDeletedAction"]?["targetItemId"]);
        if (removedId is not null)
        {
            return new ChatEvent.MessageRemoved(removedId);
        }

        var removedAuthor = Text(action?["removeChatItemByAuthorAction"]?["externalChannelId"])
            ?? Text(action?["markChatItemsByAuthorAsDeletedAction"]?["externalChannelId"]);
        return removedAuthor is null ? null : new ChatEvent.AuthorRemoved(removedAuthor);
    }

    private static ChatEvent? ParseItem(JsonObject item)
    {
        var (name, renderer) = item.FirstOrDefault(entry => entry.Value is JsonObject);
        var (kind, detail) = name switch
        {
            "liveChatTextMessageRenderer" => ("text", ""),
            "liveChatPaidMessageRenderer" or "liveChatPaidStickerRenderer" =>
                ("paid", JoinText(renderer!["purchaseAmountText"])),
            "liveChatMembershipItemRenderer" =>
                ("membership", FirstNonEmpty(JoinText(renderer!["headerPrimaryText"]), JoinText(renderer["headerSubtext"]))),
            _ => ("", ""),
        };
        var id = Text(renderer?["id"]);
        var authorName = JoinText(renderer?["authorName"]);
        if (kind.Length == 0 || id is null || authorName.Length == 0)
        {
            return null;
        }

        var parts = ParseParts(renderer!["message"]);
        if (kind == "text" && parts.Count == 0)
        {
            return null;
        }

        return new ChatEvent.Added(new ChatMessage(
            id,
            Text(renderer["authorExternalChannelId"]) ?? "",
            authorName,
            LargestImage(renderer["authorPhoto"]),
            ParseRole(renderer["authorBadges"]),
            kind,
            detail,
            parts));
    }

    private static List<ChatPart> ParseParts(JsonNode? message)
    {
        var parts = new List<ChatPart>();
        foreach (var run in message?["runs"] as JsonArray ?? [])
        {
            if (Text(run?["text"]) is { Length: > 0 } text)
            {
                parts.Add(new ChatPart(text));
            }
            else if (run?["emoji"] is JsonObject emoji)
            {
                // Standard emoji carry the character itself as their ID; only channel emoji need an image.
                var custom = emoji["isCustomEmoji"] is JsonValue flag && flag.TryGetValue<bool>(out var isCustom) && isCustom;
                var label = custom ? Text(FirstItem(emoji["shortcuts"])) ?? "" : Text(emoji["emojiId"]) ?? "";
                var image = custom ? LargestImage(emoji["image"]) : "";
                if (image.Length > 0 || label.Length > 0)
                {
                    parts.Add(new ChatPart(label, image.Length > 0 ? image : null));
                }
            }
        }

        return parts;
    }

    private static string ParseRole(JsonNode? badges)
    {
        var role = "";
        foreach (var badge in badges as JsonArray ?? [])
        {
            var renderer = badge?["liveChatAuthorBadgeRenderer"];
            var isMembership = renderer?["customThumbnail"] is JsonObject;
            switch (Text(renderer?["icon"]?["iconType"]))
            {
                case "OWNER":
                    return "owner";
                case "MODERATOR":
                    role = "moderator";
                    break;
                case null when isMembership && role.Length == 0:
                    role = "member";
                    break;
            }
        }

        return role;
    }

    private static JsonNode? ReadInitialData(string html)
    {
        var name = html.IndexOf("ytInitialData", StringComparison.Ordinal);
        var start = name < 0 ? -1 : html.IndexOf('{', name);
        if (start < 0)
        {
            return null;
        }

        try
        {
            // Reads one JSON value and ignores the rest of the script that follows it.
            var reader = new Utf8JsonReader(Encoding.UTF8.GetBytes(html[start..]));
            return JsonNode.Parse(ref reader);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    // A continuation is wrapped in an object named after its kind, such as timedContinuationData.
    private static (string? Continuation, TimeSpan Delay)? ReadContinuation(JsonNode? node)
    {
        foreach (var (_, data) in node as JsonObject ?? [])
        {
            if (data is JsonObject && Text(data["continuation"]) is { } continuation)
            {
                var delay = data["timeoutMs"] is JsonValue timeout && timeout.TryGetValue<int>(out var ms)
                    ? TimeSpan.FromMilliseconds(ms)
                    : DefaultDelay;
                return (continuation, delay);
            }
        }

        return null;
    }

    private static string LargestImage(JsonNode? image)
    {
        var url = Text((image?["thumbnails"] as JsonArray)?.LastOrDefault()?["url"]) ?? "";
        if (url.StartsWith("//", StringComparison.Ordinal))
        {
            url = $"https:{url}";
        }

        return url.StartsWith("https://", StringComparison.Ordinal) ? url : "";
    }

    private static string JoinText(JsonNode? node) =>
        Text(node?["simpleText"])
        ?? string.Concat((node?["runs"] as JsonArray ?? []).Select(run => Text(run?["text"])));

    private static string FirstNonEmpty(string first, string second) => first.Length > 0 ? first : second;

    private static JsonNode? FirstItem(JsonNode? node) => (node as JsonArray)?.FirstOrDefault();

    private static string? Text(JsonNode? node) =>
        node is JsonValue value && value.TryGetValue<string>(out var text) ? text : null;

    [GeneratedRegex("\"INNERTUBE_CLIENT_VERSION\":\"([0-9.]+)\"")]
    private static partial Regex ClientVersion();
}
