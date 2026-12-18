import assert from 'node:assert/strict';
import { getConfig } from '../config/env.ts';

const originalEnv = { ...process.env };

try {
  process.env.NODE_ENV = 'production';
  process.env.APP_URL = 'https://creators-maker.onrender.com';
  process.env.FRONTEND_URL = '';
  process.env.ALLOWED_ORIGINS = '';
  process.env.CORS_ALLOWED_ORIGINS = '';

  const config = getConfig();
  assert.ok(
    config.allowedOrigins.includes('https://creators-maker-studio.vercel.app'),
    'canonical production Vercel SPA origin should be allowed without optional allowlist configuration'
  );
  assert.ok(
    !config.allowedOrigins.includes('https://untrusted.example'),
    'arbitrary origins must not be trusted'
  );

  process.env.NODE_ENV = 'development';
  const developmentConfig = getConfig();
  assert.ok(
    !developmentConfig.allowedOrigins.includes('https://creators-maker-studio.vercel.app'),
    'production SPA origin must not be added implicitly in development'
  );
  console.log('✓ Production CORS origin configuration verified');
} finally {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
}
