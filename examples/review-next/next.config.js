/** @type {import('next').NextConfig} */
module.exports = {
  output: 'standalone',
  outputFileTracingRoot: __dirname,
  turbopack: { root: __dirname },
  distDir: 'build',
  generateBuildId: async () => 'potty-next-pages-v1',
  compress: false,
  poweredByHeader: false,
  images: { unoptimized: true },
  experimental: { cpus: 1, webpackBuildWorker: false },
}
