using System.Net;
using System.Net.WebSockets;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;

namespace LiveCommentOverlay.Tests;

public class ChatTests
{
    private const string VideoId = "abc_DEF-123";

    [Theory]
    [InlineData("https://studio.youtube.com/live_chat?is_popout=1&v=abc_DEF-123")]
    [InlineData("https://www.youtube.com/live_chat?v=abc_DEF-123&is_popout=1")]
    [InlineData("  www.youtube.com/watch?v=abc_DEF-123&t=5  ")]
    [InlineData("https://youtu.be/abc_DEF-123?si=x")]
    [InlineData("https://youtube.com/live/abc_DEF-123")]
    [InlineData("https://studio.youtube.com/video/abc_DEF-123/livestreaming")]
    [InlineData("abc_DEF-123")]
    public void Finds_the_video_id(string input) => Assert.Equal(VideoId, ChatUrl.FindVideoId(input));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("hello")]
    [InlineData("https://example.com/live_chat?v=abc_DEF-123")]
    [InlineData("https://notyoutube.com/watch?v=abc_DEF-123")]
    [InlineData("https://youtube.com.evil.test/watch?v=abc_DEF-123")]
    [InlineData("https://www.youtube.com/watch?v=too-short")]
    [InlineData("https://www.youtube.com/watch?v=abc_DEF-123%0A")]
    [InlineData("javascript:abc_DEF-123")]
    public void Rejects_anything_else(string? input) => Assert.Null(ChatUrl.FindVideoId(input));

    [Fact]
    public void Page_prefers_the_unfiltered_chat()
    {
        var cursor = YouTubeChatParser.ParsePage("""
            <script>ytcfg.set({"INNERTUBE_CLIENT_VERSION":"2.1.0"});</script>
            <script>window["ytInitialData"] = {"contents":{"liveChatRenderer":{
              "continuations":[{"timedContinuationData":{"timeoutMs":5000,"continuation":"top"}}],
              "header":{"liveChatHeaderRenderer":{"viewSelector":{"sortFilterSubMenuRenderer":{"subMenuItems":[
                {"continuation":{"reloadContinuationData":{"continuation":"top"}}},
                {"continuation":{"reloadContinuationData":{"continuation":"all"}}}]}}}}
            }}};</script> trailing }}
            """);

        Assert.Equal("all", cursor.Continuation);
        Assert.Equal("2.1.0", cursor.ClientVersion);
    }

    [Fact]
    public void Page_without_chat_reports_the_reason_youtube_gives()
    {
        var error = Assert.Throws<HttpError>(() => YouTubeChatParser.ParsePage(
            """ytInitialData = {"contents":{"messageRenderer":{"text":{"runs":[{"text":"Chat is disabled."}]}}}};"""));
        Assert.Equal("Chat is disabled.", error.Message);

        Assert.Throws<HttpError>(() => YouTubeChatParser.ParsePage("<html>consent</html>"));
        Assert.Throws<HttpError>(() => YouTubeChatParser.ParsePage("ytInitialData { nonsense"));
    }

    [Fact]
    public void Update_is_parsed_into_events_and_unknown_items_are_skipped()
    {
        var page = YouTubeChatParser.ParseUpdate(JsonNode.Parse("""
            {"continuationContents":{"liveChatContinuation":{
              "continuations":[{"invalidationContinuationData":{"timeoutMs":1500,"continuation":"next"}}],
              "actions":[
                {"clickTrackingParams":"x","addChatItemAction":{"item":{"liveChatTextMessageRenderer":{
                  "id":"m1","authorExternalChannelId":"UC1","authorName":{"simpleText":"@sara"},
                  "authorPhoto":{"thumbnails":[{"url":"https://i.test/s32"},{"url":"https://i.test/s64"}]},
                  "authorBadges":[{"liveChatAuthorBadgeRenderer":{"customThumbnail":{}}},
                                  {"liveChatAuthorBadgeRenderer":{"icon":{"iconType":"MODERATOR"}}}],
                  "message":{"runs":[{"text":"سلام "},{"emoji":{"emojiId":"😀"}},
                    {"emoji":{"emojiId":"UC/x","isCustomEmoji":true,"shortcuts":[":cat:"],
                      "image":{"thumbnails":[{"url":"https://i.test/cat"}]}}}]}}}}},
                {"addChatItemAction":{"item":{"liveChatPaidMessageRenderer":{
                  "id":"m2","authorName":{"simpleText":"@ali"},"purchaseAmountText":{"simpleText":"$5.00"},
                  "authorPhoto":{"thumbnails":[{"url":"javascript:alert(1)"}]}}}}},
                {"addChatItemAction":{"item":{"liveChatMembershipItemRenderer":{
                  "id":"m3","authorName":{"simpleText":"@neda"},"headerSubtext":{"runs":[{"text":"Welcome!"}]}}}}},
                {"addChatItemAction":{"item":{"liveChatViewerEngagementMessageRenderer":{"id":"m4"}}}},
                {"removeChatItemAction":{"targetItemId":"m1"}},
                {"removeChatItemByAuthorAction":{"externalChannelId":"UC1"}},
                {"somethingNewAction":{}}, null
              ]}}}
            """), "2.1.0");

        Assert.Equal("next", page.Next.Continuation);
        Assert.Equal(TimeSpan.FromMilliseconds(1500), page.Next.Delay);
        Assert.Equal(5, page.Events.Count);

        var text = Assert.IsType<ChatEvent.Added>(page.Events[0]).Message;
        Assert.Equal(("m1", "UC1", "@sara", "https://i.test/s64", "moderator", "text"),
            (text.Id, text.AuthorId, text.AuthorName, text.AvatarUrl, text.Role, text.Kind));
        Assert.Equal([new("سلام "), new("😀"), new(":cat:", "https://i.test/cat")], text.Parts);

        var paid = Assert.IsType<ChatEvent.Added>(page.Events[1]).Message;
        Assert.Equal(("paid", "$5.00", ""), (paid.Kind, paid.Detail, paid.AvatarUrl));
        var membership = Assert.IsType<ChatEvent.Added>(page.Events[2]).Message;
        Assert.Equal(("membership", "Welcome!"), (membership.Kind, membership.Detail));
        Assert.Equal(new ChatEvent.MessageRemoved("m1"), page.Events[3]);
        Assert.Equal(new ChatEvent.AuthorRemoved("UC1"), page.Events[4]);
    }

    [Fact]
    public void Update_without_a_continuation_means_the_chat_ended()
    {
        Assert.Null(YouTubeChatParser.ParseUpdate(JsonNode.Parse("{}"), "1").Next.Continuation);
    }

    [Fact]
    public async Task Connect_returns_the_page_for_obs()
    {
        using var factory = CreateApp(new FakeYouTube());
        var response = await factory.CreateClient().PostAsync("/api/chat/connect",
            TestSupport.JsonContent($$"""{"url":"https://studio.youtube.com/live_chat?is_popout=1&v={{VideoId}}"}"""));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal($"/chat?v={VideoId}", (string?)(await TestSupport.ReadJson(response))!["path"]);
    }

    [Fact]
    public async Task Connect_explains_bad_links_and_unreadable_chats()
    {
        var youTube = new FakeYouTube { Problem = new HttpError(422, "Chat is disabled.") };
        using var factory = CreateApp(youTube);
        var client = factory.CreateClient();

        var badLink = await client.PostAsync("/api/chat/connect", TestSupport.JsonContent("""{"url":"https://example.com"}"""));
        Assert.Equal(HttpStatusCode.BadRequest, badLink.StatusCode);
        Assert.Equal(0, youTube.Opened);

        var noChat = await client.PostAsync("/api/chat/connect", TestSupport.JsonContent($$"""{"url":"{{VideoId}}"}"""));
        Assert.Equal(HttpStatusCode.UnprocessableEntity, noChat.StatusCode);
        Assert.Equal("Chat is disabled.", (string?)(await TestSupport.ReadJson(noChat))!["error"]);
    }

    [Fact]
    public async Task Pages_share_one_reader_and_get_recent_then_new_messages()
    {
        var youTube = new FakeYouTube();
        youTube.Pages.Enqueue([.. Enumerable.Range(1, 8).Select(Message)]);
        using var factory = CreateApp(youTube);

        var first = await Connect(factory);
        Assert.Empty((await TestSupport.ReceiveJson(first))["messages"]!.AsArray());
        Assert.Equal(["m4", "m5", "m6", "m7", "m8"], Ids(await TestSupport.ReceiveJson(first))); // history is trimmed

        var second = await Connect(factory);
        Assert.Equal(["m4", "m5", "m6", "m7", "m8"], Ids(await TestSupport.ReceiveJson(second)));

        // Repeats are dropped; removals reach every page.
        youTube.Pages.Enqueue([Message(8), Message(9), new ChatEvent.MessageRemoved("m5")]);
        foreach (var page in new[] { first, second })
        {
            var removal = await TestSupport.ReceiveJson(page);
            Assert.Equal(("remove", "m5"), ((string?)removal["type"], (string?)removal["id"]));
            Assert.Equal(["m9"], Ids(await TestSupport.ReceiveJson(page)));
        }

        Assert.Equal(1, youTube.Opened);
        await first.CloseAsync(WebSocketCloseStatus.NormalClosure, null, CancellationToken.None);
        await second.CloseAsync(WebSocketCloseStatus.NormalClosure, null, CancellationToken.None);

        // Nobody was watching any more, so the next page starts a fresh reader.
        var third = await Connect(factory);
        Assert.Empty((await TestSupport.ReceiveJson(third))["messages"]!.AsArray());
        youTube.Pages.Enqueue([Message(10)]);
        Assert.Equal(["m10"], Ids(await TestSupport.ReceiveJson(third)));
        Assert.Equal(2, youTube.Opened);
    }

    [Fact]
    public async Task Chat_socket_requires_a_video_id()
    {
        using var factory = CreateApp(new FakeYouTube());
        Assert.Equal(HttpStatusCode.BadRequest, (await factory.CreateClient().GetAsync("/ws/chat?v=nope")).StatusCode);
    }

    private static ChatEvent Message(int number) => new ChatEvent.Added(
        new ChatMessage($"m{number}", "UC1", "@sara", "", "", "text", "", [new ChatPart($"message {number}")]));

    private static string[] Ids(JsonNode frame) => [.. frame["messages"]!.AsArray().Select(message => (string)message!["id"]!)];

    private static Task<WebSocket> Connect(WebApplicationFactory<Program> factory) =>
        factory.Server.CreateWebSocketClient().ConnectAsync(new Uri($"ws://localhost/ws/chat?v={VideoId}"), CancellationToken.None);

    private static WebApplicationFactory<Program> CreateApp(IYouTubeChatClient youTube) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
            builder.ConfigureServices(services => services.AddSingleton(youTube)));

    private sealed class FakeYouTube : IYouTubeChatClient
    {
        public System.Collections.Concurrent.ConcurrentQueue<IReadOnlyList<ChatEvent>> Pages { get; } = new();

        public HttpError? Problem { get; init; }

        public int Opened { get; private set; }

        public Task<ChatCursor> OpenAsync(string videoId, CancellationToken cancellationToken)
        {
            Opened++;
            return Problem is null
                ? Task.FromResult(new ChatCursor("start", "1", TimeSpan.Zero))
                : Task.FromException<ChatCursor>(Problem);
        }

        public async Task<ChatPage> ReadAsync(ChatCursor cursor, CancellationToken cancellationToken)
        {
            IReadOnlyList<ChatEvent>? events;
            while (!Pages.TryDequeue(out events))
            {
                await Task.Delay(20, cancellationToken);
            }

            return new ChatPage(cursor, events);
        }
    }
}
