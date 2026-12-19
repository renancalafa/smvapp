const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const output = ".vercel/output";
const config = JSON.parse(fs.readFileSync(path.join(output, "config.json")));
assert.equal(config.version, 3);
assert.equal(config.crons?.length ?? 0, 0);
const functions = path.join(output, "functions");
const outputRoot = fs.realpathSync(output);
const seenDirectories = new Set();
function listFiles(directory) {
  const real = fs.realpathSync(directory);
  assert(real.startsWith(outputRoot + path.sep), "Function content escapes build output");
  if (seenDirectories.has(real)) return [];
  seenDirectories.add(real);
  return fs.readdirSync(real).flatMap((name) => {
    const file = path.join(real, name);
    const target = fs.realpathSync(file);
    assert(target.startsWith(outputRoot + path.sep), "Function content escapes build output");
    return fs.statSync(target).isDirectory() ? listFiles(target) : [target];
  });
}
const entries = listFiles(functions);
const configs = entries.filter((file) => path.basename(file) === ".vc-config.json");
assert(configs.length > 0, "Expected server functions");
const staticRoot = path.join(output, "static");
for (const file of ["sw.js", "offline.html"]) {
  assert(fs.statSync(path.join(staticRoot, file)).isFile(), `Missing static asset ${file}`);
}
assert(fs.readdirSync(path.join(staticRoot, "_next", "static")).length > 0, "Missing Next.js assets");
const { spawnSync } = require("node:child_process");
const { tmpdir } = require("node:os");
const root = fs.realpathSync(".");
function containedPath(directory, relativePath) {
  assert.equal(typeof relativePath, "string");
  assert(!path.isAbsolute(relativePath), "Unexpected absolute package path");
  const resolved = fs.realpathSync(path.resolve(directory, relativePath));
  assert(resolved.startsWith(directory + path.sep), "Package path escapes its root");
  return resolved;
}
function containedFile(directory, relativePath) {
  const resolved = containedPath(directory, relativePath);
  assert(fs.statSync(resolved).isFile(), "Mapped dependency must be a file");
  return resolved;
}
const traceFiles = fs.readdirSync(".next/server", { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".nft.json"));
const adapterTraces = traceFiles.filter((entry) => {
  const trace = JSON.parse(fs.readFileSync(path.join(entry.parentPath, entry.name)));
  return trace.files.some((file) => file.includes("node_modules/@prisma/adapter-pg/"));
});
console.log(`Dependency traces: ${adapterTraces.length} of ${traceFiles.length} include @prisma/adapter-pg.`);
const adapterPath = /(?:^|\/)node_modules\/@prisma\/adapter-pg\//;
const pgPath = /(?:^|\/)node_modules\/pg\//;
const mapped = configs.map((file) => {
  const data = JSON.parse(fs.readFileSync(file));
  return { directory: path.dirname(file), files: Object.entries(data.filePathMap ?? {}) };
});
const clientPath = /@prisma[\\/]client[\\/]runtime|generated[\\/]prisma/;
const packagedClient = mapped.flatMap(({ files }) => files)
  .find(([name]) => clientPath.test(name));
const inlineClient = entries.some((file) => clientPath.test(file) ||
  (/\.(?:js|cjs|mjs|json)$/.test(file) &&
    /PrismaClientKnownRequestError/.test(fs.readFileSync(file, "utf8"))));
assert(packagedClient || inlineClient, "Missing Prisma Client packaging evidence");
if (packagedClient) containedFile(root, packagedClient[1]);
const adapterFunctions = mapped.filter(({ files }) => files.some(([name]) => adapterPath.test(name)));
// Turbopack can inline dependencies into server chunks. Inspect the bytes
// referenced by function maps, not just files physically inside .func.
const inspectedChunks = new Map();
const bundledFunctions = mapped.flatMap(({ directory, files }) => {
  const chunks = files.filter(([name]) => /\.(?:js|cjs|mjs)$/.test(name)).map(([name, source]) => {
    const file = containedFile(root, source);
    if (!inspectedChunks.has(file)) {
      const code = fs.readFileSync(file, "utf8");
      inspectedChunks.set(file, {
        // Prisma Client itself contains an adapter usage example. Match
        // implementation strings from the locked PostgreSQL driver.
        adapter: code.includes("@prisma/adapter-pg") &&
          code.includes("Error in performIO: %O") && code.includes("ROLLBACK TO SAVEPOINT"),
        pgClient: code.includes("Connection terminated unexpectedly"),
        pgPool: code.includes("Cannot use a pool after calling end on the pool"),
      });
    }
    return { name, ...inspectedChunks.get(file) };
  });
  const adapter = chunks.find((chunk) => chunk.adapter);
  return adapter ? [{ directory, files, chunks, adapter }] : [];
});
assert(adapterFunctions.length || bundledFunctions.length,
  "No function packages adapter files or a compiled PostgreSQL adapter");
for (const { directory, files, chunks, adapter } of bundledFunctions) {
  const externalPg = files.filter(([name]) => pgPath.test(name));
  if (externalPg.length) {
    for (const [, source] of externalPg) containedFile(root, source);
    assert(externalPg.some(([name]) => /\/lib\/index\.js$/.test(name)), "Mapped pg is missing its entry point");
  } else {
    assert(chunks.some((chunk) => chunk.pgClient) && chunks.some((chunk) => chunk.pgPool),
      "Compiled adapter function has no packaged pg client and pool");
  }
  console.log(`Packaged adapter in compiled chunk ${adapter.name} (${path.relative(outputRoot, directory)}); pg ${externalPg.length ? "mapped as external files" : "client and pool bundled"}.`);
}
const externalFunctions = [
  ...adapterFunctions.map((fn) => ({ ...fn, adapterExternal: true })),
  ...bundledFunctions.filter(({ files }) => files.some(([name]) => pgPath.test(name)))
    .map((fn) => ({ ...fn, adapterExternal: false })),
];
for (const { directory, files, adapterExternal } of externalFunctions) {
  assert(files.some(([name]) => pgPath.test(name)), "Adapter function does not map pg");
  const mount = fs.mkdtempSync(path.join(tmpdir(), "smv-function-proof-"));
  try {
    // Reconstruct the dependency files that this function will receive.
    // Do not let Node fall back to the build checkout's node_modules.
    for (const [name, source] of files) {
      if (!/(?:^|\/)node_modules\//.test(name)) continue;
      assert(!path.isAbsolute(name), "Unexpected absolute function path");
      const destination = path.resolve(mount, name);
      assert(destination.startsWith(mount + path.sep), "Function mount path escapes its root");
      const mappedSource = containedPath(root, source);
      const sourceType = fs.statSync(mappedSource);
      if (sourceType.isDirectory()) {
        fs.mkdirSync(destination, { recursive: true });
      } else {
        assert(sourceType.isFile(), "Mapped package entry must be a file or directory");
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(mappedSource, destination);
      }
    }
    const result = spawnSync(process.execPath, ["-e", `
      const assert = require("node:assert/strict");
      const { createRequire } = require("node:module");
      const { sep } = require("node:path");
      const root = process.cwd() + sep;
      require("node:net").Socket.prototype.connect = () => {
        throw Error("Network access is forbidden in the packaging probe");
      };
      const options = { connectionString: "postgresql://ci:ci@127.0.0.1:1/pelada_dev" };
      let load = require;
      if (process.argv[1] === "external-adapter") {
        const entry = require.resolve("@prisma/adapter-pg");
        assert(entry.startsWith(root), "Adapter resolved outside the function mount");
        load = createRequire(entry);
        const { PrismaPg } = require(entry);
        assert.equal(new PrismaPg(options).provider, "postgres");
      }
      assert(load.resolve("pg").startsWith(root), "pg resolved outside the function mount");
      const { Pool } = load("pg");
      const pool = new Pool(options);
      assert.equal(pool.totalCount, 0);
      pool.end().catch((error) => { throw error; });
    `, adapterExternal ? "external-adapter" : "bundled-adapter"], {
      cwd: mount, env: {}, encoding: "utf8", timeout: 10_000,
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message || "Adapter initialization failed");
    console.log(`Packaged pg initialized without connecting: ${path.relative(outputRoot, directory)}.`);
  } finally {
    fs.rmSync(mount, { recursive: true, force: true });
  }
}
console.log(`Output inspection: Build Output API v${config.version}; ${configs.length} function configs; Next.js static assets, sw.js and offline.html; Prisma Client and pg adapter; zero crons.`);
