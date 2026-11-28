interface CameraResponseLifetime {
  destroyed: boolean;
  writableFinished: boolean;
  once(event: 'close', listener: () => void): unknown;
  off(event: 'close', listener: () => void): unknown;
}

/** Tracks response lifetimes independently, including requests to the same device. */
export class CameraRequestLifetimes {
  private readonly active = new Map<AbortController, string | undefined>();

  get size(): number { return this.active.size; }
  controllers(): IterableIterator<AbortController> { return this.active.keys(); }

  start(response: CameraResponseLifetime, scope?: string) {
    const controller = new AbortController();
    const disconnect = () => {
      if (!response.writableFinished) controller.abort();
    };
    this.active.set(controller, scope);
    response.once('close', disconnect);
    if (response.destroyed) disconnect();
    return {
      signal: controller.signal,
      finish: () => {
        response.off('close', disconnect);
        this.active.delete(controller);
      },
    };
  }

  abortScope(scope: string): boolean {
    let cancelled = false;
    for (const [controller, owner] of this.active) {
      if (owner === scope && !controller.signal.aborted) {
        controller.abort();
        cancelled = true;
      }
    }
    return cancelled;
  }
}
