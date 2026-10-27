import type { NextConfig } from 'next';

const config: NextConfig = {
  async rewrites() {
    if (process.env.API_URL) {
      return [{ source: '/api/:path*', destination: `${process.env.API_URL}/api/:path*` }];
    }
    if (!process.env.VERCEL) {
      return [{ source: '/api/:path*', destination: 'http://127.0.0.1:8000/api/:path*' }];
    }
    return [];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default config;
