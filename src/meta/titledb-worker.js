/**
 * Runs the heavy titledb work (parsing region files of 50 to 200 MB) in a thread of its own: the server keeps
 * answering meanwhile, and the memory it took goes back to the system when the thread ends. Small files are
 * worked on in place, where a thread would cost more than it saves. This file is also the thread's entry point.
 */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { acceptRegion } from "./titledb-accept.js";
import { writeMerged } from "./titledb-merged.js";

const TASKS = { acceptRegion, writeMerged };
const SELF = fileURLToPath(import.meta.url);
export const THREAD_FROM_BYTES = 8 * 1024 * 1024;

/** The result of TASKS[name](input), from a thread when `bytes` of files are to be read. */
export function heavy(name, input, bytes, { threadFrom = THREAD_FROM_BYTES } = {}) {
  if (bytes < threadFrom) return TASKS[name](input);
  return new Promise((resolve, reject) => {
    const worker = new Worker(SELF, { workerData: { titledbTask: name, input } });
    worker.once("message", ({ result, error }) => (error === undefined ? resolve(result) : reject(new Error(error))));
    worker.once("error", reject);
    // After a message or an error this settles nothing any more.
    worker.once("exit", (code) => reject(new Error(`the ${name} thread ended with ${code}`)));
  });
}

if (!isMainThread && workerData?.titledbTask) {
  TASKS[workerData.titledbTask](workerData.input).then(
    (result) => parentPort.postMessage({ result }),
    (err) => parentPort.postMessage({ error: err.message }),
  );
}
