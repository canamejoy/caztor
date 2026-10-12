import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeFileSystem } from "@caztor/adapters-local";
import { parseProjectDir } from "./cli.ts";
import { nodeListen } from "./node-listen.ts";
import { startServer } from "./server.ts";

const args = parseProjectDir(process.argv);
if (!args.ok) {
  console.error(args.usage);
  process.exit(2);
}

try {
  const server = await startServer({
    // npm runs scripts from the repository root; INIT_CWD is where the user typed the command.
    projectDir: resolve(process.env["INIT_CWD"] ?? process.cwd(), args.projectDir),
    webRoot: fileURLToPath(new URL("../../web/dist", import.meta.url)),
    env: process.env,
    fs: nodeFileSystem,
    listen: nodeListen,
  });
  console.log(`Caztor is running at ${server.url} for ${server.root}`);
  const stop = () => void server.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
