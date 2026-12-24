import { execSync } from "node:child_process";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import { createHash } from "crypto";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";

/**
 * Content-Security-Policy for the built app (a <meta> tag: the static host
 * sends no headers of its own). Only production builds get it: the dev
 * server injects inline scripts of its own. It allows exactly what the app
 * uses: its own scripts plus the hash of the inline theme script in
 * index.html, the Supabase project (REST, storage, realtime websocket),
 * Google Fonts, Jitsi, YouTube (privacy-enhanced youtube-nocookie) and
 * Google Drive (file preview) frames, and images or videos from any
 * https address (school logos, avatars and lesson media live anywhere).
 * frame-ancestors can't be set from a meta tag and the static host sends no
 * headers, so production builds also get FRAME_GUARD: a page framed by
 * another site (clickjacking: a hidden "Delete" or "Approve" button under
 * the attacker's own page) hides itself. Same-site framing is unaffected.
 * Set `frame-ancestors 'self'` as a real header too if the host ever
 * supports headers.
 */
const FRAME_GUARD = `(function () {
        // Clickjacking guard (see vite.config.ts): hide the app inside another site's frame.
        if (window.self === window.top) return;
        try {
          if (window.top.location.origin === window.location.origin) return;
        } catch (e) {}
        document.documentElement.style.display = "none";
      })();`;

function contentSecurityPolicy(): Plugin {
  let env: Record<string, string> = {};
  return {
    name: "sq-content-security-policy",
    apply: "build",
    configResolved(config) {
      env = config.env as Record<string, string>;
    },
    transformIndexHtml: {
      order: "post",
      handler(source) {
        // The guard goes first in <head>, so it runs before anything else.
        const html = source.replace(/(<meta charset[^>]*>)/i, `$1\n    <script>${FRAME_GUARD}</script>`);
        const inlineHashes = Array.from(html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g))
          .map((m) => m[1])
          .filter((code) => code.trim())
          .map((code) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`);
        let supabase = "https://*.supabase.co wss://*.supabase.co";
        try {
          const u = new URL(env.VITE_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? "");
          if (u.protocol === "https:" || u.protocol === "http:") {
            supabase = `${u.origin} ${u.protocol === "https:" ? "wss" : "ws"}://${u.host}`;
          }
        } catch {
          /* no project URL at build time: allow any Supabase project */
        }
        const csp = [
          "default-src 'self'",
          `script-src 'self' ${inlineHashes.join(" ")}`.trim(),
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' data: https://fonts.gstatic.com",
          "img-src 'self' data: blob: https:",
          "media-src 'self' blob: https:",
          `connect-src 'self' ${supabase}`,
          "frame-src https://meet.jit.si https://www.youtube-nocookie.com https://drive.google.com",
          "worker-src 'self' blob:",
          "manifest-src 'self'",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join("; ");
        const tag = `<meta http-equiv="Content-Security-Policy" content="${csp}" />`;
        // After <meta charset> (which must come first), before any script.
        return /<meta charset[^>]*>/i.test(html)
          ? html.replace(/(<meta charset[^>]*>)/i, `$1\n    ${tag}`)
          : html.replace(/<head>/i, `<head>\n    ${tag}`);
      },
    },
  };
}

const rawPort = process.env.PORT ?? "3000";
const port = Number(rawPort);
const basePath = process.env.BASE_PATH ?? "/";

function buildCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The screen recorder of help sessions (rrweb) carries a small worker as text,
 * ending in a comment that points at a source map it doesn't ship. Drop the
 * comment, so browsers don't ask us for a file that doesn't exist.
 */
function dropLibraryMapComments() {
  return {
    name: "drop-library-map-comments",
    apply: "build" as const,
    transform(code: string, id: string) {
      if (!/[\\/]@rrweb[\\/]/.test(id)) return null;
      return { code: code.replace(/\/\/# sourceMappingURL=[\w.-]+\.map/g, ""), map: null };
    },
  };
}

export default defineConfig({
  base: basePath,
  // Shown in the super admin console so a stale deploy is easy to spot.
  define: {
    __SQ_BUILD_COMMIT__: JSON.stringify(buildCommit()),
    __SQ_BUILT_AT__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [
    react(),
    tailwindcss(),
    contentSecurityPolicy(),
    dropLibraryMapComments(),
    runtimeErrorOverlay(),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, ".."),
            }),
          ),
          await import("@replit/vite-plugin-dev-banner").then((m) =>
            m.devBanner(),
          ),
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
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        // Long-lived vendor chunks: their hashes only change when the
        // dependency is upgraded, so returning users keep them cached across
        // app deploys. (The old object form left 'vendor-react' as an empty
        // 1-byte chunk and react-dom inside the app's index chunk, which is
        // re-downloaded on every deploy.)
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "vendor-react";
          if (/[\\/]node_modules[\\/]@radix-ui[\\/]react-(dialog|tabs|switch)[\\/]/.test(id)) return "vendor-ui";
          if (/[\\/]node_modules[\\/]@tanstack[\\/](react-query|query-core)[\\/]/.test(id)) return "vendor-query";
          if (/[\\/]node_modules[\\/]@supabase[\\/]/.test(id)) return "vendor-supabase";
          return undefined;
        },
      },
    },
  },
  optimizeDeps: {
    include: ['react', 'react-dom'],
  },
  server: {
    port,
    strictPort: true,
    host: "0.0.0.0",
    allowedHosts: true,
    fs: {
      strict: true,
    },
    proxy: {
      "/api": {
        target: `http://localhost:${process.env.API_PORT ?? 5000}`,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
