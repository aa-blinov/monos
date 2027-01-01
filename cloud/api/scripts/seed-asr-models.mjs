#!/usr/bin/env node
import { loadConfig } from '../src/config.js';
import { createS3ModelsStore } from '../src/adapters/s3-models-store.js';
import { createAsrModelsService } from '../src/asr/service.js';

async function main() {
  const config = loadConfig(process.env);
  if (!config.s3Models) {
    console.error('seed-asr-models: S3 models configuration is missing');
    process.exitCode = 1;
    return;
  }
  const store = createS3ModelsStore(config.s3Models);
  try {
    const service = createAsrModelsService({ modelsStore: store });
    const result = await service.seedAll({
      onProgress: ({ index, total, name, status, code }) => {
        const detail = code ? ` (${code})` : '';
        console.log(`[${index}/${total}] ${name}: ${status}${detail}`);
      },
    });
    console.log(
      `Done: bucket=${config.s3Models.bucket} total=${result.total} cached=${result.alreadyPresent} uploaded=${result.uploaded} failed=${result.failed.length}`,
    );
    if (result.failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    store.close();
  }
}

main().catch((err) => {
  console.error(`seed-asr-models failed [${err?.code || 'internal_error'}]`);
  process.exitCode = 1;
});
