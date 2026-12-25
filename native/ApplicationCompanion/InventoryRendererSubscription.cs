using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace ApplicationCompanion;

// Called on the owning renderer dispatcher after independent document admission.
// A subscription ticket correlates deliveries. It grants no backend or owner authority.
internal sealed class InventoryRendererSubscription
{
    private const int ControlLimit = 1024;
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);
    private const long MaxSafeInteger = 9_007_199_254_740_991;
    private readonly string generation;
    private readonly CancellationToken ownerEnded, rendererEnded;
    private readonly DateTimeOffset expiresAt;
    private readonly long started;
    private readonly TimeSpan lifetime;
    private Ticket? current;
    private long highWater;
    private long revision = -1;
    private bool retired;

    internal sealed class Ticket
    {
        internal Ticket(long subscription) { Subscription = subscription; }
        internal long Subscription { get; }
    }

    internal enum Action { Subscribe, Unsubscribe }
    internal readonly record struct Change(Action Action, Ticket Ticket);

    internal InventoryRendererSubscription(string generation, CancellationToken ownerEnded,
        CancellationToken rendererEnded, DateTimeOffset expiresAt)
    {
        if (!ValidGeneration(generation) || !ownerEnded.CanBeCanceled || !rendererEnded.CanBeCanceled)
            throw new ArgumentException("Inventory lifetime unavailable.");
        this.generation = generation;
        this.ownerEnded = ownerEnded;
        this.rendererEnded = rendererEnded;
        this.expiresAt = expiresAt;
        started = Stopwatch.GetTimestamp();
        lifetime = expiresAt - DateTimeOffset.UtcNow;
    }

    internal bool TryApply(string? message, out Change change)
    {
        change = default;
        if (!Live() || message is null || !TryDecode(message, out var action, out var subscription) || !Live())
            return false;

        if (action == Action.Unsubscribe)
        {
            if (current is null || current.Subscription != subscription) return false;
            change = new Change(action, current);
            current = null;
            return true;
        }

        if (current is not null || subscription <= highWater) return false;
        highWater = subscription;
        revision = -1;
        current = new Ticket(subscription);
        change = new Change(action, current);
        return true;
    }

    // Recheck immediately before delivery as well, on the same dispatcher.
    internal bool IsCurrent(Ticket ticket) => Live() && current is not null && ReferenceEquals(current, ticket);

    internal bool TryAdvance(Ticket ticket, long nextRevision)
    {
        if (!IsCurrent(ticket) || nextRevision < 0 || nextRevision > MaxSafeInteger || nextRevision <= revision)
            return false;
        revision = nextRevision;
        return true;
    }

    internal void Retire()
    {
        retired = true;
        current = null;
    }

    private bool Live()
    {
        if (retired) return false;
        if (ownerEnded.IsCancellationRequested || rendererEnded.IsCancellationRequested ||
            DateTimeOffset.UtcNow >= expiresAt || Stopwatch.GetElapsedTime(started) >= lifetime)
        {
            Retire();
            return false;
        }
        return true;
    }

    private bool TryDecode(string message, out Action action, out long subscription)
    {
        action = default;
        subscription = 0;
        if (message.Length > ControlLimit) return false;
        try
        {
            if (StrictUtf8.GetByteCount(message) > ControlLimit) return false;
            using var doc = JsonDocument.Parse(message, new JsonDocumentOptions { MaxDepth = 2 });
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return false;
            var fields = new HashSet<string>(["version", "type", "generation", "subscription"], StringComparer.Ordinal);
            foreach (var field in root.EnumerateObject())
                if (!fields.Remove(field.Name)) return false;
            if (fields.Count != 0) return false;

            var version = root.GetProperty("version");
            var type = root.GetProperty("type");
            var address = root.GetProperty("generation");
            var id = root.GetProperty("subscription");
            if (version.ValueKind != JsonValueKind.Number || !version.TryGetInt32(out int v) || v != 1 ||
                type.ValueKind != JsonValueKind.String || address.ValueKind != JsonValueKind.String ||
                address.GetString() != generation ||
                id.ValueKind != JsonValueKind.Number || !id.TryGetInt64(out subscription) ||
                subscription < 1 || subscription > MaxSafeInteger)
                return false;

            switch (type.GetString())
            {
                case "inventory.subscribe": action = Action.Subscribe; return true;
                case "inventory.unsubscribe": action = Action.Unsubscribe; return true;
                default: return false;
            }
        }
        catch (EncoderFallbackException) { return false; }
        catch (JsonException) { return false; }
        catch (InvalidOperationException) { return false; } // Invalid escaped Unicode can fail on property access.
    }

    private static bool ValidGeneration(string generation) => generation.Length is >= 1 and <= 80 &&
        generation.All(c => c is >= 'A' and <= 'Z' or >= 'a' and <= 'z' or >= '0' and <= '9' or '-');
}
