using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.Channels;

namespace LiveCommentOverlay;

/// <summary>
/// Streams live chats to connected pages. A chat is read only while at least one page is watching it,
/// and pages watching the same chat share one reader, so nothing runs when OBS is closed.
/// </summary>
public sealed class ChatFeedHub(IYouTubeChatClient youTube, JsonSerializerOptions json, ILogger<ChatFeedHub> logger)
{
    private const int RecentCount = 5;
    private const int RememberedIds = 2000;
    private const int OutboxSize = 256;

    // YouTube suggests up to 15 seconds for quiet chats, too slow to feel live on stream.
    private static readonly TimeSpan MinDelay = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan MaxDelay = TimeSpan.FromSeconds(2.5);
    private static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(15);

    private readonly Lock _lock = new();
    private readonly Dictionary<string, Feed> _feeds = [];

    private sealed class Feed
    {
        public HashSet<Channel<byte[]>> Outboxes { get; } = [];

        public List<ChatMessage> Recent { get; } = [];

        public HashSet<string> SeenIds { get; } = [];

        public Queue<string> SeenOrder { get; } = new();

        public CancellationTokenSource Stop { get; } = new();
    }

    /// <summary>Sends the recent messages, then everything new, until the page disconnects.</summary>
    public async Task HandleClientAsync(string videoId, WebSocket socket, CancellationToken cancellationToken)
    {
        // A page too slow to keep up skips old frames instead of holding memory.
        var outbox = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(OutboxSize)
        {
            FullMode = BoundedChannelFullMode.DropOldest,
        });
        var feed = Join(videoId, outbox);
        using var closed = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var sending = SendAsync(socket, outbox.Reader, closed.Token);

        try
        {
            var buffer = new byte[1024];
            while (socket.State == WebSocketState.Open)
            {
                var result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), cancellationToken);
                if (result.MessageType == WebSocketMessageType.Close)
                {
                    break;
                }
            }
        }
        catch (Exception error) when (error is OperationCanceledException or WebSocketException)
        {
            // The page went away without closing.
        }
        finally
        {
            Leave(videoId, feed, outbox);
            await closed.CancelAsync();
            await sending;
        }

        if (socket.State == WebSocketState.CloseReceived)
        {
            await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, CancellationToken.None);
        }
    }

    private Feed Join(string videoId, Channel<byte[]> outbox)
    {
        lock (_lock)
        {
            if (!_feeds.TryGetValue(videoId, out var feed))
            {
                feed = new Feed();
                _feeds[videoId] = feed;
                _ = Task.Run(() => RunAsync(videoId, feed, feed.Stop.Token));
            }

            feed.Outboxes.Add(outbox);
            outbox.Writer.TryWrite(Serialize(new { type = "init", messages = feed.Recent }));
            return feed;
        }
    }

    private void Leave(string videoId, Feed feed, Channel<byte[]> outbox)
    {
        lock (_lock)
        {
            feed.Outboxes.Remove(outbox);
            if (feed.Outboxes.Count == 0)
            {
                _feeds.Remove(videoId);
                feed.Stop.Cancel();
            }
        }
    }

    private static async Task SendAsync(WebSocket socket, ChannelReader<byte[]> outbox, CancellationToken cancellationToken)
    {
        try
        {
            await foreach (var frame in outbox.ReadAllAsync(cancellationToken))
            {
                await socket.SendAsync(frame, WebSocketMessageType.Text, endOfMessage: true, cancellationToken);
            }
        }
        catch (Exception error) when (error is OperationCanceledException or WebSocketException or ObjectDisposedException)
        {
            // The page went away; the receive loop cleans up.
        }
    }

    private async Task RunAsync(string videoId, Feed feed, CancellationToken cancellationToken)
    {
        string? lastProblem = null;
        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                var cursor = await youTube.OpenAsync(videoId, cancellationToken);
                lastProblem = null;
                while (cursor.Continuation is not null)
                {
                    var page = await youTube.ReadAsync(cursor, cancellationToken);
                    Publish(feed, page.Events);
                    cursor = page.Next;
                    await Task.Delay(Clamp(cursor.Delay), cancellationToken);
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception error)
            {
                // Never shown on stream: the page simply stays empty until the chat is back.
                if (error.Message != lastProblem)
                {
                    logger.LogWarning("Live chat {VideoId}: {Problem} Retrying.", videoId, error.Message);
                    lastProblem = error.Message;
                }
            }

            try
            {
                await Task.Delay(RetryDelay, cancellationToken);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }

    private void Publish(Feed feed, IReadOnlyList<ChatEvent> events)
    {
        lock (_lock)
        {
            var isHistory = feed.SeenIds.Count == 0;
            var added = new List<ChatMessage>();
            foreach (var chatEvent in events)
            {
                switch (chatEvent)
                {
                    case ChatEvent.Added { Message: var message } when Remember(feed, message.Id):
                        added.Add(message);
                        break;
                    case ChatEvent.MessageRemoved { Id: var id }:
                        added.RemoveAll(message => message.Id == id);
                        feed.Recent.RemoveAll(message => message.Id == id);
                        Broadcast(feed, new { type = "remove", id });
                        break;
                    case ChatEvent.AuthorRemoved { AuthorId: var authorId }:
                        added.RemoveAll(message => message.AuthorId == authorId);
                        feed.Recent.RemoveAll(message => message.AuthorId == authorId);
                        Broadcast(feed, new { type = "remove", authorId });
                        break;
                }
            }

            if (isHistory)
            {
                added = added.TakeLast(RecentCount).ToList();
            }

            if (added.Count == 0)
            {
                return;
            }

            feed.Recent.AddRange(added);
            feed.Recent.RemoveRange(0, Math.Max(0, feed.Recent.Count - RecentCount));
            Broadcast(feed, new { type = "add", messages = added });
        }
    }

    /// <summary>False if the message was already published, as happens after reconnecting.</summary>
    private static bool Remember(Feed feed, string id)
    {
        if (!feed.SeenIds.Add(id))
        {
            return false;
        }

        feed.SeenOrder.Enqueue(id);
        if (feed.SeenOrder.Count > RememberedIds)
        {
            feed.SeenIds.Remove(feed.SeenOrder.Dequeue());
        }

        return true;
    }

    private void Broadcast(Feed feed, object frame)
    {
        var bytes = Serialize(frame);
        foreach (var outbox in feed.Outboxes)
        {
            outbox.Writer.TryWrite(bytes);
        }
    }

    private byte[] Serialize(object frame) => JsonSerializer.SerializeToUtf8Bytes(frame, json);

    private static TimeSpan Clamp(TimeSpan delay) =>
        delay < MinDelay ? MinDelay : delay > MaxDelay ? MaxDelay : delay;
}
