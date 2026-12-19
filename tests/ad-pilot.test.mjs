import test from 'node:test';
import assert from 'node:assert/strict';
import { previewAllowed, pilotRole, validDestination, imageMime, slots } from '../lib/ad-pilot/rules.ts';
const preview = 'https://gearswipe-preview.goldshore.workers.dev';
test('pilot is impossible on public hosts or without explicit enablement', () => {
  assert.equal(previewAllowed(preview, true), true);
  assert.equal(previewAllowed(preview, false), false);
  assert.equal(previewAllowed('https://gearswipe.com', true), false);
  assert.equal(previewAllowed('https://www.gearswipe.com', true), false);
  assert.equal(previewAllowed(preview + '.other.example', true), false);
});
test('operator and one invited advertiser have disjoint roles', () => {
  assert.equal(pilotRole('pilot@example.com', true, 'pilot@example.com'), null);
  assert.equal(pilotRole('pilot@example.com', false, 'pilot@example.com'), 'advertiser');
  assert.equal(pilotRole('owner@example.com', true, 'pilot@example.com'), 'publisher');
  assert.equal(pilotRole('other@example.com', false, 'pilot@example.com'), null);
});
test('destination must be a clean HTTPS URL on the exact approved host', () => {
  assert.equal(validDestination('https://example.com/offer', 'example.com'), true);
  for (const url of ['http://example.com','https://example.com.bad.test','https://evil@example.com','https://example.com:8443','javascript:alert(1)'])
    assert.equal(validDestination(url, 'example.com'), false, url);
});
test('no script formats or large uploads; three slots are declared separately', () => {
  assert.equal(imageMime(new Uint8Array([137,80,78,71,13,10,26,10,1]), 'image/png'), 'image/png');
  assert.equal(imageMime(new Uint8Array([137,80,78,71,13,10,26,10,1]), 'image/svg+xml'), null);
  assert.equal(imageMime(new Uint8Array(300000), 'image/png'), null);
  assert.equal(Object.keys(slots).length, 3);
});

test('immutable revision gets exactly one decision and advertiser cannot self-approve', async () => {
  const { decisionSql } = await import('../lib/ad-pilot/store.ts');
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(readFileSync(new URL('../migrations/0018_adcreate_pilot.sql',import.meta.url),'utf8'));
    db.prepare(`INSERT INTO gearswipe_ad_pilot_submissions
      (id,advertiser,title,destination,slot,creative_data_url,created_at) VALUES (?,?,?,?,?,?,?)`)
      .run('revision-1','advertiser@example.com','Pilot','https://example.com','article-inline','data:image/png;base64,AA==',1);
    const decide = db.prepare(decisionSql);
    assert.equal(decide.get('approved','advertiser@example.com',2,'revision-1','advertiser@example.com'),undefined);
    assert.equal(decide.get('approved','publisher@example.com',2,'revision-1','publisher@example.com').id,'revision-1');
    assert.equal(decide.get('rejected','publisher@example.com',3,'revision-1','publisher@example.com'),undefined);
    assert.equal(db.prepare('SELECT state FROM gearswipe_ad_pilot_submissions').get().state,'approved');
  } finally { db.close(); }
});
