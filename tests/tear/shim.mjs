import { mock } from 'bun:test';
import { WorkerEntrypoint } from '../hooks/worker-entrypoint.mjs';

mock.module('cloudflare:workers', () => ({ WorkerEntrypoint }));

const auth = await import(new URL('../../src/auth.ts', import.meta.url).href);
export const resetCredentialCache = () => auth.resetCredentialCache();
