/** per-kind qstash delivery config; omitted fields take the queue default */
export interface IDelivery {
  /** delivery attempts after a failure. 0 — the default — is at-most-once */
  retries?: number;
  /** seconds to hold the msg before its first delivery attempt */
  delay_s?: number;
  /** cloudflare transport only: seconds before retry n (1-based), the last
   * entry for any later one. qstash runs its own backoff and ignores this.
   * omitted fields take `DEFAULT_BACKOFF_S` */
  backoff_s?: number[];
}

export interface IMsg extends IDelivery {
  id: string;
  payload: unknown;
  dedupe: string;
}
