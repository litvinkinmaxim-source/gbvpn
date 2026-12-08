/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ['@gbvpn/shared'],
  output: 'standalone',
};

export default nextConfig;