// A product-backed UI that imports the SDK's product helpers, as client
// repositories do (they import "@illustrata/client-sdk/products"; the fixture
// uses a relative path so tests run against the source). Its release ID is
// pinned against SDK 0.6.0: new exports of the products module must not
// change what a UI that uses only the existing ones bundles.
import { createElement } from "react";
import { parseProducts, resolveProductModule } from "../../../src/products/index";
import type { IllustrataCalculatorRuntime } from "../../../src/contract/index";

export const CALCULATOR_CSS = ".products-fixture { display: block; }";

const MODULES = [{ key: "myga", supportedKinds: ["myga"] as const }, { key: "fia", supportedKinds: ["fia-accum", "fia-bonus"] as const }];

export function Calculator({ runtime }: { runtime: IllustrataCalculatorRuntime }) {
  return createElement(
    "ul",
    { className: "products-fixture" },
    parseProducts(runtime.products).map((parsed) => {
      if (!parsed.ok) return createElement("li", { key: parsed.slug }, parsed.reason);
      const resolution = resolveProductModule(parsed.product, MODULES);
      return createElement("li", { key: parsed.product.slug }, `${parsed.product.name}: ${resolution.ok ? resolution.module.key : resolution.reason}`);
    }),
  );
}
