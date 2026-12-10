/**
 * The account ledger.
 *
 * §7.1:
 *   - Each A- account starts with the balance in config.accounts.
 *   - Available balance = after every approved debit, every reserved hold,
 *     and every credit so far.
 *   - APPROVE on money-out debits the amount. HOLD reserves it (lowers the
 *     available balance until an analyst decides). DECLINE changes nothing.
 *   - Money coming in is always credited, even into a frozen account.
 *   - An approved INTERNAL transfer credits the receiving A- account
 *     immediately. A held one credits it only if an analyst later says LEGIT.
 *
 * Amounts are whole Taka and may exceed 32 bits, so every calculation uses
 * Number (a 64-bit double) and never the bitwise operators.
 */

/** The kinds of money movement a ledger can record. */
export const LEDGER_ENTRY = {
  CREDIT: 'CREDIT',
  DEBIT: 'DEBIT',
  RESERVE: 'RESERVE',
  RELEASE: 'RELEASE',
  CAPTURE: 'CAPTURE',
};

export class Ledger {
  constructor(accounts = []) {
    /** @type {Map<string, {account_id: string, customer_id: string, balance: number, frozen: boolean}>} */
    this.accounts = new Map();
    /** @type {object[]} every money movement, oldest first */
    this.entries = [];
    for (const account of accounts) {
      this.accounts.set(account.account_id, {
        account_id: account.account_id,
        customer_id: account.customer_id ?? null,
        balance: Number.isInteger(account.balance) ? account.balance : 0,
        frozen: false,
      });
    }
  }

  /** Does the ledger know this account? */
  has(accountId) {
    return this.accounts.has(accountId);
  }

  /** The account's available balance. Unknown accounts read as 0. */
  balance(accountId) {
    const account = this.accounts.get(accountId);
    return account ? account.balance : 0;
  }

  /** Is the account frozen? */
  isFrozen(accountId) {
    const account = this.accounts.get(accountId);
    return account ? account.frozen : false;
  }

  /** Freeze the account. §7.5: a freeze lasts the rest of the night. */
  freeze(accountId) {
    const account = this.accounts.get(accountId);
    if (!account) return false;
    account.frozen = true;
    return true;
  }

  /** Credit money in. Always applied, even into a frozen account. */
  credit(accountId, amount, reason) {
    const account = this.accounts.get(accountId);
    if (!account) return false;
    account.balance += amount;
    this.entries.push({
      type: LEDGER_ENTRY.CREDIT, account_id: accountId, amount, reason: reason ?? null,
    });
    return true;
  }

  /** Debit money out. Only an approved money-out calls this. */
  debit(accountId, amount, reason) {
    const account = this.accounts.get(accountId);
    if (!account) return false;
    account.balance -= amount;
    this.entries.push({
      type: LEDGER_ENTRY.DEBIT, account_id: accountId, amount, reason: reason ?? null,
    });
    return true;
  }

  /**
   * Reserve money for a hold. The available balance drops now; the money
   * returns only if the hold is released.
   */
  reserve(accountId, amount, reason) {
    const account = this.accounts.get(accountId);
    if (!account) return false;
    account.balance -= amount;
    this.entries.push({
      type: LEDGER_ENTRY.RESERVE, account_id: accountId, amount, reason: reason ?? null,
    });
    return true;
  }

  /** Release a reservation: the money goes back to the available balance. */
  release(accountId, amount, reason) {
    const account = this.accounts.get(accountId);
    if (!account) return false;
    account.balance += amount;
    this.entries.push({
      type: LEDGER_ENTRY.RELEASE, account_id: accountId, amount, reason: reason ?? null,
    });
    return true;
  }

  /** Capture a reservation: the reserved money becomes a final debit. */
  capture(accountId, amount, reason) {
    const account = this.accounts.get(accountId);
    if (!account) return false;
    this.entries.push({
      type: LEDGER_ENTRY.CAPTURE, account_id: accountId, amount, reason: reason ?? null,
    });
    return true;
  }

  /** The ledger's entries, oldest first. */
  history() {
    return this.entries;
  }
}
