namespace ApplicationCompanion;

// A document binding supplied by the owning dispatcher after admission.
// This class does not establish document, process, or production trust.
internal sealed class InventoryRendererAttachment(
    object renderer, string source, InventoryRendererSubscription subscription,
    Func<bool> documentCurrent, Action<string> post)
{
    private bool detached;

    internal bool TryReceive(object? sender, string messageSource, string? json,
        out InventoryRendererSubscription.Change change)
    {
        change = default;
        return ReferenceEquals(sender, renderer) && messageSource == source && CheckDocument() &&
            subscription.TryApply(json, out change);
    }

    internal bool TryDeliver(InventoryRendererSubscription.Ticket ticket, long revision,
        InventoryRendererSubscription.InventoryRow[] rows)
    {
        if (!CheckDocument()) return false;
        bool sent = false;
        subscription.TryPostSnapshot(ticket, revision, rows, frame =>
        {
            // This delegate must synchronously post to the bound document.
            if (!CheckDocument() || !subscription.IsCurrent(ticket)) return;
            post(frame);
            sent = true;
        });
        return sent;
    }

    internal bool IsLive => CheckDocument() && subscription.IsLive;

    internal void Detach()
    {
        detached = true;
        subscription.Retire();
    }

    private bool CheckDocument()
    {
        if (detached) return false;
        try
        {
            if (documentCurrent() && !detached) return true;
        }
        catch { /* An unavailable document must not keep authority. */ }
        Detach();
        return false;
    }
}
