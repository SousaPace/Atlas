import { Socket } from "node:net";
import type { LabelPrinter } from "@/application/ports";

/** Raw ZPL over TCP (Zebra "port 9100" / JetDirect). */
export class NetworkZplPrinter implements LabelPrinter {
  readonly name: string;

  constructor(
    private readonly host: string,
    private readonly port = 9100,
    private readonly timeoutMs = 5000,
  ) {
    this.name = `${host}:${port}`;
  }

  send(zpl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new Socket();
      const fail = (err: Error) => {
        socket.destroy();
        reject(err);
      };
      socket.setTimeout(this.timeoutMs, () => fail(new Error(`Printer ${this.name} timed out`)));
      socket.once("error", fail);
      socket.connect(this.port, this.host, () => {
        socket.end(zpl, "utf8", () => resolve());
      });
    });
  }
}
