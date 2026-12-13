// Builds the app into Vercel's Build Output API format (.vercel/output):
//   static/            the React app, served from Vercel's CDN
//   functions/api.func one Node function (the bundled Express API)
//   config.json        routing: /api/* -> function, other paths -> SPA
// Docs: https://vercel.com/docs/build-output-api
import { build } from "esbuild";
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const out = ".vercel/output";
const fn = `${out}/functions/api.func`;

rmSync(out, { recursive: true, force: true });

// 1. Client
execSync("npx vite build", { stdio: "inherit" });
cpSync("dist/client", `${out}/static`, { recursive: true });

// 2. API: one self-contained CommonJS file, so the function needs no node_modules.
mkdirSync(fn, { recursive: true });
await build({
  entryPoints: ["server/vercel.ts"],
  outfile: `${fn}/index.js`,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: true,
  logLevel: "warning",
  // The launcher expects the request handler as the module export.
  footer: { js: "module.exports = module.exports.default;" },
});
// The repo is "type": "module"; pin the bundle to CommonJS wherever it runs.
writeFileSync(`${fn}/package.json`, JSON.stringify({ type: "commonjs" }) + "\n");
writeFileSync(
  `${fn}/.vc-config.json`,
  JSON.stringify(
    { runtime: "nodejs22.x", handler: "index.js", launcherType: "Nodejs", shouldAddHelpers: false, shouldAddSourcemapSupport: true, maxDuration: 10 },
    null,
    2,
  ),
);

// 3. Routing
writeFileSync(
  `${out}/config.json`,
  JSON.stringify(
    {
      version: 3,
      routes: [
        { src: "^/api/(.*)$", dest: "/api?__path=$1" },
        { handle: "filesystem" },
        { src: "^/assets/(.*)$", status: 404 },
        { src: "^/(.*)$", dest: "/index.html" },
      ],
    },
    null,
    2,
  ),
);

console.log(`Vercel output written to ${out}`);
