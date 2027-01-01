import { createHash } from 'node:crypto';
import { CloudError } from '../errors.js';
import { TINYASR_FILES, TINYASR_PRELOAD_FILES, TINYASR_VERSION, getAsrModelSpec } from './catalog.js';

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function createAsrModelsService({
  modelsStore,
  fetchImpl = fetch,
  allowUpstreamFallback = true,
  timeoutMs = 120_000,
} = {}) {
  if (!modelsStore) {
    throw new CloudError(500, 'invalid_models_store', 'modelsStore is required');
  }
  const inflight = new Map();

  async function downloadAndVerify(spec, { signal } = {}) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;
    let res;
    try {
      res = await fetchImpl(spec.upstreamUrl, {
        headers: { 'User-Agent': 'monos-cloud/1.0' },
        signal: combinedSignal,
      });
    } catch {
      throw new CloudError(502, 'asr_upstream_failed', `Failed to fetch model ${spec.name}`);
    }
    if (!res?.ok) {
      throw new CloudError(502, 'asr_upstream_failed', `Upstream returned ${res?.status ?? 'error'} for ${spec.name}`);
    }
    let buf;
    try {
      buf = Buffer.from(await res.arrayBuffer());
    } catch {
      throw new CloudError(502, 'asr_upstream_failed', `Failed to read model ${spec.name}`);
    }
    if (buf.length !== spec.bytes || sha256Hex(buf) !== spec.sha256) {
      throw new CloudError(502, 'asr_upstream_mismatch', `Checksum mismatch for model ${spec.name}`);
    }
    return buf;
  }

  async function seedOne(spec, { signal } = {}) {
    if (inflight.has(spec.name)) {
      return inflight.get(spec.name);
    }
    const task = (async () => {
      try {
        await modelsStore.ensureBucket?.();
        const buf = await downloadAndVerify(spec, { signal });
        await modelsStore.putObject(spec.key, buf, spec.contentType);
        return { spec, source: 'seeded' };
      } finally {
        inflight.delete(spec.name);
      }
    })();
    inflight.set(spec.name, task);
    return task;
  }

  async function ensureModel(name, { signal } = {}) {
    const spec = getAsrModelSpec(name);
    if (!spec) {
      throw new CloudError(404, 'asr_model_not_found', 'Model file not found');
    }
    const existing = await modelsStore.headObject(spec.key);
    if (existing && existing.size === spec.bytes) {
      return { spec, source: 's3' };
    }
    if (!allowUpstreamFallback) {
      throw new CloudError(404, 'asr_model_not_found', 'Model file not found');
    }
    return seedOne(spec, { signal });
  }

  async function getModel(name, options) {
    const { spec, source } = await ensureModel(name, options);
    const obj = await modelsStore.getObjectStream(spec.key);
    if (!obj || !obj.stream) {
      throw new CloudError(404, 'asr_model_not_found', 'Model file not found');
    }
    return {
      spec,
      stream: obj.stream,
      size: obj.size || spec.bytes,
      contentType: spec.contentType,
      source,
    };
  }

  async function headModel(name, options) {
    const { spec, source } = await ensureModel(name, options);
    return {
      spec,
      size: spec.bytes,
      contentType: spec.contentType,
      source,
    };
  }

  async function getStatus() {
    const files = [];
    let ready = true;
    for (const spec of TINYASR_FILES) {
      const head = await modelsStore.headObject(spec.key);
      const cached = Boolean(head && head.size === spec.bytes);
      if (spec.preload && !cached) ready = false;
      files.push({
        name: spec.name,
        bytes: spec.bytes,
        sha256: spec.sha256,
        preload: Boolean(spec.preload),
        cached,
      });
    }
    return {
      version: TINYASR_VERSION,
      bucket: modelsStore.bucketName || 'models',
      ready,
      files,
    };
  }

  async function seedAll({ onProgress, signal, all = false } = {}) {
    await modelsStore.ensureBucket?.();
    const list = all ? TINYASR_FILES : TINYASR_PRELOAD_FILES;
    let alreadyPresent = 0;
    let uploaded = 0;
    const failed = [];
    for (let i = 0; i < list.length; i += 1) {
      if (signal?.aborted) break;
      const spec = list[i];
      try {
        const head = await modelsStore.headObject(spec.key);
        if (head && head.size === spec.bytes) {
          alreadyPresent += 1;
          onProgress?.({ index: i + 1, total: list.length, name: spec.name, status: 'cached' });
          continue;
        }
        await seedOne(spec, { signal });
        uploaded += 1;
        onProgress?.({ index: i + 1, total: list.length, name: spec.name, status: 'uploaded' });
      } catch (err) {
        if (signal?.aborted) break;
        failed.push(spec.name);
        onProgress?.({ index: i + 1, total: list.length, name: spec.name, status: 'failed', code: err?.code || 'error' });
      }
    }
    return {
      total: list.length,
      alreadyPresent,
      uploaded,
      failed,
    };
  }

  return {
    ensureModel,
    getModel,
    headModel,
    getStatus,
    seedAll,
  };
}
