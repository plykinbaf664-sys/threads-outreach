import { randomUUID } from 'node:crypto';
import { link, open, unlink } from 'node:fs/promises';

export class IntakeError extends Error {}

export async function readBoundedJson(path, limit, optional = false) {
  const file = await open(path, 'r').catch(error => {
    if (optional && error.code === 'ENOENT') return null;
    throw new IntakeError('Unable to open the selected Traffic Hub file.');
  });
  if (!file) return;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw new Error();
    const buffer = Buffer.alloc(limit + 1);
    let size = 0;
    while (size <= limit) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > limit) throw new Error();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
  } catch {
    throw new IntakeError('Invalid or oversized Traffic Hub file.');
  } finally {
    await file.close();
  }
}

export async function createJson(path, value, limit) {
  const bytes = JSON.stringify(value);
  if (Buffer.byteLength(bytes) > limit) throw new IntakeError('Traffic Hub file exceeds its size limit.');
  const temporary = path + '.' + randomUUID() + '.tmp';
  let created = false;
  try {
    const file = await open(temporary, 'wx', 0o600);
    created = true;
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    // Publish only complete files without replacing a prior writer's result.
    await link(temporary, path);
    return true;
  } catch (error) {
    if (created && error.code === 'EEXIST') return false;
    throw new IntakeError('Unable to create the Traffic Hub file in the selected directory.');
  } finally {
    if (created) await unlink(temporary).catch(() => {});
  }
}
