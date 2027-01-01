import { mock } from 'bun:test';
import { WorkerEntrypoint } from '../hooks/worker-entrypoint.mjs';

mock.module('cloudflare:workers', () => ({ WorkerEntrypoint }));
