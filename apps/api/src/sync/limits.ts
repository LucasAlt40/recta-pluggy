/**
 * Longest a database step of a sync may take. The first import handles the whole history at once,
 * and a Raspberry Pi 3 is many times slower than a computer.
 */
export const SYNC_TX_TIMEOUT_MS = 15 * 60_000;
