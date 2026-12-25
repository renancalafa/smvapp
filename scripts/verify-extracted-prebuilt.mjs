import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

assert.equal(process.versions.node.split(".")[0], "24");
assert.deepEqual(readdirSync("/sys/class/net"), ["lo"], "Packaged code must run without network interfaces");
const output = ".vercel/output";
const functions = join("/artifact", output, "functions");
const configs = readdirSync(functions, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name === ".vc-config.json");
const cronRoute = ".next/server/app/api/cron/tick/route.js";
const prismaDirectory = /^\.next\/node_modules\/@prisma\/client-[a-f0-9]{16}$/;
const pgDirectory = /^\.next\/node_modules\/pg-[a-f0-9]{16}$/;
const verifiedKinds = new Set();
for (const entry of configs) {
  const fn = relative(functions, entry.parentPath);
  const original = JSON.parse(readFileSync(join("/original", output, "functions", fn, entry.name), "utf8"));
  const extracted = JSON.parse(readFileSync(join(entry.parentPath, entry.name), "utf8"));
  const originalMap = original.filePathMap ?? {};
  const finalMap = extracted.filePathMap ?? {};
  const prisma = Object.keys(originalMap).find((name) => prismaDirectory.test(name));
  const pg = Object.keys(originalMap).find((name) => pgDirectory.test(name));
  if (!prisma || !pg) continue;
  const route = Object.keys(finalMap).find((name) => name === cronRoute) ??
    Object.keys(finalMap).find((name) => name === ".next/server/app/(app)/page.js" ||
      name.startsWith(".next/server/app/(app)/stats/") && name.endsWith("/page.js"));
  if (!route) continue;
  const kind = route === cronRoute ? "route handler" : "SSR page";
  if (verifiedKinds.has(kind)) continue;

  const mount = mkdtempSync("/tmp/smv-final-function-");
  cpSync(entry.parentPath, mount, { recursive: true });
  for (const [target, source] of Object.entries(finalMap)) {
    const destination = join(mount, target);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join("/artifact", source), destination);
  }
  for (const name of [prisma, pg]) {
    assert(statSync(join("/original", originalMap[name])).isDirectory(), "Expected a mapped package directory");
    assert(!Object.hasOwn(originalMap, name + "/package.json"), "Expected package metadata supplied by directory expansion");
    assert(finalMap[name + "/package.json"], "Extracted map lost package metadata");
    assert.deepEqual(readFileSync(join(mount, name, "package.json")),
      readFileSync(join("/original", originalMap[name], "package.json")));
  }

  const check = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { createRequire } from "node:module";
    import { join } from "node:path";
    import { pathToFileURL } from "node:url";
    import net from "node:net";
    const [root, route, prisma, pg] = process.argv.slice(1);
    net.Socket.prototype.connect = () => { throw Error("Network access forbidden in function probe"); };
    const load = createRequire(join(root, ".next/server/chunks/[turbopack]_runtime.js"));
    const prismaRuntime = load.resolve(prisma + "/runtime/client");
    const pgEntry = load.resolve(pg);
    assert(prismaRuntime.startsWith(root + "/") && pgEntry.startsWith(root + "/"));
    assert.equal(typeof load(prismaRuntime).getPrismaClient, "function");
    assert.equal(typeof (await import(pathToFileURL(pgEntry))).default.Pool, "function");
    const { routeModule } = load(join(root, route));
    if (route.endsWith("/route.js")) {
      await routeModule.ensureUserland();
      assert.equal(typeof routeModule.userland.GET, "function");
    } else {
      async function loadPageModules([, segments, modules]) {
        for (const name of ["layout", "page"]) {
          if (modules[name]) await modules[name][0]();
        }
        for (const child of Object.values(segments)) await loadPageModules(child);
      }
      await loadPageModules(routeModule.userland.loaderTree);
    }
    assert(globalThis.prisma && globalThis.pgPool, "Compiled function did not initialize Prisma with its pg adapter");
    assert.equal(globalThis.pgPool.totalCount, 0);
    await globalThis.pgPool.end();
  `, mount, route, prisma.split("/node_modules/").at(-1), pg.split("/node_modules/").at(-1)], {
    cwd: mount, env: { NODE_ENV: "production", DATABASE_URL: "postgresql://ci:ci@127.0.0.1:1/pelada_dev" },
    encoding: "utf8", timeout: 20000,
  });
  assert.equal(check.status, 0, check.stderr || check.error?.message || "Packaged function did not load");
  verifiedKinds.add(kind);
  console.log(`${kind}: original directory-only maps expanded, hashed Prisma and pg loaded, adapter initialized offline.`);
}
assert.deepEqual([...verifiedKinds].sort(), ["SSR page", "route handler"]);
