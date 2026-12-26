namespace ApplicationCompanion;

// In-memory regression cases used only by the explicit companion self-test.
internal static class InventoryRendererSubscriptionTests
{
    internal static void Run()
    {
        using var owner = new CancellationTokenSource();
        using var renderer = new CancellationTokenSource();
        var end = DateTimeOffset.UtcNow.AddMinutes(1);
        InventoryRendererSubscription? withoutOwner = null;
        try
        {
            withoutOwner = new InventoryRendererSubscription("session-a", CancellationToken.None, renderer.Token, end);
        }
        catch (ArgumentException) { /* No owner lifetime means no gate and no delivery ticket. */ }
        Require(withoutOwner is null);

        var lifetime = new InventoryRendererSubscription("session-a", owner.Token, renderer.Token, end);
        const string subscribe = """{"version":1,"type":"inventory.subscribe","generation":"session-a","subscription":1}""";
        const string unsubscribe = """{"version":1,"type":"inventory.unsubscribe","generation":"session-a","subscription":1}""";

        foreach (var invalid in new[] {
            subscribe.Replace("session-a", "foreign"),
            subscribe.Replace("\"version\":1", "\"version\":2"),
            subscribe.Replace("\"version\":1", "\"version\":1,\"version\":1"),
            subscribe.Replace("\"version\":1", "\"version\":1,\"credential\":\"forbidden\""),
            subscribe.Replace("\"version\":1", "\"version\":\"1\""),
            subscribe.Replace("\"subscription\":1", "\"subscription\":9007199254740992"),
            subscribe.Replace("inventory.subscribe", "inventory.configure"),
            subscribe + new string(' ', 1024),
            "null",
            "{",
            """{"version":1,"type":"inventory.subscribe","generation":"\uD800","subscription":1}"""
        })
            Require(!lifetime.TryApply(invalid, out _));

        Require(!lifetime.TryApply(null, out _));
        Require(!lifetime.TryApply(subscribe.Replace("session-a", new string((char)0xD800, 1)), out _));
        Require(lifetime.TryApply(subscribe, out var first));
        Require(first.Action == InventoryRendererSubscription.Action.Subscribe && first.Ticket.Subscription == 1);
        Require(!lifetime.TryApply(subscribe, out _));
        Require(lifetime.TryAdvance(first.Ticket, 2));
        Require(!lifetime.TryAdvance(first.Ticket, 2));
        Require(!lifetime.TryAdvance(first.Ticket, 1));
        Require(!lifetime.TryAdvance(new InventoryRendererSubscription.Ticket(1), 3));
        Require(!lifetime.TryApply(unsubscribe.Replace(":1}", ":2}"), out _));
        Require(lifetime.IsCurrent(first.Ticket));
        Require(lifetime.TryApply(unsubscribe, out var removed) && ReferenceEquals(removed.Ticket, first.Ticket));
        Require(!lifetime.IsCurrent(first.Ticket));
        Require(!lifetime.TryApply(subscribe, out _));
        Require(lifetime.TryApply(subscribe.Replace(":1}", ":2}"), out var second));
        Require(!lifetime.TryAdvance(first.Ticket, 3));
        Require(lifetime.TryAdvance(second.Ticket, 0));
        renderer.Cancel();
        Require(!lifetime.TryAdvance(second.Ticket, 1));
        Require(!lifetime.TryApply(subscribe.Replace(":1}", ":3}"), out _));

        using var secondRenderer = new CancellationTokenSource();
        var onOwnerLoss = new InventoryRendererSubscription("session-a", owner.Token, secondRenderer.Token, end);
        Require(onOwnerLoss.TryApply(subscribe, out var owned));
        owner.Cancel();
        Require(!onOwnerLoss.IsCurrent(owned.Ticket));
        var expired = new InventoryRendererSubscription("session-a", secondRenderer.Token, secondRenderer.Token,
            DateTimeOffset.UtcNow.AddSeconds(-1));
        Require(!expired.TryApply(subscribe, out _));
        var shutdown = new InventoryRendererSubscription("session-a", secondRenderer.Token, secondRenderer.Token, end);
        Require(shutdown.TryApply(subscribe, out var live));
        shutdown.Retire();
        shutdown.Retire();
        Require(!shutdown.IsCurrent(live.Ticket));
        Require(!shutdown.TryApply(subscribe.Replace(":1}", ":2}"), out _));

        using var rendererHost = new CancellationTokenSource();
        using var nativeOwner = new CancellationTokenSource();
        var transport = new InventoryRendererSubscription("session-a", nativeOwner.Token, rendererHost.Token, end);
        var outputs = new List<string>();
        var row = new InventoryRendererSubscription.InventoryRow("camera-1", "192.0.2.1", "02:00:00:00:00:01", "Fixture", null);
        Require(!transport.TryApply(subscribe.Replace("session-a", "foreign"), out _));
        Require(!transport.TryApply("{", out _));
        Require(transport.TryApply(subscribe, out var request));
        Require(!transport.TryApply(subscribe, out _));
        Require(!transport.TryPostSnapshot(request.Ticket, 1, [row, row], outputs.Add));
        Require(!transport.TryPostSnapshot(request.Ticket, 1, [row with { ipAddress = "192.000.2.1" }], outputs.Add));
        Require(!transport.TryPostSnapshot(request.Ticket, 1, [row with { macAddress = "03:00:00:00:00:01" }], outputs.Add));
        Require(outputs.Count == 0);
        Require(transport.TryPostSnapshot(request.Ticket, 1, [row], outputs.Add));
        using (var frame = System.Text.Json.JsonDocument.Parse(outputs.Single()))
        {
            var root = frame.RootElement;
            var snapshot = root.GetProperty("snapshot");
            var payload = snapshot.GetProperty("rows")[0];
            Require(root.GetProperty("version").GetInt32() == 1 &&
                root.GetProperty("type").GetString() == "inventory.snapshot" &&
                root.GetProperty("generation").GetString() == "session-a" &&
                root.GetProperty("subscription").GetInt64() == 1);
            Require(snapshot.GetProperty("version").GetInt32() == 1 &&
                snapshot.GetProperty("generation").GetString() == "session-a" &&
                snapshot.GetProperty("revision").GetInt64() == 1);
            Require(payload.EnumerateObject().Select(field => field.Name)
                .SequenceEqual(new[] { "id", "ipAddress", "macAddress", "manufacturer", "model" }));
        }
        Require(!transport.TryPostSnapshot(request.Ticket, 1, [row], outputs.Add));
        Require(transport.TryApply(unsubscribe, out _));
        Require(transport.TryApply(subscribe.Replace(":1}", ":2}"), out var replacement));
        Require(!transport.TryPostSnapshot(request.Ticket, 2, [row], outputs.Add));
        rendererHost.Cancel();
        Require(!transport.TryPostSnapshot(replacement.Ticket, 2, [row], outputs.Add));

        using var liveRenderer = new CancellationTokenSource();
        var ownerLoss = new InventoryRendererSubscription("session-a", nativeOwner.Token, liveRenderer.Token, end);
        Require(ownerLoss.TryApply(subscribe, out var ownerRequest));
        nativeOwner.Cancel();
        Require(!ownerLoss.TryPostSnapshot(ownerRequest.Ticket, 1, [row], outputs.Add));

        using var nextOwner = new CancellationTokenSource();
        var shutdownTransport = new InventoryRendererSubscription("session-a", nextOwner.Token, liveRenderer.Token, end);
        Require(shutdownTransport.TryApply(subscribe, out var shutdownRequest));
        shutdownTransport.Retire();
        Require(!shutdownTransport.TryPostSnapshot(shutdownRequest.Ticket, 1, [row], outputs.Add));
        Require(outputs.Count == 1);

    }

    private static void Require(bool condition)
    {
        if (!condition) throw new InvalidOperationException("Inventory renderer subscription regression.");
    }
}
