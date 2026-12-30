import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(new URL('./traffic-hub.mjs', import.meta.url));
const evidenceFile = fileURLToPath(new URL('./fixtures/traffic-hub-evidence.json', import.meta.url));
const artifact = JSON.parse(await readFile(new URL('./fixtures/traffic-hub-candidates.json', import.meta.url)));
const evidence = JSON.parse(await readFile(evidenceFile));
const [first] = artifact.queue;
const temp = await mkdtemp(join(tmpdir(), 'threads-traffic-spool-'));
const input = join(temp, 'selected.json');
const spool = join(temp, 'spool.json');
const conflictSpool = join(temp, 'conflict.json');
const requests = [];
const recorded = new Map();
const token = 'th1_' + 'A'.repeat(43);
let loseLastReceipt = true;
let conflict = false;
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  requests.push(body);
  const { events } = JSON.parse(body);
  const results = events.map(event => {
    const { eventId } = event;
    const changed = recorded.has(eventId) && recorded.get(eventId) !== JSON.stringify(event);
    const replayed = recorded.has(eventId);
    if (conflict || changed) return { eventId, status: 'conflict' };
    recorded.set(eventId, JSON.stringify(event));
    return { eventId, status: 'accepted', replayed };
  });
  if (loseLastReceipt && results.length === 1) {
    request.socket.destroy();
    return;
  }
  response.writeHead(results.some(result => result.status === 'conflict') ? 409 : 200);
  response.end(JSON.stringify({ results }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const local = 'http://127.0.0.1:' + server.address().port;
  const env = { ...process.env, TRAFFIC_HUB_ORIGIN: local, TRAFFIC_HUB_INGEST_TOKEN: token };
  const offline = { ...env, TRAFFIC_HUB_INGEST_TOKEN: '' };
  const invoke = (args, callEnv = env) => run(process.execPath, [script, ...args], { env: callEnv });
  const prepare = ['--candidates', input, '--evidence', evidenceFile, '--prepare'];
  const upload = ['--spool', spool, '--upload'];
  const assertSafe = output => {
    for (const text of [token, first.author, first.url, evidence[0].signals[0].quote]) {
      assert(!output.includes(text));
    }
  };
  await writeFile(input, JSON.stringify({ queue: [first, ...Array.from({ length: 25 }, (_, index) => ({
    ...first, url: first.url + index,
  }))] }));
  const start = await Promise.allSettled([invoke([...prepare, spool], offline), invoke([...prepare, spool], offline)]);
  assert.equal(start.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(start.find(result => result.status === 'rejected').reason.stderr, /already exists/);
  assertSafe(start.find(result => result.status === 'fulfilled').value.stdout);
  const originalSpool = await readFile(spool, 'utf8');
  assert(!originalSpool.includes(token) && !originalSpool.includes(first.text));

  assert.equal(JSON.parse((await invoke(['--spool', spool], {})).stdout).status, 'pending');
  await assert.rejects(invoke(upload, { ...env, TRAFFIC_HUB_ORIGIN: 'http://127.0.0.1:1' }), /must match the prepared spool/);
  await assert.rejects(invoke([...prepare, spool, '--upload']), /Usage/);
  assert.equal(requests.length, 0);

  // The scheduler can run independently after the selected input disappears.
  await rm(input);
  await assert.rejects(invoke(upload), error => {
    assert.equal(error.code, 1);
    const summary = JSON.parse(error.stdout);
    assert.equal(summary.status, 'pending');
    assert.equal(summary.completedBatches, 1);
    assert.equal(summary.accepted, 25);
    assert.match(summary.error, /using this spool/);
    assertSafe(error.stdout + error.stderr);
    return true;
  });
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.slice(1), Array(3).fill(requests[1]));
  assert.equal(recorded.size, 26);
  await assert.rejects(readFile(spool + '.receipt.json'), { code: 'ENOENT' });
  assert.equal(await readFile(spool, 'utf8'), originalSpool);

  loseLastReceipt = false;
  const delivered = await invoke(upload);
  assert.equal(JSON.parse(delivered.stdout).status, 'complete');
  assert.equal(JSON.parse(delivered.stdout).replayed, 26);
  assert.deepEqual(requests.slice(4), requests.slice(0, 2));
  assertSafe(delivered.stdout);
  assertSafe(await readFile(spool + '.receipt.json', 'utf8'));
  assert.equal((await invoke(upload, {})).stdout, delivered.stdout);
  assert.equal(requests.length, 6);

  const modified = JSON.parse(originalSpool);
  const event = JSON.parse(modified.batches[0][0]);
  event.verified = [{ platform: 'threads' }];
  modified.batches[0][0] = JSON.stringify(event);
  modified.digest = createHash('sha256').update(JSON.stringify([modified.origin, modified.batches])).digest('hex');
  const modifiedSpool = join(temp, 'modified.json');
  await writeFile(modifiedSpool, JSON.stringify(modified));
  await assert.rejects(invoke(['--spool', modifiedSpool, '--upload']), /Invalid Traffic Hub spool/);
  await writeFile(modifiedSpool, ' '.repeat(2 * 1024 * 1024 + 1));
  await assert.rejects(invoke(['--spool', modifiedSpool, '--upload']), /oversized/);
  assert.equal(requests.length, 6);

  const boundarySpool = join(temp, 'boundary.json');
  const shortHost = first.url.replace('www.', '');
  const boundaryUrl = shortHost.padEnd(2044, 'a');
  await writeFile(input, JSON.stringify({ queue: [
    { ...first, url: boundaryUrl },
    { ...first, url: shortHost.padEnd(2048, 'a') },
  ] }));
  const boundaryPrepare = await invoke(['--candidates', input, '--prepare', boundarySpool], offline);
  assert.equal(JSON.parse(boundaryPrepare.stdout).events, 1);
  assert.equal(JSON.parse(boundaryPrepare.stdout).skipped, 1);
  const boundaryPreview = await invoke(['--spool', boundarySpool], {});
  assert.equal(JSON.parse(boundaryPreview.stdout).events, 1);
  assert.equal(JSON.parse(boundaryPreview.stdout).status, 'pending');
  const boundaryData = JSON.parse(await readFile(boundarySpool, 'utf8'));
  assert.equal(JSON.parse(boundaryData.batches[0][0]).evidenceUrl.length, 2048);
  assert.equal(requests.length, 6);

  await writeFile(input, JSON.stringify({ queue: [first] }));
  await invoke([...prepare, conflictSpool], offline);
  const conflictReceipt = conflictSpool + '.receipt.json';
  await writeFile(conflictReceipt, await readFile(spool + '.receipt.json'));
  const conflictUpload = ['--spool', conflictSpool, '--upload'];
  await assert.rejects(invoke(conflictUpload), /Invalid local Traffic Hub receipt/);
  await rm(conflictReceipt);
  assert.equal(requests.length, 6);
  conflict = true;
  const firstConflict = await invoke(conflictUpload).catch(error => error);
  assert.equal(firstConflict.code, 1);
  assert.equal(JSON.parse(firstConflict.stdout).status, 'conflict');
  assert.deepEqual(JSON.parse(firstConflict.stdout).conflictRows, [1]);
  assert.equal(requests.length, 7);
  await assert.rejects(invoke(conflictUpload, {}), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, firstConflict.stdout);
    assertSafe(error.stdout + error.stderr);
    return true;
  });
  assert.equal(requests.length, 7);
} finally {
  server.close();
  await once(server, 'close');
  await rm(temp, { recursive: true, force: true });
}
console.log('Threads Traffic Hub spool preparation, restart, replay, and terminal conflict passed');
