export class CoreEventBus {
  #listeners = new Set();

  publish(event) {
    for (const listener of this.#listeners) {
      try { listener(event); } catch { /* A disconnected SSE client must not block state writes. */ }
    }
  }

  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
