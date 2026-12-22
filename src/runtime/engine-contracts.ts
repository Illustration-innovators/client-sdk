import { createElement, type ComponentType } from "react";
import { requestContractError } from "./request-contracts";

type ProductSupport = { definitionKey: string; requestVersions: string[]; responseVersions: string[] };
type Runtime = {
  products: Array<{ slug: string; requestContract?: unknown }>;
  calculate(slug: string, inputs: unknown, options?: { endpoint?: string; contract?: unknown }): Promise<unknown>;
};

// Mount inside requestContractCalculator so the existing request identity
// and query checks still run, including on legacy and rates calls.
export function requireEngineSupport(Calculator: ComponentType<any>, supported: ProductSupport[]) {
  const wrapped = new WeakMap<Runtime, Runtime>();
  return function CheckedCalculator(props: { runtime?: Runtime }) {
    const runtime = props.runtime;
    if (!runtime) return createElement(Calculator, props);
    let checked = wrapped.get(runtime);
    if (!checked) {
      checked = {
        ...runtime,
        async calculate(slug, inputs, options) {
          const advertised = runtime.products.find(p => p.slug === slug)?.requestContract;
          if (advertised != null && options?.endpoint?.trim().toLowerCase() !== "rates") {
            const { definitionKey, contractVersion } = advertised as Record<string, unknown>;
            const product = supported.find(p => p.definitionKey === definitionKey);
            // Today the engine versions request and response together.
            if (!options?.contract || !product || typeof contractVersion !== "string" ||
                !product.requestVersions.includes(contractVersion) || !product.responseVersions.includes(contractVersion)) {
              throw requestContractError(`This screen does not support the requested calculation for ${slug}. It was not sent.`);
            }
          }
          return runtime.calculate(slug, inputs, options);
        },
      };
      wrapped.set(runtime, checked);
    }
    return createElement(Calculator, { ...props, runtime: checked });
  };
}
