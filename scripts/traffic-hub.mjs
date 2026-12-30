import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { handle, ownHandle } from '../lib/outreach.mjs';
import { createJson, IntakeError, readBoundedJson } from './traffic-spool.mjs';

const maxBatch = 25;
const maxBytes = 128 * 1024;
const maxReceiptBytes = 128 * 1024;
const maxSpoolBytes = 2 * 1024 * 1024;
const maxSpoolBatches = 8;
const maxLocalReceiptBytes = 4096;
const emptyBatchBytes = Buffer.byteLength('{"events":[]}');
const signalCodes = new Set([
  'consulting_need', 'education_need', 'partnership_offer', 'request_contact', 'do_not_contact',
]);
const digest = value => createHash('sha256').update(value).digest('hex');
const statuses = ['accepted', 'exception', 'suppressed', 'conflict'];



function permalink(value) {
  const match = typeof value === 'string' &&
    /^https:\/\/(?:www\.)?threads\.(?:com|net)\/@([\w.]+)\/post\/([\w-]+)\/?$/.exec(value);
  if (!match || match[0] !== value || value.length > 2048) return;
  const author = handle(match[1]);
  const url = 'https://www.threads.com/@' + author + '/post/' + match[2];
  if (url.length <= 2048) return { author, post: match[2], url };
}

function sourceTime(value) {
  if (typeof value !== 'string') return;
  const day = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.exec(value);
  if (!day || day[0] !== value || day[1].startsWith('0000') || !Number.isFinite(Date.parse(value))) return;
  const midnight = new Date(day[1] + 'T00:00:00.000Z');
  if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(day[1])) return;
  const time = new Date(value).toISOString();
  if (time.length === 24 && !time.startsWith('0000')) return time;
}

function validSignal(signal) {
  const quote = signal?.quote;
  return signalCodes.has(signal?.code) && typeof quote === 'string' && quote.trim() && quote === quote.trim() &&
    [...quote].length <= 500 && !/[\x00-\x1f\x7f]/.test(quote) && quote.isWellFormed();
}

function observation(link, observedAt, signals) {
  return {
    schemaVersion: 1,
    eventId: 'threads-post-' + digest(link.post),
    channel: 'threads',
    subjectId: 'threads-handle-' + digest(link.author),
    observedAt,
    evidenceUrl: link.url,
    signals,
    verified: [],
  };
}

export function prepareObservations(kind, artifact, evidence = []) {
  const rows = kind === 'candidates' ? artifact?.queue : artifact;
  if (!['candidates', 'qualified'].includes(kind) || !Array.isArray(rows) || !Array.isArray(evidence)) {
    throw new IntakeError('Invalid outreach artifact or evidence file shape.');
  }
  const sources = new Map();
  let skipped = 0;
  let duplicates = 0;
  for (const row of rows) {
    const link = permalink(row?.url);
    const sourceText = kind === 'candidates' ? row?.text : row?.quote;
    const observedAt = sourceTime(kind === 'candidates' ? row?.created_at : row?.sourceDate);
    if (!link || typeof row.author !== 'string' || link.author !== handle(row.author) || link.author === ownHandle ||
        typeof sourceText !== 'string' || !sourceText.trim() || !observedAt ||
        (kind === 'qualified' && !['A', 'B', 'C'].includes(row.category))) {
      skipped++;
      continue;
    }
    const previous = sources.get(link.post);
    if (previous) {
      if (previous.link.url !== link.url || previous.observedAt !== observedAt || previous.sourceText !== sourceText) {
        throw new IntakeError('Conflicting source records for one post. Review the artifact before retrying.');
      }
      duplicates++;
      continue;
    }
    sources.set(link.post, { link, observedAt, sourceText, signals: [] });
  }
  const reviewed = new Set();
  for (const entry of evidence) {
    const link = permalink(entry?.url);
    const source = link && sources.get(link.post);
    if (!source || source.link.url !== link.url || reviewed.has(link.post) ||
        !Array.isArray(entry.signals) || entry.signals.length > 12) {
      throw new IntakeError('Invalid evidence entry or evidence without a matching source post.');
    }
    for (const signal of entry.signals) {
      const quote = signal?.quote;
      if (!validSignal(signal) || !source.sourceText.includes(quote)) {
        throw new IntakeError('Invalid evidence signal. Use a permitted code and an exact source excerpt.');
      }
      source.signals.push({ code: signal.code, quote });
    }
    reviewed.add(link.post);
  }
  const events = [...sources.values()].map(({ link, observedAt, signals }) => observation(link, observedAt, signals));
  return { events, skipped, duplicates };
}

export function observationBatches(events) {
  const batches = [];
  let rows = [];
  let bytes = emptyBatchBytes;
  for (const event of events) {
    const row = JSON.stringify(event);
    const size = Buffer.byteLength(row);
    if (size + emptyBatchBytes > maxBytes) throw new IntakeError('Observation exceeds upload size.');
    if (rows.length === maxBatch || bytes + size + Number(rows.length > 0) > maxBytes) {
      batches.push(rows);
      rows = [];
      bytes = emptyBatchBytes;
    }
    bytes += size + Number(rows.length > 0);
    rows.push(row);
  }
  if (rows.length) batches.push(rows);
  return batches;
}

function uploadEndpoint(origin) {
  let url;
  try { url = new URL(origin); } catch { throw new IntakeError('Invalid TRAFFIC_HUB_ORIGIN.'); }
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (!(url.protocol === 'https:' || url.protocol === 'http:' && loopback) ||
      !/^https?:\/\/[^/?#@\\\s]+\/?$/.test(origin) || url.pathname !== '/' || url.username || url.password) {
    throw new IntakeError('Use an HTTPS Traffic Hub origin or a local HTTP loopback origin.');
  }
  return new URL('/api/traffic/v1/observations', url);
}

async function readReceipt(response) {
  if (!response.body) return null;
  if (Number(response.headers.get('content-length')) > maxReceiptBytes) {
    await response.body.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxReceiptBytes) return null;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function batchBody(rows) {
  return '{"events":[' + rows.join(',') + ']}';
}

async function uploadBatch(endpoint, token, rows) {
  const body = batchBody(rows);
  const eventIds = rows.map(row => JSON.parse(row).eventId);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (!response || response.status === 503) {
      await response?.body?.cancel().catch(() => {});
      if (attempt < 3) continue;
      throw new IntakeError('Traffic Hub delivery is unresolved. Retry using the original files.');
    }
    if (![200, 409].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      throw new IntakeError('Traffic Hub returned HTTP ' + response.status + '.');
    }
    const { results } = (await readReceipt(response)) ?? {};
    if (!Array.isArray(results) || results.length !== rows.length || results.some((result, index) =>
      result?.eventId !== eventIds[index] || !statuses.includes(result.status) ||
      (result.status !== 'conflict' && typeof result.replayed !== 'boolean')) ||
      (response.status === 409) !== results.some(result => result.status === 'conflict')) {
      throw new IntakeError('Invalid Traffic Hub receipt. Retry using the original files.');
    }
    return results;
  }
}

export async function uploadObservations(batches, env = process.env) {
  const endpoint = uploadEndpoint(env.TRAFFIC_HUB_ORIGIN);
  const token = env.TRAFFIC_HUB_INGEST_TOKEN;
  if (typeof token !== 'string' || token.length !== 47 || !/^th1_[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new IntakeError('Set TRAFFIC_HUB_INGEST_TOKEN to the source ingest credential.');
  }
  const counts = { accepted: 0, exception: 0, suppressed: 0, conflict: 0, replayed: 0 };
  const conflictRows = [];
  let completedBatches = 0;
  let seen = 0;
  for (const rows of batches) {
    try {
      const results = await uploadBatch(endpoint, token, rows);
      for (const result of results) {
        seen++;
        counts[result.status]++;
        if (result.status === 'conflict') conflictRows.push(seen);
        if (result.replayed === true) counts.replayed++;
      }
      completedBatches++;
    } catch (error) {
      return { ...counts, completedBatches, conflictRows,
        error: error instanceof IntakeError ? error.message : 'Traffic Hub delivery is unresolved.' };
    }
  }
  return { ...counts, completedBatches, conflictRows };
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch { throw new IntakeError('Unable to read an outreach artifact or evidence file as JSON.'); }
}

function spoolDigest(origin, batches) {
  return digest(JSON.stringify([origin, batches]));
}

async function prepareSpool(path, batches) {
  if (!batches.length || batches.length > maxSpoolBatches) {
    throw new IntakeError('Select observations for one to eight upload batches.');
  }
  const origin = uploadEndpoint(process.env.TRAFFIC_HUB_ORIGIN).origin;
  const spool = { version: 1, origin, batches, digest: spoolDigest(origin, batches) };
  if (!await createJson(path, spool, maxSpoolBytes)) {
    throw new IntakeError('A Traffic Hub spool already exists at the selected path.');
  }
}

async function readSpool(path) {
  const spool = await readBoundedJson(path, maxSpoolBytes);
  try {
    const { version, origin, batches } = spool;
    if (version !== 1 || uploadEndpoint(origin).origin !== origin ||
        !Array.isArray(batches) || !batches.length || batches.length > maxSpoolBatches ||
        spool.digest !== spoolDigest(origin, batches)) throw new Error();
    const eventIds = new Set();
    let withSignals = 0;
    for (const rows of batches) {
      if (!Array.isArray(rows) || !rows.length || rows.length > maxBatch ||
          rows.some(row => typeof row !== 'string') || Buffer.byteLength(batchBody(rows)) > maxBytes) throw new Error();
      for (const row of rows) {
        const event = JSON.parse(row);
        const link = permalink(event.evidenceUrl);
        const observedAt = sourceTime(event.observedAt);
        const signals = event.signals;
        if (!link || link.author === ownHandle || !observedAt || eventIds.has(event.eventId) ||
            !Array.isArray(signals) || signals.length > 12 || !signals.every(validSignal) ||
            !isDeepStrictEqual(event, observation(link, observedAt, signals.map(({ code, quote }) => ({ code, quote }))))) {
          throw new Error();
        }
        eventIds.add(event.eventId);
        if (signals.length) withSignals++;
      }
    }
    return { spool, summary: { events: eventIds.size, batches: batches.length, withSignals } };
  } catch {
    throw new IntakeError('Invalid Traffic Hub spool. Use the original prepared file.');
  }
}

async function localReceipt(path, fingerprint, summary) {
  const receipt = await readBoundedJson(path, maxLocalReceiptBytes, true);
  if (receipt === undefined) return;
  const { digest: previousDigest, ...result } = receipt ?? {};
  const keys = [...statuses, 'replayed'];
  const numbers = keys.map(key => result[key]);
  const { completedBatches, conflictRows } = result;
  if (previousDigest !== fingerprint || completedBatches !== summary.batches ||
      !numbers.every(count => Number.isSafeInteger(count) && count >= 0 && count <= summary.events) ||
      statuses.reduce((sum, status) => sum + result[status], 0) !== summary.events ||
      result.replayed > summary.events - result.conflict ||
      !Array.isArray(conflictRows) || conflictRows.length !== result.conflict ||
      conflictRows.some((row, index) => !Number.isSafeInteger(row) || row < 1 || row > summary.events ||
        (index > 0 && row <= conflictRows[index - 1]))) {
    throw new IntakeError('Invalid local Traffic Hub receipt for the selected spool.');
  }
  return { ...Object.fromEntries(keys.map(key => [key, result[key]])), completedBatches, conflictRows };
}

async function processSpool(path, upload) {
  const { spool, summary } = await readSpool(path);
  const receiptPath = path + '.receipt.json';
  let result = await localReceipt(receiptPath, spool.digest, summary);
  if (upload && !result) {
    if (uploadEndpoint(process.env.TRAFFIC_HUB_ORIGIN).origin !== spool.origin) {
      throw new IntakeError('TRAFFIC_HUB_ORIGIN must match the prepared spool.');
    }
    result = await uploadObservations(spool.batches);
    if (result.error) result.error = result.error.replace('using the original files', 'using this spool');
    else if (!await createJson(receiptPath, { digest: spool.digest, ...result }, maxLocalReceiptBytes)) {
      result = await localReceipt(receiptPath, spool.digest, summary);
      if (!result) throw new IntakeError('Traffic Hub receipt disappeared. Retry using this spool.');
    }
  }
  const status = !result || result.error ? 'pending' : result.conflict ? 'conflict' : 'complete';
  if (upload && status !== 'complete') process.exitCode = 1;
  console.log(JSON.stringify({ mode: upload ? 'spool-upload' : 'spool-preview', status, ...summary, ...result }));
}

async function main() {
  const usage = 'Usage: node scripts/traffic-hub.mjs (--candidates FILE | --qualified FILE) [--evidence FILE] [--upload | --prepare FILE]\n' +
    '       node scripts/traffic-hub.mjs --spool FILE [--upload]';
  let values;
  try {
    ({ values } = parseArgs({ options: {
      candidates: { type: 'string' }, qualified: { type: 'string' }, evidence: { type: 'string' },
      prepare: { type: 'string' }, spool: { type: 'string' },
      upload: { type: 'boolean' }, help: { type: 'boolean' },
    } }));
  } catch { throw new IntakeError(usage); }
  if (values.help) { console.log(usage); return; }
  if (values.spool !== undefined) {
    if (!values.spool || ['candidates', 'qualified', 'evidence', 'prepare'].some(key => values[key] !== undefined)) {
      throw new IntakeError(usage);
    }
    await processSpool(values.spool, values.upload);
    return;
  }
  if (Boolean(values.candidates) === Boolean(values.qualified) ||
      values.prepare !== undefined && (!values.prepare || values.upload)) throw new IntakeError(usage);
  const kind = values.candidates ? 'candidates' : 'qualified';
  const readInput = values.prepare ? path => readBoundedJson(path, maxSpoolBytes) : readJson;
  const { events, skipped, duplicates } = prepareObservations(kind, await readInput(values[kind]),
    values.evidence === undefined ? [] : await readInput(values.evidence));
  const batches = observationBatches(events);
  const summary = {
    mode: values.prepare ? 'prepare' : values.upload ? 'upload' : 'preview',
    events: events.length, skipped, duplicates, batches: batches.length,
    withSignals: events.filter(event => event.signals.length).length,
  };
  if (values.prepare) await prepareSpool(values.prepare, batches);
  if (values.upload && batches.length) {
    Object.assign(summary, await uploadObservations(batches));
    if (summary.error || summary.conflict) process.exitCode = 1;
  }
  console.log(JSON.stringify(summary));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    console.error(error instanceof IntakeError ? error.message : 'Traffic Hub intake failed.');
    process.exitCode = 1;
  }
}
