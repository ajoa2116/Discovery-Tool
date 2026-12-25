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
    }

    private static void Require(bool condition)
    {
        if (!condition) throw new InvalidOperationException("Inventory renderer subscription regression.");
    }
}
