import net from "node:net";

/**
 * A port nothing listens on, picked by the system. A port worked out from the process id falls in
 * a range other test files share, so two servers of one run (or of two checkouts) could meet on
 * one port: the later one failed to start and its test talked to the other test's server.
 */
export async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => (error ? reject(error) : resolve())));
  return port;
}
