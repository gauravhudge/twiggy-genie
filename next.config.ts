import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: false,
  serverExternalPackages: ["@modelcontextprotocol/sdk", "zod"],
};

export default nextConfig;
