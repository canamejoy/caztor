// Third-party notices for a bundle: each npm package whose code the bundle includes, with its version, its declared
// licence and the full text of its licence file. The server bundle (scripts/bundle-server.mjs) writes them beside
// apps/server-local/dist/main.mjs; the web app's come from Vite's `build.license` (apps/web/vite.config.ts), in the
// same format. PaperSmith ships both in its wheel.
//
// Run directly (`npm run notices`), it writes THIRD_PARTY_NOTICES.md at the repository root instead: a table of every
// npm package the workspaces depend on at run time, followed transitively, with its version, licence and home page.
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const LICENSE_FILE = [/^license/i, /^licence/i, /^copying/i];

/** The nearest folder above `file` holding a package.json with a name: the package the module belongs to. */
function packageOf(file, cache) {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    if (cache.has(dir)) return cache.get(dir);
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const data = JSON.parse(readFileSync(manifest, "utf-8"));
      // A nested package.json without a name (`{"type": "module"}` in a dist folder) is not the package.
      if (typeof data.name === "string") {
        const found = { dir, data };
        cache.set(dir, found);
        return found;
      }
    }
  }
  return undefined;
}

/** The packages under node_modules that `moduleIds` come from, sorted by name and version. */
export function collectNotices(moduleIds) {
  const cache = new Map();
  const notices = new Map();
  for (const id of moduleIds) {
    if (id.startsWith("\0") || !existsSync(id)) continue;
    // A workspace package is linked into node_modules; its real path is Caztor's own source, not a dependency.
    const file = realpathSync(id);
    if (!file.split(sep).includes("node_modules")) continue;
    const pkg = packageOf(file, cache);
    if (pkg === undefined) continue;
    const { name, version = "0.0.0", license } = pkg.data;
    const key = `${name}@${version}`;
    if (notices.has(key)) continue;
    const licenseFile = readdirSync(pkg.dir).find((entry) => LICENSE_FILE.some((re) => re.test(entry)));
    notices.set(key, {
      name,
      version,
      identifier: typeof license === "string" ? license.trim() : undefined,
      text: licenseFile === undefined ? undefined : readFileSync(join(pkg.dir, licenseFile), "utf-8").trim(),
    });
  }
  return [...notices.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, notice]) => notice);
}

/** The notices as Markdown: one section per package, its licence text below its name. */
export function noticesMarkdown(notices, what) {
  if (notices.length === 0) return `# Licenses\n\n${what} does not bundle any dependencies with licenses.\n`;
  let text = `# Licenses\n\n${what} bundles dependencies which contain the following licenses:\n`;
  for (const notice of notices) {
    text += `\n## ${notice.name} - ${notice.version}${notice.identifier ? ` (${notice.identifier})` : ""}\n`;
    text += notice.text ? `\n${notice.text}\n` : "\nNo license file is shipped with this package.\n";
  }
  return text;
}

/** Writes the notices for `moduleIds` to `file` and returns them. */
export function writeNotices(moduleIds, file, what) {
  const notices = collectNotices(moduleIds);
  writeFileSync(file, noticesMarkdown(notices, what));
  return notices;
}

/** The installed folder of `name` as seen from the package in `fromDir`: Node's lookup up the node_modules chain. */
function resolvePackageDir(name, fromDir) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === dirname(dir)) return undefined;
  }
}

/** A package's home page as a plain https URL: its `homepage`, else its repository. */
function homeOf(data) {
  if (typeof data.homepage === "string") return data.homepage;
  const repository = typeof data.repository === "string" ? data.repository : data.repository?.url;
  if (typeof repository !== "string") return `https://www.npmjs.com/package/${data.name}`;
  if (/^[\w.-]+\/[\w.-]+$/.test(repository)) return `https://github.com/${repository}`;
  return repository
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@/, "https://")
    .replace(/^github:/, "https://github.com/")
    .replace(/\.git$/, "");
}

/** Every npm package the workspaces in `root` need at run time (their `dependencies`, transitively), by name and version. */
export function collectRuntimePackages(root) {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
  const workspaceDirs = manifest.workspaces.flatMap((pattern) => {
    const parent = join(root, pattern.replace(/\/\*$/, ""));
    return readdirSync(parent).map((entry) => join(parent, entry)).filter((dir) => existsSync(join(dir, "package.json")));
  });
  const workspaceNames = new Set(workspaceDirs.map((dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf-8")).name));
  const found = new Map();
  const queue = workspaceDirs.map((dir) => ({ dir, data: JSON.parse(readFileSync(join(dir, "package.json"), "utf-8")) }));
  const seen = new Set();
  while (queue.length > 0) {
    const { dir, data } = queue.shift();
    for (const name of Object.keys(data.dependencies ?? {})) {
      if (workspaceNames.has(name)) continue;
      const depDir = resolvePackageDir(name, dir);
      // A dependency that is not installed would silently drop out of the list: stop instead.
      if (depDir === undefined) throw new Error(`${name}, a dependency of ${data.name}, is not installed; run npm ci first.`);
      if (seen.has(depDir)) continue;
      seen.add(depDir);
      const depData = JSON.parse(readFileSync(join(depDir, "package.json"), "utf-8"));
      const license = typeof depData.license === "string" ? depData.license : depData.license?.type ?? depData.licenses?.map((l) => l.type).join(" OR ");
      found.set(`${depData.name}@${depData.version}`, { name: depData.name, version: depData.version, license: license ?? "UNKNOWN", url: homeOf(depData) });
      queue.push({ dir: depDir, data: depData });
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** The repository-level notice: one table row per run-time package. */
export function runtimeNoticesMarkdown(packages) {
  let text = "# Third-party notices\n\n";
  text += "Caztor is licensed under the Apache License 2.0 (see `LICENSE` and `NOTICE.md`). At run time it uses the npm packages below, ";
  text += "each under its own licence. The list covers the `dependencies` of every workspace, followed transitively; development tools ";
  text += "(TypeScript, Vitest, Vite and the like) are not shipped and are not listed. Each build also writes its own ";
  text += "`THIRD_PARTY_NOTICES.md` with the full licence text of the code it bundles.\n\n";
  text += "Generated by `npm run notices` (`scripts/third-party-notices.mjs`); do not edit by hand.\n\n";
  text += "| Package | Version | Licence | Source |\n|---|---|---|---|\n";
  for (const pkg of packages) text += `| ${pkg.name} | ${pkg.version} | ${pkg.license} | ${pkg.url} |\n`;
  return text;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const packages = collectRuntimePackages(root);
  writeFileSync(join(root, "THIRD_PARTY_NOTICES.md"), runtimeNoticesMarkdown(packages));
  console.log(`THIRD_PARTY_NOTICES.md lists ${packages.length} run-time packages.`);
}
