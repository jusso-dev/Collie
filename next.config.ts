import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["node-cron"],
  experimental: {
    // Serves the open-tracking pixel from app/(tracking)/p/[...token]/route.go.
    goRoutes: true,
  },
};

export default nextConfig;
