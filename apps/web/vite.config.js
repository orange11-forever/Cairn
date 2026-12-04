import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { join } from "node:path";

const WEB_ROOT = import.meta.dirname;
const REPOSITORY_ROOT = join(WEB_ROOT, "../..");

// Email proofs are fragment-only, but their document also forbids caching/referral.
export function registrationPagePrivacy() {
  function install(server) {
    server.middlewares.use((request, response, next) => {
      const path = (request.url ?? "").split("?")[0];
      if (
        path === "/register" ||
        path === "/register/verify" ||
        path === "/password/forgot" ||
        path === "/password/reset"
      ) {
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Referrer-Policy", "no-referrer");
      }
      next();
    });
  }
  return {
    name: "cairn-registration-page-privacy",
    configureServer: install,
    configurePreviewServer: install,
  };
}

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, REPOSITORY_ROOT, "");
  const apiProxyTarget = environment.CAIRN_API_PROXY_TARGET || process.env.CAIRN_API_PROXY_TARGET;
  return {
    plugins: [react(), registrationPagePrivacy()],
    root: WEB_ROOT,
    // 统一从仓库根目录读取 .env，与 API、Worker 和 Docker Compose 共享一份环境配置。
    envDir: REPOSITORY_ROOT,

    server: {
      port: 5500,
      // 端口被占时直接失败，避免静默漂移导致验证脚本连接空端口。
      strictPort: true,
      // OAuth callbacks share the APP_URL origin and must reach the API server.
      proxy: apiProxyTarget ? { "/api": { target: apiProxyTarget, changeOrigin: false } } : undefined,
    },

    build: {
      outDir: "dist",
      // 不发布完整前端源码的 source map；生产诊断使用服务端 traceId 和版本号。
      sourcemap: false,
      rollupOptions: {
        output: {
          // React、路由与数据层很少升级：单独成块，应用代码发版时浏览器缓存仍然命中。
          manualChunks: {
            vendor: [
              "react",
              "react/jsx-runtime",
              "react-dom",
              "react-dom/client",
              "react-router-dom",
              "@tanstack/react-query",
            ],
          },
        },
      },
    },
  };
});
