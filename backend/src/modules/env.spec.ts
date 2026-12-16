import { describe, it, expect } from 'vitest';
import { validateEnvironment } from './env';

describe('validateEnvironment', () => {
  const baseConfig = {
    BACKEND_PORT: '3000',
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
    LLM_API_KEY: 'test-key',
    LLM_API_BASE_URL: 'https://api.openai.com/v1',
    LLM_MODEL: 'gpt-4',
    LLM_TIMEOUT_MS: '30000',
  };

  it('returns validated config with parsed port', () => {
    const result = validateEnvironment(baseConfig);
    expect(result.BACKEND_PORT).toBe(3000);
  });

  it('throws on invalid port (non-integer)', () => {
    expect(() => validateEnvironment({ ...baseConfig, BACKEND_PORT: 'abc' })).toThrow('BACKEND_PORT must be a valid TCP port');
  });

  it('throws on port out of bounds (0)', () => {
    expect(() => validateEnvironment({ ...baseConfig, BACKEND_PORT: '0' })).toThrow('BACKEND_PORT must be a valid TCP port');
  });

  it('throws on port out of bounds (65536)', () => {
    expect(() => validateEnvironment({ ...baseConfig, BACKEND_PORT: '65536' })).toThrow('BACKEND_PORT must be a valid TCP port');
  });

  it('throws when SUPABASE_URL contains spaces', () => {
    expect(() => validateEnvironment({ ...baseConfig, SUPABASE_URL: 'https:// example.supabase.co' })).toThrow('SUPABASE_URL is invalid');
  });

  it('throws when SUPABASE_ANON_KEY contains spaces', () => {
    expect(() => validateEnvironment({ ...baseConfig, SUPABASE_ANON_KEY: 'anon key' })).toThrow('SUPABASE_ANON_KEY is invalid');
  });

  it('throws when LLM_TIMEOUT_MS < 1000', () => {
    expect(() => validateEnvironment({ ...baseConfig, LLM_TIMEOUT_MS: '500' })).toThrow('LLM_TIMEOUT_MS must be at least 1000');
  });

  it('throws in production when Supabase keys missing', () => {
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => validateEnvironment({
        ...baseConfig,
        SUPABASE_URL: '',
        SUPABASE_ANON_KEY: '',
        SUPABASE_SERVICE_ROLE_KEY: '',
      })).toThrow('Production requires SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY');
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('throws when LLM keys partially configured', () => {
    expect(() => validateEnvironment({
      ...baseConfig,
      LLM_API_KEY: 'key',
      LLM_API_BASE_URL: '',
      LLM_MODEL: '',
    })).toThrow('Configure LLM_API_KEY, LLM_API_BASE_URL and LLM_MODEL together');
  });

  it('throws in production when LLM keys missing', () => {
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => validateEnvironment({
        ...baseConfig,
        LLM_API_KEY: '',
        LLM_API_BASE_URL: '',
        LLM_MODEL: '',
      })).toThrow('Production requires one Grok API key or LLM_API_KEY, LLM_API_BASE_URL and LLM_MODEL');
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('accepts a configured Grok failover key in production without generic LLM credentials', () => {
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => validateEnvironment({
        ...baseConfig,
        LLM_API_KEY: '',
        LLM_API_BASE_URL: '',
        LLM_MODEL: '',
        GROK_API_KEY_1: 'xai-test-key',
      })).not.toThrow();
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });

  it('allows empty LLM keys in non-production', () => {
    const originalEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const result = validateEnvironment({
        ...baseConfig,
        LLM_API_KEY: '',
        LLM_API_BASE_URL: '',
        LLM_MODEL: '',
      });
      expect(result).toBeDefined();
    } finally {
      process.env.NODE_ENV = originalEnv;
    }
  });
});
