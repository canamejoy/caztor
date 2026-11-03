// The server for e2e/collaborators.mjs: exposed on loopback under the public name `localhost:<port>`, with its own
// throwaway configuration folder, so the real users store is never touched and nothing leaves the machine.
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeFileSystem } from "@caztor/adapters-local";
import { nodeListen } from "../apps/server-local/src/node-listen.ts";
import { startServer } from "../apps/server-local/src/server.ts";

const projectDir = resolve(process.argv[2] ?? ".");
const port = await new Promise<number>((done, fail) => {
  const probe = createServer();
  probe.once("error", fail);
  probe.listen(0, "127.0.0.1", () => {
    const { port: free } = probe.address() as { port: number };
    probe.close(() => done(free));
  });
});
const configHome = mkdtempSync(join(tmpdir(), "caztor-e2e-config-"));
const server = await startServer({
  projectDir,
  webRoot: fileURLToPath(new URL("../apps/web/dist", import.meta.url)),
  env: { ...process.env, XDG_CONFIG_HOME: configHome },
  fs: nodeFileSystem,
  listen: nodeListen,
  startPort: port,
  publicNames: [`localhost:${port}`],
});
if (server.port !== port) throw new Error("The chosen port was taken before the server bound it.");
console.log(`Host link ${server.hostLink} config ${configHome}`);
console.log(`Caztor is running at ${server.url} for ${server.root}`);
const stop = () => void server.close().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
