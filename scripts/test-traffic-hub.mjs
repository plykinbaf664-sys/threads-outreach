import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { observationBatches, prepareObservations, uploadObservations } from './traffic-hub.mjs';

const run = promisify(execFile);
const script = fileURLToPath(new URL('./traffic-hub.mjs', import.meta.url));
const artifactFile = fileURLToPath(new URL('./fixtures/traffic-hub-candidates.json', import.meta.url));
const evidenceFile = fileURLToPath(new URL('./fixtures/traffic-hub-evidence.json', import.meta.url));
const artifact = JSON.parse(await readFile(artifactFile, 'utf8'));
const evidence = JSON.parse(await readFile(evidenceFile, 'utf8'));
const [first, second] = artifact.queue;
const { events } = prepareObservations('candidates', artifact, evidence);
assert.equal(events.length, 2);
assert.equal(events[0].subjectId, events[1].subjectId);
assert.notEqual(events[0].eventId, events[1].eventId);
assert.equal(events[0].observedAt, '2026-12-27T12:00:00.000Z');
assert.deepEqual(events[0].signals, evidence[0].signals);
assert.deepEqual(events[1].signals, []);
assert(events.every(event => event.channel === 'threads' && event.verified.length === 0));

const qualified = [{
  author: '@SYNTHETIC_STAGE7', url: 'https://threads.net/@SYNTHETIC_STAGE7/post/SYNTHETIC-stage7/',
  sourceDate: events[0].observedAt, quote: first.text, category: 'A',
  context: 'Synthetic generated need label', text: 'Synthetic generated reply',
  action: 'reply_uncertain', submittedAt: '2026-12-27T12:01:00.000Z',
}];
assert.deepEqual(prepareObservations('qualified', qualified, evidence).events, [events[0]]);
assert.deepEqual(prepareObservations('qualified', qualified).events[0].signals, []);
const filtered = prepareObservations('candidates', {
  queue: [first, first, second, null, { ...first, author: 'synthetic_other' },
    { ...first, created_at: '2026-02-30T00:00:00.000Z' }, { ...first, url: first.url + '?track=yes' }],
});
assert.equal(filtered.duplicates, 1);
assert.equal(filtered.skipped, 4);
assert.throws(() => prepareObservations('candidates', { queue: [first, { ...first, text: 'changed' }] }), /Conflicting source records/);
for (const [code, quote] of [['contact_permission', evidence[0].signals[0].quote],
  ['consulting_need', qualified[0].text], ['consulting_need', qualified[0].context]]) {
  assert.throws(() => prepareObservations('qualified', qualified, [{ url: first.url, signals: [{ code, quote }] }]),
    /Invalid evidence signal/);
}

const batchSource = prepareObservations('candidates', { queue: Array.from({ length: 26 }, (_, i) => ({
  ...first, url: first.url + i,
})) }).events;
const batches = observationBatches(batchSource);
assert.deepEqual(batches.map(rows => rows.length), [25, 1]);
const wideEvents = batchSource.map(event => ({
  ...event, signals: Array.from({ length: 12 }, () => ({ code: 'consulting_need', quote: '界'.repeat(500) })),
}));
const wideBatches = observationBatches(wideEvents);
assert(wideBatches.length > batches.length);
assert(wideBatches.every(rows => Buffer.byteLength('{"events":[' + rows.join(',') + ']}') <= 128 * 1024));

const token = 'th1_' + 'A'.repeat(43);
let scenario = 'retry';
const requests = [];
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  requests.push({ url: request.url, method: request.method, headers: request.headers, body });
  if (scenario === 'redirect') {
    response.writeHead(307, { location: '/redirect-target' }).end();
    return;
  }
  if (scenario === 'retry' && requests.length === 1) {
    response.writeHead(503).end();
    return;
  }
  const observations = JSON.parse(body).events;
  if (scenario === 'reject' && requests.length === 2) {
    response.writeHead(401).end(JSON.stringify({ error: first.text }));
    return;
  }
  const results = observations.map(({ eventId }, index) => ({
    eventId,
    status: index === 0 && scenario === 'conflict' ? 'conflict'
      : index === 2 ? 'exception' : index === 3 ? 'suppressed' : 'accepted',
    replayed: scenario === 'retry' && requests.length === 2,
  }));
  if (scenario === 'oversize-length' || scenario === 'oversize-stream') {
    const stream = scenario === 'oversize-stream';
    if (stream) results[0] = { eventId: results[0].eventId, status: 'conflict' };
    const receipt = JSON.stringify({ results, padding: '界'.repeat(700000) });
    if (!stream) response.setHeader('Content-Length', Buffer.byteLength(receipt));
    response.writeHead(stream ? 409 : 200);
    response.write(receipt.slice(0, 70000));
    response.end(receipt.slice(70000));
    return;
  }
  response.writeHead(scenario === 'conflict' ? 409 : 200).end(JSON.stringify({ results }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const env = {
    ...process.env,
    TRAFFIC_HUB_ORIGIN: 'http://127.0.0.1:' + server.address().port,
    TRAFFIC_HUB_INGEST_TOKEN: token,
  };
  const args = [script, '--candidates', artifactFile, '--evidence', evidenceFile];
  const preview = await run(process.execPath, args, { env });
  assert.deepEqual(JSON.parse(preview.stdout), { mode: 'preview', events: 2, skipped: 0, duplicates: 0, batches: 1, withSignals: 1 });
  assert.equal(requests.length, 0);
  const upload = await run(process.execPath, [...args, '--upload'], { env });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body, requests[1].body);
  assert.deepEqual(JSON.parse(requests[1].body), { events });
  assert.equal(requests[1].method, 'POST');
  assert.equal(requests[1].url, '/api/traffic/v1/observations');
  assert.equal(requests[1].headers.authorization, 'Bearer ' + token);
  assert.equal(requests[1].headers['content-type'], 'application/json');
  assert.equal(JSON.parse(upload.stdout).replayed, 2);
  assert(!upload.stdout.includes(token) && !upload.stdout.includes(first.author) && !upload.stdout.includes(first.text));

  scenario = 'conflict';
  requests.length = 0;
  await assert.rejects(run(process.execPath, [...args, '--upload'], { env }), error => {
    assert.equal(error.code, 1);
    assert.equal(JSON.parse(error.stdout).accepted, 1);
    assert.deepEqual(JSON.parse(error.stdout).conflictRows, [1]);
    return true;
  });
  const conflict = await uploadObservations(batches, env);
  assert.equal(conflict.completedBatches, 2);
  assert.equal(conflict.accepted, 22);
  assert.equal(conflict.exception, 1);
  assert.equal(conflict.suppressed, 1);
  assert.deepEqual(conflict.conflictRows, [1, 26]);

  scenario = 'reject';
  requests.length = 0;
  const partial = await uploadObservations(batches, env);
  assert.equal(partial.completedBatches, 1);
  assert.equal(partial.accepted, 23);
  assert.match(partial.error, /HTTP 401/);
  assert(!partial.error.includes(first.text));
  assert.equal(requests.length, 2);

  for (const oversized of ['oversize-length', 'oversize-stream']) {
    scenario = oversized;
    requests.length = 0;
    await assert.rejects(run(process.execPath, [...args, '--upload'], { env }), error => {
      assert.equal(error.code, 1);
      const summary = JSON.parse(error.stdout);
      assert.equal(summary.error, 'Invalid Traffic Hub receipt. Retry using the original files.');
      assert.equal(summary.completedBatches, 0);
      assert.equal(summary.accepted, 0);
      assert.deepEqual(summary.conflictRows, []);
      assert(!error.stdout.includes(first.author) && !error.stdout.includes(token));
      return true;
    });
    assert.equal(requests.length, 1);
  }

  scenario = 'redirect';
  requests.length = 0;
  assert.match((await uploadObservations(batches, env)).error, /HTTP 307/);
  assert.deepEqual(requests.map(request => request.url), ['/api/traffic/v1/observations']);
  for (const origin of ['http://example.invalid', env.TRAFFIC_HUB_ORIGIN + '/ingest', env.TRAFFIC_HUB_ORIGIN + '?']) {
    await assert.rejects(uploadObservations(batches, { ...env, TRAFFIC_HUB_ORIGIN: origin }), /origin/);
  }
  await assert.rejects(uploadObservations(batches, { ...env, TRAFFIC_HUB_INGEST_TOKEN: 'fake' }), /credential/);
  assert.equal(requests.length, 1);
} finally {
  server.close();
  await once(server, 'close');
}
console.log('Threads Traffic Hub preview, source evidence, batch limits, delivery, and replay passed');
