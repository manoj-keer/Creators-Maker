import * as dotenv from 'dotenv';

dotenv.config();

export type ServerRunMode = 'all' | 'web' | 'worker';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  isProduction: boolean;
  runMode: ServerRunMode;
  schedulerEnabled: boolean;
  schedulerIntervalMs: number;
  tokenLifecycle: {
    enabled: boolean;
    intervalMs: number;
    expiryThresholdDays: number;
    validationStaleHours: number;
  };
  trustProxyHops: number;
  appUrl: string;
  frontendUrl: string;
  allowedOrigins: string[];
  databaseUrl: string;
  sessionSecret: string;
  tokenEncryptionKey: string;
  tokenEncryptionKeyPrevious: string;
  isUsingFallbackSessionSecret: boolean;
  isUsingFallbackEncryptionKey: boolean;
  allowLocalMediaFallbackInProd: boolean;
  cloudinary: {
    cloudName: string;
    apiKey: string;
    apiSecret: string;
    isConfigured: boolean;
  };
  meta: {
    appId: string;
    appSecret: string;
    graphApiVersion: string;
    redirectUri: string;
    facebookConfigId: string;
    instagramConfigId: string;
    instagramSystemUserAccessToken: string;
    instagramAccountId: string;
    instagramSystemUserOwnerEmail: string;
    hasInstagramSystemUserConfig: boolean;
    isConfigured: boolean;
  };
}

const DEV_FALLBACK_SESSION_SECRET =
  'cm-studio-dev-ephemeral-session-secret-do-not-use-in-prod-9f8e7d6c';
const DEV_FALLBACK_ENCRYPTION_KEY =
  'cm-studio-dev-ephemeral-token-encryption-key-32bytes-min-8a7b6c5d';

function getEnv(key: string, fallback = ''): string {
  const val = process.env[key];
  return typeof val === 'string' ? val.trim() : fallback;
}

export function parseExactOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('*')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function resolveAllowedOrigins(appUrl: string, frontendUrl: string): string[] {
  const originSet = new Set<string>();
  const candidates = [
    appUrl,
    frontendUrl,
    // The canonical production SPA origin must remain trusted even if an
    // optional Render allowlist variable is unset or stale.
    ...(getEnv('NODE_ENV') === 'production'
      ? ['https://creators-maker-studio.vercel.app']
      : []),
    ...getEnv('ALLOWED_ORIGINS').split(','),
    ...getEnv('CORS_ALLOWED_ORIGINS').split(','),
  ];

  for (const candidate of candidates) {
    const exactOrigin = parseExactOrigin(candidate);
    if (exactOrigin) {
      originSet.add(exactOrigin);
    }
  }

  return Array.from(originSet);
}

function resolveServerPort(): number {
  const portArgIndex = process.argv.findIndex((arg) => arg === '--port');
  if (portArgIndex !== -1 && process.argv[portArgIndex + 1]) {
    const parsed = Number(process.argv[portArgIndex + 1]);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  const eqArg = process.argv.find((arg) => arg.startsWith('--port='));
  if (eqArg) {
    const parsed = Number(eqArg.split('=')[1]);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }

  const defaultAppPort = Number(getEnv('DEFAULT_APP_PORT'));
  if (Number.isInteger(defaultAppPort) && defaultAppPort > 0) {
    return defaultAppPort;
  }

  const nginxPort = getEnv('NGINX_PORT');
  const envPort = getEnv('PORT');
  if (nginxPort && envPort === nginxPort) {
    return 3000;
  }

  const parsedEnvPort = Number(envPort);
  return Number.isInteger(parsedEnvPort) && parsedEnvPort > 0
    ? parsedEnvPort
    : 3000;
}

export function getConfig(): AppConfig {
  const port = resolveServerPort();
  const nodeEnv = getEnv('NODE_ENV', 'development');
  const isProduction = nodeEnv === 'production';

  const rawRunMode = getEnv('RUN_MODE', 'all').toLowerCase();
  const runMode: ServerRunMode =
    rawRunMode === 'web' || rawRunMode === 'worker' ? rawRunMode : 'all';

  const rawSchedulerEnabled = getEnv('SCHEDULER_ENABLED');
  const schedulerEnabled =
    rawSchedulerEnabled !== ''
      ? rawSchedulerEnabled.toLowerCase() === 'true'
      : runMode !== 'web';

  const parsedInterval = Number(getEnv('SCHEDULER_INTERVAL_MS', '5000'));
  const schedulerIntervalMs =
    Number.isFinite(parsedInterval) && parsedInterval >= 1000
      ? Math.min(parsedInterval, 60000)
      : 5000;

  // Meta token-lifecycle sweep: validation + officially-supported refresh.
  // Runs on the same scheduler gating (RUN_MODE != web, SCHEDULER_ENABLED).
  const parsedLifecycleInterval = Number(
    getEnv('TOKEN_LIFECYCLE_INTERVAL_MS', String(6 * 60 * 60 * 1000))
  );
  const lifecycleIntervalMs =
    Number.isFinite(parsedLifecycleInterval) &&
    parsedLifecycleInterval >= 5 * 60 * 1000
      ? Math.min(parsedLifecycleInterval, 24 * 60 * 60 * 1000)
      : 6 * 60 * 60 * 1000;
  const parsedThresholdDays = Number(
    getEnv('TOKEN_REFRESH_EXPIRY_THRESHOLD_DAYS', '7')
  );
  const expiryThresholdDays =
    Number.isFinite(parsedThresholdDays) &&
    parsedThresholdDays >= 1 &&
    parsedThresholdDays <= 30
      ? parsedThresholdDays
      : 7;
  const parsedStaleHours = Number(
    getEnv('TOKEN_VALIDATION_STALE_HOURS', '24')
  );
  const validationStaleHours =
    Number.isFinite(parsedStaleHours) &&
    parsedStaleHours >= 1 &&
    parsedStaleHours <= 168
      ? parsedStaleHours
      : 24;

  const parsedProxyHops = Number(getEnv('TRUST_PROXY_HOPS', '1'));
  const trustProxyHops =
    Number.isInteger(parsedProxyHops) && parsedProxyHops >= 0 && parsedProxyHops <= 5
      ? parsedProxyHops
      : 1;

  const rawAppUrl =
    getEnv('APP_URL') || getEnv('RENDER_EXTERNAL_URL') || `http://localhost:${port}`;
  const appUrl = rawAppUrl.replace(/\/$/, '');
  const frontendUrl = (getEnv('FRONTEND_URL') || appUrl).replace(/\/$/, '');

  const rawSessionSecret = getEnv('SESSION_SECRET');
  const rawEncryptionKey = getEnv('TOKEN_ENCRYPTION_KEY');
  const rawEncryptionKeyPrevious = getEnv('TOKEN_ENCRYPTION_KEY_PREVIOUS');

  const cloudName = getEnv('CLOUDINARY_CLOUD_NAME');
  const cloudKey = getEnv('CLOUDINARY_API_KEY');
  const cloudSecret = getEnv('CLOUDINARY_API_SECRET');

  const metaAppId = getEnv('META_APP_ID');
  const metaAppSecret = getEnv('META_APP_SECRET');
  const metaGraphVersion = getEnv('META_GRAPH_API_VERSION', 'v21.0');
  const metaRedirectUri =
    getEnv('META_REDIRECT_URI') || `${appUrl}/api/oauth/meta/callback`;
  const metaFacebookConfigId =
    getEnv('META_FACEBOOK_CONFIG_ID') || getEnv('META_LOGIN_CONFIG_ID');
  const metaInstagramConfigId = getEnv('META_INSTAGRAM_CONFIG_ID');
  const metaInstagramSystemUserAccessToken = getEnv(
    'META_INSTAGRAM_SYSTEM_USER_ACCESS_TOKEN'
  );
  const metaInstagramAccountId = getEnv('META_INSTAGRAM_ACCOUNT_ID');
  const metaInstagramSystemUserOwnerEmail = getEnv(
    'META_INSTAGRAM_OWNER_EMAIL'
  ).toLowerCase();

  return {
    port,
    nodeEnv,
    isProduction,
    runMode,
    schedulerEnabled,
    schedulerIntervalMs,
    tokenLifecycle: {
      enabled: schedulerEnabled,
      intervalMs: lifecycleIntervalMs,
      expiryThresholdDays,
      validationStaleHours,
    },
    trustProxyHops,
    appUrl,
    frontendUrl,
    allowedOrigins: resolveAllowedOrigins(appUrl, frontendUrl),
    databaseUrl: getEnv('DATABASE_URL'),
    sessionSecret: rawSessionSecret || DEV_FALLBACK_SESSION_SECRET,
    tokenEncryptionKey: rawEncryptionKey || DEV_FALLBACK_ENCRYPTION_KEY,
    tokenEncryptionKeyPrevious: rawEncryptionKeyPrevious,
    isUsingFallbackSessionSecret: !rawSessionSecret,
    isUsingFallbackEncryptionKey: !rawEncryptionKey,
    allowLocalMediaFallbackInProd:
      getEnv('ALLOW_LOCAL_MEDIA_FALLBACK').toLowerCase() === 'true',
    cloudinary: {
      cloudName,
      apiKey: cloudKey,
      apiSecret: cloudSecret,
      isConfigured: Boolean(cloudName && cloudKey && cloudSecret),
    },
    meta: {
      appId: metaAppId,
      appSecret: metaAppSecret,
      graphApiVersion: metaGraphVersion,
      redirectUri: metaRedirectUri,
      facebookConfigId: metaFacebookConfigId,
      instagramConfigId: metaInstagramConfigId,
      instagramSystemUserAccessToken: metaInstagramSystemUserAccessToken,
      instagramAccountId: metaInstagramAccountId,
      instagramSystemUserOwnerEmail: metaInstagramSystemUserOwnerEmail,
      hasInstagramSystemUserConfig: Boolean(
        metaInstagramSystemUserAccessToken &&
          metaInstagramAccountId &&
          metaInstagramSystemUserOwnerEmail
      ),
      isConfigured: Boolean(metaAppId && metaAppSecret),
    },
  };
}

/**
 * Validates critical security and persistence configuration in production.
 * Fails fast before accepting traffic if secrets or PostgreSQL are misconfigured.
 */
export function validateProductionConfig(config: AppConfig = getConfig()): {
  valid: boolean;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!config.isProduction) {
    return { valid: true, errors, warnings };
  }

  const allowEphemeralStore =
    getEnv('ALLOW_EPHEMERAL_STORE_IN_PRODUCTION').toLowerCase() === 'true';

  if (!config.databaseUrl && !allowEphemeralStore) {
    errors.push(
      'DATABASE_URL is required in production (Neon PostgreSQL connection string).'
    );
  }

  if (
    config.isUsingFallbackSessionSecret ||
    config.sessionSecret.length < 32 ||
    config.sessionSecret === DEV_FALLBACK_SESSION_SECRET
  ) {
    errors.push(
      'SESSION_SECRET must be set to a unique random secret of at least 32 characters in production.'
    );
  }

  if (
    config.isUsingFallbackEncryptionKey ||
    config.tokenEncryptionKey.length < 32 ||
    config.tokenEncryptionKey === DEV_FALLBACK_ENCRYPTION_KEY
  ) {
    errors.push(
      'TOKEN_ENCRYPTION_KEY must be set to a unique random secret of at least 32 characters in production.'
    );
  }

  if (
    !config.isUsingFallbackSessionSecret &&
    !config.isUsingFallbackEncryptionKey &&
    config.sessionSecret === config.tokenEncryptionKey
  ) {
    warnings.push(
      'SESSION_SECRET and TOKEN_ENCRYPTION_KEY should be distinct secrets for defense-in-depth.'
    );
  }

  if (config.tokenEncryptionKeyPrevious) {
    if (config.tokenEncryptionKeyPrevious === config.tokenEncryptionKey) {
      warnings.push(
        'TOKEN_ENCRYPTION_KEY_PREVIOUS is identical to TOKEN_ENCRYPTION_KEY; remove it to avoid confusion.'
      );
    } else {
      warnings.push(
        'TOKEN_ENCRYPTION_KEY_PREVIOUS is set (key rotation in progress). After running the token re-encryption migration, remove it.'
      );
    }
  }

  const appOrigin = parseExactOrigin(config.appUrl);
  if (!appOrigin) {
    errors.push('APP_URL must be a valid exact http(s) origin in production.');
  }

  if (!config.cloudinary.isConfigured) {
    warnings.push(
      'Cloudinary credentials (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) are not configured; Instagram publishing requires public HTTPS cloud media URLs.'
    );
  }

  if (!config.meta.isConfigured) {
    warnings.push(
      'Meta OAuth credentials (META_APP_ID, META_APP_SECRET) are not configured; live Facebook/Instagram OAuth will remain unavailable.'
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Formats a compact, sanitized one-line summary of a Meta Graph API error
 * response for persistence in status/error fields and diagnostics.
 *
 * Only an explicit allowlist of scalar fields is ever included
 * (HTTP status, code, subcode, type, message, user title/message, trace ID).
 * Free-text fields pass through redactSensitiveText and are length-capped.
 * Access tokens, app secrets, proofs, and any other payload properties can
 * never appear in the output: unknown fields are ignored, not stringified.
 */
export function formatSanitizedMetaErrorDetail(
  httpStatus: number,
  payload: unknown
): string {
  const parts: string[] = [];
  if (Number.isFinite(httpStatus) && httpStatus > 0) {
    parts.push(`HTTP ${httpStatus}`);
  }
  const root =
    typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)
      : {};
  const err =
    typeof root.error === 'object' && root.error !== null
      ? (root.error as Record<string, unknown>)
      : {};
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  const str = (v: unknown, cap: number): string | null => {
    if (typeof v !== 'string') return null;
    const cleaned = redactSensitiveText(v).replace(/\s+/g, ' ').trim();
    if (!cleaned) return null;
    return cleaned.length > cap ? `${cleaned.slice(0, cap)}…` : cleaned;
  };

  const code = num(err.code);
  if (code !== null) parts.push(`code ${code}`);
  const subcode = num(err.error_subcode);
  if (subcode !== null) parts.push(`subcode ${subcode}`);
  const type = str(err.type, 60);
  if (type) parts.push(`type ${type}`);
  // fbtrace_id is returned top-level by Meta; check nested as fallback.
  const trace = str(root.fbtrace_id, 80) || str(err.fbtrace_id, 80);
  if (trace) parts.push(`trace ${trace}`);

  const message = str(err.message, 220);
  const userTitle = str(err.error_user_title, 120);
  const userMsg = str(err.error_user_msg, 220);

  let detail = parts.length > 0 ? parts.join(', ') : 'no structured error detail';
  if (message) detail += `: ${message}`;
  const userBits = [userTitle, userMsg].filter(Boolean).join(' — ');
  if (userBits) detail += ` [Meta user message: ${userBits}]`;
  return detail.slice(0, 700);
}

/**
 * Redacts sensitive tokens, codes, secrets, and passwords before logging.
 */
export function redactSensitiveText(input: string): string {
  if (!input) return input;
  return input
    .replace(
      /(access_token|code|client_secret|api_secret|password|token|session_token|cookie)=([^&\s;]+)/gi,
      '$1=[REDACTED]'
    )
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
}
