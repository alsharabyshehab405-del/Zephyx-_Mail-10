import path from "path";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { cartographer } from "@replit/vite-plugin-cartographer";
import { devBanner } from "@replit/vite-plugin-dev-banner";

const rawPort = process.env.PORT ?? "5173";
const port = Number(rawPort);

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH ?? "/";

export default defineConfig({
  base: basePath,

  plugins: [
    {
      name: "version-shell-cache",
      apply: "build",
      async writeBundle(options, bundle) {
        const workerPath = path.resolve(options.dir!, "sw.js");
        const source = await readFile(workerPath, "utf8");
        const hash = createHash("sha256");
        for (const name of Object.keys(bundle).sort()) {
          const output = bundle[name];
          const bytes = output.type === "chunk" ? output.code : output.source;
          hash.update(name).update("\0");
          hash.update(createHash("sha256").update(bytes).digest());
        }
        // Include public shell files and the worker source, not just Rollup chunks.
        for (const name of ["manifest.webmanifest", "favicon.svg", "brand-mark.svg", "sw.js"]) {
          hash.update(name).update(createHash("sha256").update(await readFile(path.resolve(options.dir!, name))).digest());
        }
        await writeFile(workerPath, source.replace("__BUILD_CACHE_VERSION__", hash.digest("hex")));
      },
    },
    react(),
    tailwindcss(),
    runtimeErrorOverlay(),

    ...(process.env.NODE_ENV !== "production" && process.env.REPL_ID !== undefined
      ? [
          cartographer({
            root: path.resolve(import.meta.dirname, ".."),
          }),
          devBanner(),
        ]
      : []),
  ],

  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),

      "@assets": path.resolve(import.meta.dirname, "..", "..", "attached_assets"),
    },

    dedupe: ["react", "react-dom"],
  },

  root: path.resolve(import.meta.dirname),

  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },

  server: {
    port,
    strictPort: true,
    host: "0.0.0.0",
    allowedHosts: true,

    proxy: {
      "/api": {
        target: process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000",
        changeOrigin: true,
        secure: false,
      },
    },

    fs: {
      strict: true,
    },
  },

  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
