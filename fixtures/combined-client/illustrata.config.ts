import tailwindcss from "@tailwindcss/vite";
import { shadowPropertyFallback } from "../../src/postcss/shadow-property-fallback";
import { defineIllustrataConfig } from "../../src/config";

// A client repository that holds its screens and its PDF products together:
// tools under ui/<tool>/, shared UI code in ui/shared/, plain-data contracts
// both sides agree on in contracts/, PDF products in pdf/ (not the SDK's
// business). A client repository imports these from
// "@illustrata/client-sdk/postcss" and "@illustrata/client-sdk/config"; the
// fixture uses relative paths so tests run against the source.
export default defineIllustrataConfig({
  plugins: [tailwindcss()],
  css: { postcss: { plugins: [shadowPropertyFallback()] } },
  layout: { toolsDir: "ui", sharedDir: "ui/shared", contractsDir: "contracts" },
  checks: { removal: { typecheckCommand: "npm run ui:check-types", testCommand: "npm run ui:test" } },
});
