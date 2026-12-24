using System.Text.Json.Serialization;

namespace LiveCommentOverlay;

/// <summary>A piece of a chat message: either text, or a custom emoji image with its name.</summary>
public sealed record ChatPart(
    string Text,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ImageUrl = null);

/// <summary>
/// One message of a live chat. <c>Role</c> is <c>owner</c>, <c>moderator</c>, <c>member</c> or empty;
/// <c>Kind</c> is <c>text</c>, <c>paid</c> (Super Chat/Sticker) or <c>membership</c>; <c>Detail</c> is
/// the paid amount or the membership announcement, otherwise empty.
/// </summary>
public sealed record ChatMessage(
    string Id,
    string AuthorId,
    string AuthorName,
    string AvatarUrl,
    string Role,
    string Kind,
    string Detail,
    IReadOnlyList<ChatPart> Parts);

/// <summary>Something that happened in a live chat.</summary>
public abstract record ChatEvent
{
    public sealed record Added(ChatMessage Message) : ChatEvent;

    /// <summary>A moderator removed one message.</summary>
    public sealed record MessageRemoved(string Id) : ChatEvent;

    /// <summary>A moderator removed everything by one author.</summary>
    public sealed record AuthorRemoved(string AuthorId) : ChatEvent;
}

/// <summary>Where to continue reading a chat. A null continuation means the chat has ended.</summary>
public sealed record ChatCursor(string? Continuation, string ClientVersion, TimeSpan Delay);

public sealed record ChatPage(ChatCursor Next, IReadOnlyList<ChatEvent> Events);
