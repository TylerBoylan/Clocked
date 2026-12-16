import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  async rewrites() {
    return [{ source: "/audits/:path*", destination: "/api/audits/:path*" }];
  },
};

export default nextConfig;
