/**
 * The API surface (§3.1): /health, /decide, and the shape of the response.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

import { makeApp, post, sessionStart, transfer } from './helpers.js';

describe('GET /health', () => {
  it('answers 200 with status ok', async () => {
    const app = makeApp();
    const response = await request(app).get('/health');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { status: 'ok' });
  });
});

describe('unknown routes', () => {
  it('answers 404 with the JSON error shape, not an HTML page', async () => {
    const app = makeApp();
    const response = await request(app).get('/nope');
    assert.equal(response.status, 404);
    assert.deepEqual(response.body, { error: 'NOT_FOUND' });
    assert.match(response.headers['content-type'], /application\/json/);
  });

  it('answers 404 for a GET on /decide too', async () => {
    const app = makeApp();
    const response = await request(app).get('/decide');
    assert.equal(response.status, 404);
    assert.deepEqual(response.body, { error: 'NOT_FOUND' });
  });
});

describe('GET /', () => {
  it('serves a landing page describing the service', async () => {
    const app = makeApp();
    const response = await request(app).get('/');
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /text\/html/);
    assert.match(response.text, /Night Watch/);
    assert.match(response.text, /\/health/);
    assert.match(response.text, /\/decide/);
  });

  it('does not affect the JSON contract of the API endpoints', async () => {
    const app = makeApp();
    const response = await request(app).get('/health');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { status: 'ok' });
  });
});

describe('POST /decide', () => {
  it('acknowledges a SESSION_START', async () => {
    const app = makeApp();
    const response = await post(app, sessionStart('S-1'));
    assert.equal(response.status, 200);
    assert.equal(response.body.decision, 'ACK');
    assert.deepEqual(response.body.reason_codes, ['NONE']);
    assert.deepEqual(response.body.matched_rules, []);
    assert.deepEqual(response.body.actions, []);
  });

  it('rejects a body that is not JSON with MALFORMED_JSON', async () => {
    const app = makeApp();
    const response = await request(app)
      .post('/decide')
      .set('content-type', 'application/json')
      .send('not json at all');
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MALFORMED_JSON');
  });

  it('rejects a JSON body that is not an object with MALFORMED_JSON', async () => {
    const app = makeApp();
    const response = await request(app)
      .post('/decide')
      .set('content-type', 'application/json')
      .send('[1,2,3]');
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'MALFORMED_JSON');
  });

  it('answers a money event with the full response schema', async () => {
    const app = makeApp();
    await post(app, sessionStart('S-1'));
    const response = await post(app, transfer('S-1', 2));

    assert.equal(response.status, 200);
    assert.equal(response.body.decision, 'APPROVE');
    assert.ok(Array.isArray(response.body.reason_codes));
    assert.ok(Array.isArray(response.body.matched_rules));
    assert.ok(Array.isArray(response.body.actions));
    assert.equal(typeof response.body.balance_after, 'number');
    assert.equal(typeof response.body.facts, 'object');
    assert.equal(typeof response.body.explanation, 'string');
  });
});
