import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  turbopack: { root: process.cwd() },
  experimental: { proxyTimeout: 180000 },
  outputFileTracingRoot: process.cwd(),
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  async rewrites() {
    // If an external API_URL is provided, proxy to it.
    if (process.env.API_URL) {
      return [{ source: '/api/:path*', destination: `${process.env.API_URL}/api/:path*` }];
    }
    // In local development, forward to the local Python FastAPI backend.
    if (!process.env.VERCEL) {
      return [{ source: '/api/:path*', destination: 'http://127.0.0.1:8000/api/:path*' }];
    }
    // On Vercel without an external API_URL, let Next.js Route Handlers in app/api/ handle requests.
    return [];
  },
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default config;
