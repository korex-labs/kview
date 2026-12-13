import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedGet, deliveryClass, PayloadRejection, privacyCategory, validateRoutePayload } from './capture-validation.mjs';

test('route classes do not expose names or authorize unknown paths', () => {
  assert.equal(deliveryClass('/api/namespaces/example/pods'), 'pod_list');
  assert.equal(allowedGet('/api/namespaces/example/pods'), true);
  assert.equal(allowedGet('/api/context/select'), false);
  for (const path of ['/api/unknown', '/api/namespaces/example/pods/p/logs', '/api/namespaces/a%2Fb/pods']) {
    assert.equal(deliveryClass(path), undefined);
    assert.equal(allowedGet(path), false);
  }
});

const san = {
  isAlias: () => false,
  containsOriginal: text => text === 'active',
  originalMetadata: () => ({ source: 'context', role: 'identity' }),
};

test('only a schema key in its declared position is exempt from original-name rejection', () => {
  const check = (path, data) => validateRoutePayload(new Map(), path, data, san);
  const valid = { active: 'sample' };
  assert.equal(check('/api/contexts', valid), valid);
  assert.throws(() => check('/api/unknown', valid), PayloadRejection);
  assert.throws(() => check('/api/contexts', { active: 'active' }), PayloadRejection);
  assert.throws(() => check('/api/dashboard/signals', { undeclared: 0 }), /Invalid projected Signals shape/);
});

test('credential and pattern checks precede original-name classification', () => {
  assert.equal(privacyCategory('active', san, 'active'), 'credential');
  assert.equal(privacyCategory('https://example.invalid', san), 'suspect_pattern');
  assert.equal(privacyCategory('active', san), 'known_original');
});
