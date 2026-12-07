/**
 * One bot worker thread: it makes each betting decision it is sent and posts
 * it back. It holds no state between requests; see `runRequest`.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { runRequest, type BotRequest } from './bot-run.js';

// Only answer when started as a bot worker, never in some other thread that imports this.
if (parentPort && (workerData as { calliopeBotWorker?: boolean } | null)?.calliopeBotWorker) {
  const port = parentPort;
  port.on('message', (req: BotRequest) => port.postMessage(runRequest(req)));
}
