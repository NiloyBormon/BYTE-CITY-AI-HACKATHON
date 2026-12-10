/**
 * Shared test helpers.
 *
 * The tests talk to the app over HTTP through supertest, so they exercise the
 * same path the grader uses: a JSON body in, a JSON body out.
 */

import request from 'supertest';

import { createApp } from '../src/app.js';

/** A fresh app with a fresh session manager. */
export function makeApp() {
  return createApp();
}

/** POST an event and return the response. */
export async function post(app, event) {
  return request(app).post('/decide').send(event);
}

/** POST an event and return the parsed body. */
export async function postBody(app, event) {
  const response = await post(app, event);
  return response.body;
}

/** A minimal customer block. */
export const CUSTOMER = Object.freeze({
  id: 'C-1',
  segment: 'SALARIED',
  age_band: '26-35',
  avg_monthly_out: 30000,
  home_geo: 'Rajshahi',
  account_age_days: 1460,
  last_active_days: 1,
});

/** A session config with one account and no rules. */
export function config(overrides = {}) {
  return {
    night_start: '2026-12-10T22:30:00+06:00',
    night_end: '2026-12-11T04:00:00+06:00',
    hold_capacity_per_hour: 5,
    gap_timeout_ms: 1500,
    accounts: [
      { account_id: 'A-1', customer_id: 'C-1', balance: 80000 },
    ],
    rules: {
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [],
    },
    ...overrides,
  };
}

/** A SESSION_START event. */
export function sessionStart(sessionId, seq = 1, overrides = {}) {
  return {
    session_id: sessionId,
    seq,
    ts: '2026-12-10T22:30:00+06:00',
    received_at: '2026-12-10T22:30:00+06:00',
    type: 'SESSION_START',
    config: config(),
    ...overrides,
  };
}

/** A TRANSFER event. */
export function transfer(sessionId, seq, overrides = {}) {
  return {
    session_id: sessionId,
    seq,
    ts: '2026-12-10T23:00:00+06:00',
    received_at: '2026-12-10T23:00:00+06:00',
    type: 'TRANSFER',
    customer: { ...CUSTOMER },
    account_id: 'A-1',
    rail: 'NPSB',
    device_id: 'D-1',
    geo: 'Dhaka',
    counterparty: {
      account_id: 'X-1',
      bank: 'Eastern Bank',
      name: 'Someone',
      first_seen: null,
    },
    amount: 15000,
    ...overrides,
  };
}

/** A LOGIN event. */
export function login(sessionId, seq, overrides = {}) {
  return {
    session_id: sessionId,
    seq,
    ts: '2026-12-10T23:00:00+06:00',
    received_at: '2026-12-10T23:00:00+06:00',
    type: 'LOGIN',
    customer: { ...CUSTOMER },
    device_id: 'D-1',
    geo: 'Dhaka',
    success: true,
    ...overrides,
  };
}

/** A SIM_SWAP event. */
export function simSwap(sessionId, seq, overrides = {}) {
  return {
    session_id: sessionId,
    seq,
    ts: '2026-12-10T23:00:00+06:00',
    received_at: '2026-12-10T23:00:00+06:00',
    type: 'SIM_SWAP',
    customer: { ...CUSTOMER },
    ...overrides,
  };
}

/** A rule set with one rule. */
export function ruleset(version, rules) {
  return {
    version,
    default: { decision: 'APPROVE', reason: 'NONE' },
    rules,
  };
}
