import type { Side } from "../config";
import type { Transport } from "./Transport";
import type { PaintMessage } from "../state/types";

/** Single player transport: echoes every message back with no round trip. */
export class LocalTransport<S extends string = Side> implements Transport<S> {
  private handlers: ((message: PaintMessage<S>) => void)[] = [];

  async connect() {}

  disconnect() {
    this.handlers.length = 0;
  }

  send(message: PaintMessage<S>) {
    for (const handler of this.handlers) handler(message);
  }

  onMessage(handler: (message: PaintMessage<S>) => void) {
    this.handlers.push(handler);
  }
}
