/**
 * Ports: interfaces the application depends on. Infrastructure provides implementations, so
 * printers or external production systems can be swapped without touching use cases.
 */

/** Sends a ready-to-print ZPL document to a physical label printer. */
export interface LabelPrinter {
  readonly name: string;
  send(zpl: string): Promise<void>;
}

/**
 * Future integration with external production systems (ERP/MES, REST or SOAP).
 * Nothing implements it yet on purpose: no invented integrations. The domain never calls
 * these directly; an adapter translates their data into our commands.
 */
export interface ExternalShopOrderSource {
  readonly name: string;
  findShopOrder(
    number: string,
  ): Promise<{ number: string; partNumber: string | null; plannedQty: number | null } | null>;
}
