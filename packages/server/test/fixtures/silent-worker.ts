// A bot worker that never answers, to test the pool's run-time bound.
import { parentPort } from 'node:worker_threads';
parentPort?.on('message', () => undefined);
