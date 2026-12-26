/** What GET /api/pair answers (docs/protocol.md, "Pairing"). */
export interface PairInfo {
  qr: string;
  code: string;
  waitS: number;
  address: string;
  phones: number;
}

/** "482913" as two groups of three. */
export const spaced = (code: string): [string, string] => [code.slice(0, 3), code.slice(3)];

/** Says when a phone joins while the panel is open. One that was there before, or that left, does not count. */
export class PairWatch {
  private last: number | undefined;

  joined(phones: number): boolean {
    const more = this.last !== undefined && phones > this.last;
    this.last = phones;
    return more;
  }
}
