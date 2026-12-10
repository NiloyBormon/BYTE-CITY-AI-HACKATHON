/**
 * Request validation (§6.2).
 *
 * "Each invalid test event has exactly one problem."
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

import { makeApp, post, sessionStart, transfer, login } from './helpers.js';

describe('validation', () => {
  it('reports MISSING_FIELD for a missing session_id', async () => {
    const app = makeApp();
    const event = sessionStart('S-1');
    delete event.session_id;
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MISSING_FIELD');
  });

  it('reports MISSING_FIELD for a missing seq', async () => {
    const app = makeApp();
    const event = sessionStart('S-1');
    delete event.seq;
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MISSING_FIELD');
  });

  it('reports MISSING_FIELD for a missing ts', async () => {
    const app = makeApp();
    const event = sessionStart('S-1');
    delete event.ts;
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MISSING_FIELD');
  });

  it('reports MISSING_FIELD for a missing type', async () => {
    const app = makeApp();
    const event = sessionStart('S-1');
    delete event.type;
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MISSING_FIELD');
  });

  it('reports MISSING_FIELD for a field the type requires', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const event = transfer('S-1', 2);
    delete event.amount;
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MISSING_FIELD');
  });

  it('reports INVALID_FIELD for a non-integer seq', async () => {
    const app = makeApp();
    const event = sessionStart('S-1');
    event.seq = '1';
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'INVALID_FIELD');
  });

  it('reports INVALID_FIELD for an unparseable ts', async () => {
    const app = makeApp();
    const event = sessionStart('S-1');
    event.ts = 'not a timestamp';
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'INVALID_FIELD');
  });

  it('reports INVALID_FIELD for an unknown rail', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const event = transfer('S-1', 2, { rail: 'CARRIER_PIGEON' });
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'INVALID_FIELD');
  });

  it('reports INVALID_FIELD for a non-boolean success', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const event = login('S-1', 2, { success: 'yes' });
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'INVALID_FIELD');
  });

  it('reports INVALID_FIELD for a negative amount', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const event = transfer('S-1', 2, { amount: -500 });
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'INVALID_FIELD');
  });

  it('reports UNKNOWN_TYPE for a type that does not exist', async () => {
    const app = makeApp();
    const event = sessionStart('S-1');
    event.type = 'TELEPORT';
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'UNKNOWN_TYPE');
  });

  it('reports UNKNOWN_SESSION for an event with no SESSION_START', async () => {
    const app = makeApp();
    const response = await post(app, transfer('S-never-started', 1));
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'UNKNOWN_SESSION');
  });

  it('reports UNKNOWN_ACCOUNT for a money event on an unknown account', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const event = transfer('S-1', 2, { account_id: 'A-nope' });
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'UNKNOWN_ACCOUNT');
  });

  it('reports UNKNOWN_ACCOUNT for an INTERNAL transfer to an unknown payee', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const event = transfer('S-1', 2, {
      rail: 'INTERNAL',
      counterparty: { account_id: 'A-nope', bank: 'Bank', name: 'X', first_seen: null },
    });
    const response = await post(app, event);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'UNKNOWN_ACCOUNT');
  });

  it('reports MALFORMED_JSON for a body that is not an object', async () => {
    const app = makeApp();
    const response = await request(app)
      .post('/decide')
      .set('content-type', 'application/json')
      .send('"a string"');
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MALFORMED_JSON');
  });

  it('reports MALFORMED_JSON for a request with no body', async () => {
    const app = makeApp();
    const response = await request(app)
      .post('/decide')
      .set('content-type', 'application/json')
      .send('');
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MALFORMED_JSON');
  });

  it('does not take the seq turn of an invalid event', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    // seq 2 is invalid; seq 3 must still be accepted as the next turn.
    const bad = await post(app, transfer('S-1', 2, { amount: -1 }));
    assert.equal(bad.status, 400);

    const good = await post(app, transfer('S-1', 3));
    assert.equal(good.status, 200);
    assert.equal(good.body.decision, 'APPROVE');
  });

  it('does not change any state for an invalid event', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));

    const before = await post(app, transfer('S-1', 2, { amount: 1000 }));
    assert.equal(before.body.balance_after, 79000);

    // An invalid event at seq 3 must not touch the balance.
    const bad = await post(app, transfer('S-1', 3, { rail: 'NOPE' }));
    assert.equal(bad.status, 400);

    const after = await post(app, transfer('S-1', 4, { amount: 1000 }));
    assert.equal(after.body.balance_after, 78000);
  });
});
