// What Sunbird reads without running the plugin: build.mjs writes these fields as the `// @` banner.
export default {
  description: "Control Discord from a local MCP bridge",
  version: "0.2.0",
  author: "tester",
  permissions: ["http", "discord", "hooks"],
} satisfies Phoenix.Manifest;
