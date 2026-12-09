// A bot worker that dies on its first request, to test that the pool replaces it.
import { parentPort } from 'node:worker_threads';
parentPort?.on('message', () => process.exit(3));
