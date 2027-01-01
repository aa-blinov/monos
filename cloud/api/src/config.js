import { CloudError } from './errors.js';

// Fixed session lifetime from the global constraints: sessions expire after 30 days.
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const NODE_ENVS = new Set(['development', 'test', 'production']);

// Brand for configs that passed loadConfig validation. createApp accepts only
// these exact objects, so an omitted, forged, or tampered config fails closed
// with invalid_config instead of silently re-opening composition. The brand is
// a WeakSet owned by this module; has() returns false for non-objects.
const loadedConfigs = new WeakSet();

export function isLoadedConfig(config) {
  return loadedConfigs.has(config);
}

function invalidOrigins(detail) {
  return new CloudError(500, 'invalid_allowed_origins', detail);
}

// M-1: every configuration error detail is a fixed, leak-free string. Raw
// environment values — origins (which can embed userinfo credentials or query
// tokens), NODE_ENV, and the bootstrap token — are never echoed into an error,
// because startup errors can reach logs and CLI stderr. The stable
// machine-readable code is preserved; only the detail text is fixed.

// An allowed origin is an exact serialized origin (scheme://host[:port]) — the
// same string a browser sends in the Origin header. Wildcards, paths, and
// non-canonical forms are refused so exact string membership stays meaningful.
function parseAllowedOrigin(entry) {
  if (entry.includes('*')) {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS entries must be exact origins, not wildcards');
  }
  let url;
  try {
    url = new URL(entry);
  } catch {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS entries must be valid origins');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS entries must use http or https');
  }
  if (url.origin !== entry) {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS entries must be exact origins with no path, query, or trailing slash');
  }
  return entry;
}

export function loadConfig(env = process.env) {
  const rawNodeEnv = env.NODE_ENV;
  if (rawNodeEnv !== undefined && typeof rawNodeEnv !== 'string') {
    throw new CloudError(500, 'invalid_config', 'NODE_ENV must be a string');
  }
  const nodeEnv = rawNodeEnv || 'development';
  if (!NODE_ENVS.has(nodeEnv)) {
    throw new CloudError(500, 'invalid_config', 'NODE_ENV must be one of development, test, production');
  }
  const isProduction = nodeEnv === 'production';

  const rawOrigins = env.CLOUD_ALLOWED_ORIGINS;
  if (rawOrigins !== undefined && typeof rawOrigins !== 'string') {
    throw invalidOrigins('CLOUD_ALLOWED_ORIGINS must be a comma-separated string');
  }
  const allowedOrigins = (rawOrigins ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map(parseAllowedOrigin);

  const rawBootstrapToken = env.CLOUD_BOOTSTRAP_TOKEN;
  if (rawBootstrapToken !== undefined && typeof rawBootstrapToken !== 'string') {
    throw new CloudError(500, 'invalid_config', 'CLOUD_BOOTSTRAP_TOKEN must be a string');
  }
  const bootstrapToken = rawBootstrapToken ?? '';

  if (isProduction) {
    if (allowedOrigins.length === 0) {
      throw new CloudError(
        500,
        'missing_production_config',
        'CLOUD_ALLOWED_ORIGINS must list at least one exact origin in production',
      );
    }
    for (const origin of allowedOrigins) {
      if (!origin.startsWith('https://')) {
        throw invalidOrigins('Production CLOUD_ALLOWED_ORIGINS entries must use HTTPS');
      }
    }
    if (bootstrapToken.trim().length === 0) {
      throw new CloudError(500, 'missing_production_config', 'CLOUD_BOOTSTRAP_TOKEN must be set in production');
    }
  }

  const rawHost = env.CLOUD_HOST;
  if (rawHost !== undefined && typeof rawHost !== 'string') {
    throw new CloudError(500, 'invalid_config', 'CLOUD_HOST must be a string');
  }
  const host = (rawHost ?? '').trim() || '127.0.0.1';
  if (/\s/.test(host)) {
    throw new CloudError(500, 'invalid_config', 'CLOUD_HOST must not contain whitespace');
  }

  const dataDir = typeof env.CLOUD_DATA_DIR === 'string' ? env.CLOUD_DATA_DIR.trim() : '';
  const staticDir = typeof env.CLOUD_STATIC_DIR === 'string' ? env.CLOUD_STATIC_DIR.trim() : '';

  const rawDatabaseUrl = typeof env.CLOUD_DATABASE_URL === 'string' ? env.CLOUD_DATABASE_URL.trim() : '';
  let databaseUrl = '';
  if (rawDatabaseUrl) {
    let parsedDb;
    try { parsedDb = new URL(rawDatabaseUrl); } catch {
      throw new CloudError(500, 'invalid_config', 'CLOUD_DATABASE_URL must be a valid URL');
    }
    if (parsedDb.protocol !== 'postgres:' && parsedDb.protocol !== 'postgresql:') {
      throw new CloudError(500, 'invalid_config', 'CLOUD_DATABASE_URL must use postgres or postgresql scheme');
    }
    databaseUrl = rawDatabaseUrl;
  }

  const rawRedisUrl = typeof env.CLOUD_REDIS_URL === 'string' ? env.CLOUD_REDIS_URL.trim() : '';
  let redisUrl = '';
  if (rawRedisUrl) {
    let parsedRedis;
    try { parsedRedis = new URL(rawRedisUrl); } catch {
      throw new CloudError(500, 'invalid_config', 'CLOUD_REDIS_URL must be a valid URL');
    }
    if (parsedRedis.protocol !== 'redis:' && parsedRedis.protocol !== 'rediss:') {
      throw new CloudError(500, 'invalid_config', 'CLOUD_REDIS_URL must use redis or rediss scheme');
    }
    redisUrl = rawRedisUrl;
  }

  const s3Endpoint = typeof env.CLOUD_S3_ENDPOINT === 'string' ? env.CLOUD_S3_ENDPOINT.trim() : '';
  const s3Region = (typeof env.CLOUD_S3_REGION === 'string' ? env.CLOUD_S3_REGION.trim() : '') || 'us-east-1';
  const s3Bucket = typeof env.CLOUD_S3_BUCKET === 'string' ? env.CLOUD_S3_BUCKET.trim() : '';
  const s3AccessKeyId = typeof env.CLOUD_S3_ACCESS_KEY_ID === 'string' ? env.CLOUD_S3_ACCESS_KEY_ID.trim() : '';
  const s3SecretAccessKey = typeof env.CLOUD_S3_SECRET_ACCESS_KEY === 'string' ? env.CLOUD_S3_SECRET_ACCESS_KEY.trim() : '';
  const rawS3PathStyle = typeof env.CLOUD_S3_FORCE_PATH_STYLE === 'string' ? env.CLOUD_S3_FORCE_PATH_STYLE.trim().toLowerCase() : '';
  const anyS3 = Boolean(s3Endpoint || s3Bucket || s3AccessKeyId || s3SecretAccessKey);
  let s3 = null;
  if (anyS3) {
    if (s3Endpoint) {
      let parsedEndpoint;
      try { parsedEndpoint = new URL(s3Endpoint); } catch {
        throw new CloudError(500, 'invalid_config', 'CLOUD_S3_ENDPOINT must be a valid URL');
      }
      if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
        throw new CloudError(500, 'invalid_config', 'CLOUD_S3_ENDPOINT must use http or https scheme');
      }
    }
    if (!s3Bucket || !s3AccessKeyId || !s3SecretAccessKey) {
      throw new CloudError(500, 'invalid_config', 'CLOUD_S3_BUCKET, CLOUD_S3_ACCESS_KEY_ID, and CLOUD_S3_SECRET_ACCESS_KEY are required when S3 is configured');
    }
    const forcePathStyle = rawS3PathStyle === '' ? Boolean(s3Endpoint) : (rawS3PathStyle === '1' || rawS3PathStyle === 'true');
    s3 = Object.freeze({
      endpoint: s3Endpoint || null,
      region: s3Region,
      bucket: s3Bucket,
      accessKeyId: s3AccessKeyId,
      secretAccessKey: s3SecretAccessKey,
      forcePathStyle,
    });
  }

  const rawModelsEndpoint = typeof env.CLOUD_S3_MODELS_ENDPOINT === 'string' ? env.CLOUD_S3_MODELS_ENDPOINT.trim() : '';
  const rawModelsRegion = typeof env.CLOUD_S3_MODELS_REGION === 'string' ? env.CLOUD_S3_MODELS_REGION.trim() : '';
  const rawModelsBucket = typeof env.CLOUD_S3_MODELS_BUCKET === 'string' ? env.CLOUD_S3_MODELS_BUCKET.trim() : '';
  const rawModelsAccessKeyId = typeof env.CLOUD_S3_MODELS_ACCESS_KEY_ID === 'string' ? env.CLOUD_S3_MODELS_ACCESS_KEY_ID.trim() : '';
  const rawModelsSecretAccessKey = typeof env.CLOUD_S3_MODELS_SECRET_ACCESS_KEY === 'string' ? env.CLOUD_S3_MODELS_SECRET_ACCESS_KEY.trim() : '';
  const rawModelsPathStyle = typeof env.CLOUD_S3_MODELS_FORCE_PATH_STYLE === 'string' ? env.CLOUD_S3_MODELS_FORCE_PATH_STYLE.trim().toLowerCase() : '';
  const anyS3Models = Boolean(
    rawModelsEndpoint
    || rawModelsRegion
    || rawModelsBucket
    || rawModelsAccessKeyId
    || rawModelsSecretAccessKey
    || rawModelsPathStyle,
  );
  let s3Models = null;
  if (s3 || anyS3Models) {
    if (rawModelsEndpoint) {
      let parsedModelsEndpoint;
      try { parsedModelsEndpoint = new URL(rawModelsEndpoint); } catch {
        throw new CloudError(500, 'invalid_config', 'CLOUD_S3_MODELS_ENDPOINT must be a valid URL');
      }
      if (parsedModelsEndpoint.protocol !== 'http:' && parsedModelsEndpoint.protocol !== 'https:') {
        throw new CloudError(500, 'invalid_config', 'CLOUD_S3_MODELS_ENDPOINT must use http or https scheme');
      }
    }
    const modelsBucket = rawModelsBucket || 'models';
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(modelsBucket)) {
      throw new CloudError(500, 'invalid_config', 'CLOUD_S3_MODELS_BUCKET must be a valid S3 bucket name');
    }
    const modelsEndpoint = rawModelsEndpoint || (s3?.endpoint ?? null);
    const modelsRegion = rawModelsRegion || (s3?.region ?? 'us-east-1');
    const modelsAccessKeyId = rawModelsAccessKeyId || (s3?.accessKeyId ?? '');
    const modelsSecretAccessKey = rawModelsSecretAccessKey || (s3?.secretAccessKey ?? '');
    if (!modelsBucket || !modelsAccessKeyId || !modelsSecretAccessKey) {
      throw new CloudError(500, 'invalid_config', 'CLOUD_S3_MODELS_BUCKET, access key, and secret key are required when S3 models storage is configured');
    }
    const modelsForcePathStyle = rawModelsPathStyle === ''
      ? (s3 ? s3.forcePathStyle : Boolean(modelsEndpoint))
      : (rawModelsPathStyle === '1' || rawModelsPathStyle === 'true');
    s3Models = Object.freeze({
      endpoint: modelsEndpoint,
      region: modelsRegion,
      bucket: modelsBucket,
      accessKeyId: modelsAccessKeyId,
      secretAccessKey: modelsSecretAccessKey,
      forcePathStyle: modelsForcePathStyle,
    });
  }

  const asrModelsDir = typeof env.CLOUD_ASR_MODELS_DIR === 'string' ? env.CLOUD_ASR_MODELS_DIR.trim() : '';
  const asrPreload = env.CLOUD_ASR_PRELOAD !== '0';

  const rawAndroidPackage = typeof env.CLOUD_ANDROID_PACKAGE_NAME === 'string' ? env.CLOUD_ANDROID_PACKAGE_NAME.trim() : '';
  const androidPackageName = rawAndroidPackage || 'monster.blinov.monos';
  if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/.test(androidPackageName)) {
    throw new CloudError(500, 'invalid_config', 'CLOUD_ANDROID_PACKAGE_NAME must be a valid Android package name');
  }
  const rawAndroidFingerprints = typeof env.CLOUD_ANDROID_SHA256_CERT_FINGERPRINTS === 'string'
    ? env.CLOUD_ANDROID_SHA256_CERT_FINGERPRINTS
    : '';
  const androidSha256CertFingerprints = rawAndroidFingerprints
    .split(',')
    .map((entry) => entry.trim().toUpperCase())
    .filter(Boolean);
  for (const fp of androidSha256CertFingerprints) {
    if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(fp)) {
      throw new CloudError(500, 'invalid_config', 'CLOUD_ANDROID_SHA256_CERT_FINGERPRINTS entries must be colon-separated SHA-256 hex');
    }
  }

  const rawTrustProxy = typeof env.CLOUD_TRUST_PROXY === 'string' ? env.CLOUD_TRUST_PROXY.trim().toLowerCase() : '';
  let trustProxy = false;
  if (rawTrustProxy === 'true' || rawTrustProxy === '1') trustProxy = 1;
  else if (rawTrustProxy === 'loopback') trustProxy = 'loopback';
  else if (/^\d+$/.test(rawTrustProxy)) {
    const hops = Number(rawTrustProxy);
    if (hops > 10) throw new CloudError(500, 'invalid_config', 'CLOUD_TRUST_PROXY must be between 0 and 10');
    trustProxy = hops > 0 ? hops : false;
  }

  const mailWebhookUrl = typeof env.CLOUD_MAIL_WEBHOOK_URL === 'string' ? env.CLOUD_MAIL_WEBHOOK_URL.trim() : '';
  const mailFrom = typeof env.CLOUD_MAIL_FROM === 'string' ? env.CLOUD_MAIL_FROM.trim() : '';
  const smtpHost = typeof env.CLOUD_SMTP_HOST === 'string' ? env.CLOUD_SMTP_HOST.trim() : '';
  let mail = null;
  if (mailWebhookUrl) {
    let parsedUrl;
    try {
      parsedUrl = new URL(mailWebhookUrl);
    } catch {
      throw new CloudError(500, 'invalid_config', 'CLOUD_MAIL_WEBHOOK_URL must be a valid URL');
    }
    if (isProduction && parsedUrl.protocol !== 'https:') {
      throw new CloudError(500, 'invalid_config', 'CLOUD_MAIL_WEBHOOK_URL must use HTTPS in production');
    }
    if (!isProduction && parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new CloudError(500, 'invalid_config', 'CLOUD_MAIL_WEBHOOK_URL must use http or https');
    }
    mail = Object.freeze({
      transport: 'webhook',
      url: mailWebhookUrl,
      token: typeof env.CLOUD_MAIL_WEBHOOK_TOKEN === 'string' ? env.CLOUD_MAIL_WEBHOOK_TOKEN : '',
      from: mailFrom,
    });
  } else if (smtpHost) {
    const rawSmtpPort = typeof env.CLOUD_SMTP_PORT === 'string' ? env.CLOUD_SMTP_PORT.trim() : '';
    const smtpPort = rawSmtpPort ? Number(rawSmtpPort) : 587;
    if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
      throw new CloudError(500, 'invalid_config', 'CLOUD_SMTP_PORT must be an integer between 1 and 65535');
    }
    const rawSecure = typeof env.CLOUD_SMTP_SECURE === 'string' ? env.CLOUD_SMTP_SECURE.trim().toLowerCase() : '';
    const secure = rawSecure === '1' || rawSecure === 'true' || (rawSecure === '' && smtpPort === 465);
    mail = Object.freeze({
      transport: 'smtp',
      host: smtpHost,
      port: smtpPort,
      secure,
      user: typeof env.CLOUD_SMTP_USER === 'string' ? env.CLOUD_SMTP_USER : '',
      pass: typeof env.CLOUD_SMTP_PASS === 'string' ? env.CLOUD_SMTP_PASS : '',
      from: mailFrom || 'Monos Cloud <noreply@localhost>',
    });
  }

  // Freeze the validated state so a branded config cannot be mutated into an
  // inconsistent one after the fact (ESM strict mode makes mutations throw).
  const config = Object.freeze({
    nodeEnv,
    isProduction,
    allowedOrigins: Object.freeze(allowedOrigins),
    bootstrapToken,
    host,
    dataDir,
    staticDir,
    databaseUrl,
    redisUrl,
    s3,
    s3Models,
    asrModelsDir,
    asrPreload,
    androidPackageName,
    androidSha256CertFingerprints: Object.freeze(androidSha256CertFingerprints),
    trustProxy,
    mail,
  });
  loadedConfigs.add(config);
  return config;
}
