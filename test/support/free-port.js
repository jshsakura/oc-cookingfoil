import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

// Below the range the system hands out itself (32768 and up on Linux, 49152 on macOS): a port from there may be
// given to another test's server too, between this answer and the first server's start seconds later.
const FIRST = 20_000;
const COUNT = 10_000;
const TRIES = 200;

const canListen = (port) => new Promise((resolve) => {
  const probe = net.createServer();
  probe.once("error", () => resolve(false));
  probe.listen(port, () => probe.close(() => resolve(true)));
});

/** Whether this call is the first of the run to take `port`: the test files of one run share a temp folder. */
function claim(port) {
  const dir = path.join(os.tmpdir(), "test-ports");
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(path.join(dir, String(port)), "", { flag: "wx" });
    return true;
  } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  }
}

/** A port nothing listens on and no other test file of this run was given. */
export async function freePort() {
  for (let i = 0; i < TRIES; i++) {
    const port = FIRST + Math.floor(Math.random() * COUNT);
    if (claim(port) && (await canListen(port))) return port;
  }
  throw new Error("no free port for a test server");
}
