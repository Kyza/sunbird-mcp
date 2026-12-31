// What Sunbird reads without running the plugin: build.mjs writes these fields as the `// @` banner.
export default {
  description: "Control Discord through Sunbird's plugin API from a local MCP server",
  version: "0.4.0",
  author: "sunbird-mcp",
  minSunbird: "2026.12.27",
  permissions: ["hooks", "files", "native"],
} satisfies Phoenix.Manifest;
