import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: 'export',
  // Stop `next dev` from writing AGENTS.md into the repository
  agentRules: false,
  experimental: { agentUpgrade: false },
  images: {
    unoptimized: true
  }
};

export default nextConfig;
