import type { CalculatorManifest, CalculatorProduct, IllustrataCalculatorRuntime } from "../contract/index.js";
import { requestContractOf } from "../products/index.js";

/**
 * Local development only. A runtime whose `calculate` goes through the dev
 * server bridge (`illustrataDevelopmentBridge`) to staging, falling back to a
 * preview runtime when no staging key is connected.
 *
 * Derived from the calculators repository (tooling/development/runtime.ts).
 */
export interface PreviewConnection {
  apiKey: string;
  environment: "staging" | "local";
}

export function parsePreviewProducts(value: string): CalculatorProduct[] {
  const products: unknown = JSON.parse(value);
  if (!Array.isArray(products) || products.length === 0) throw new Error("Provide at least one product.");
  const slugs = new Set<string>();
  const ids = new Set<string>();
  for (const product of products) {
    if (!product || typeof product.slug !== "string" || !/^[a-zA-Z0-9_-]+$/.test(product.slug) ||
        typeof product.name !== "string" || !product.name.trim() || slugs.has(product.slug) ||
        !(product.allowedStates === null || (Array.isArray(product.allowedStates) && product.allowedStates.every((s: unknown) => typeof s === "string" && /^[A-Z]{2}$/.test(s)))) ||
        !Array.isArray(product.variants)) throw new Error("Products need unique slugs, names, allowedStates (null or state codes), and variants.");
    if (product.requestContract !== undefined && !requestContractOf(product)) {
      throw new Error("A requestContract needs a definitionKey and a contractVersion (non-empty strings), or leave it out.");
    }
    slugs.add(product.slug);
    for (const variant of product.variants) {
      if (!variant || typeof variant.id !== "string" || !variant.id || ids.has(variant.id) ||
          typeof variant.kind !== "string" || !variant.kind || typeof variant.displayName !== "string" ||
          typeof variant.sparkProductCode !== "string" || !variant.sparkProductCode.trim()) {
        throw new Error("Variants need unique IDs, kind, displayName and the portal's sparkProductCode.");
      }
      ids.add(variant.id);
    }
  }
  return products as CalculatorProduct[];
}

export interface LiveRuntimeOptions {
  /**
   * The tool's `requestContracts` setting from `illustrata.config.ts`. With
   * it, the preview treats a call's declared `contract` as a release built
   * with the option does: it rejects a contract the product does not have
   * (`RequestContractError`, nothing sent) and adds `contract` and
   * `contractVersion` to the query. Without it, `contract` is ignored, as a
   * release without the option ignores it.
   */
  requestContracts?: boolean;
}

/** The checks a release built with `requestContracts` makes (src/runtime/request-contracts.ts). */
function declaredContract(products: readonly CalculatorProduct[], slug: string, options: Parameters<IllustrataCalculatorRuntime["calculate"]>[2]) {
  if (options?.contract === undefined || options.contract === null) return null;
  const declared = requestContractOf({ requestContract: options.contract });
  const fail = (message: string) => Object.assign(new Error(`${message} It was not sent.`), { name: "RequestContractError" });
  if (!declared) throw fail(`The call to ${slug} declares a contract that is not { definitionKey, contractVersion }.`);
  const describe = (c: { definitionKey: string; contractVersion: string }) => `${c.definitionKey} (contract version ${c.contractVersion})`;
  // Normalised as the platform does: trimmed, any case.
  if (typeof options.endpoint === "string" && options.endpoint.trim().toLowerCase() === "rates") throw fail(`The rates call to ${slug} (endpoint ${JSON.stringify(options.endpoint)}) declares contract ${describe(declared)}; rates calls take Spark's input names and never a contract.`);
  const own = requestContractOf(products.find((product) => product.slug === slug));
  if (!own) throw fail(`The call to ${slug} declares contract ${describe(declared)}, but the product has no requestContract: it answers from Spark, which needs Spark's input names.`);
  if (own.definitionKey !== declared.definitionKey || own.contractVersion !== declared.contractVersion) {
    throw fail(`The call to ${slug} declares contract ${describe(declared)}, but the product answers from ${describe(own)}.`);
  }
  return own;
}

export function createLiveRuntime(
  manifest: CalculatorManifest,
  getConnection: () => PreviewConnection | null,
  preview?: IllustrataCalculatorRuntime,
  getProducts?: () => CalculatorProduct[] | undefined,
  transport: typeof fetch = fetch,
  runtimeOptions: LiveRuntimeOptions = {},
): IllustrataCalculatorRuntime {
  const integration = manifest.integration;
  const fallback = integration.type === "illustrata-products"
    ? integration.productContractKeys.map((slug) => ({ slug, name: slug, allowedStates: null, variants: [] })) : [];
  const products = () => getProducts?.() ?? preview?.products ?? fallback;
  return {
    get products() { return products(); },
    workspace: preview?.workspace?.preview ? preview.workspace : undefined,
    launchContext: preview?.launchContext ?? null,
    async calculate<T>(slug: string, inputs: Record<string, unknown>, options?: Parameters<IllustrataCalculatorRuntime["calculate"]>[2]): Promise<T> {
      const contract = runtimeOptions.requestContracts === true ? declaredContract(products(), slug, options) : null;
      const connection = getConnection();
      if (!connection) {
        if (preview) return preview.calculate<T>(slug, inputs, options);
        throw new Error("Connect an Illustrata staging test key before calculating.");
      }
      const query = new URLSearchParams();
      if (options?.endpoint) query.set("endpoint", options.endpoint);
      // As the released runtime: "pdf" is sent as "both", so the answer is JSON with pdf.data.
      if (options?.format) query.set("format", options.format === "pdf" ? "both" : options.format);
      // As a release built with requestContracts: only a call that declares
      // its contract carries it. The API-key route the preview calls ignores
      // it; the screen routes refuse an engine call without it.
      if (contract) {
        query.set("contract", contract.definitionKey);
        query.set("contractVersion", contract.contractVersion);
      }
      const response = await transport(`/__illustrata/api/${encodeURIComponent(slug)}${query.size ? `?${query}` : ""}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-illustrata-test-key": connection.apiKey, "x-illustrata-environment": connection.environment },
        body: JSON.stringify(inputs),
        signal: options?.signal,
      });
      if (!(response.headers.get("content-type") ?? "").includes("application/json")) {
        throw Object.assign(
          new Error(`Illustrata returned a non-JSON response (${response.status}). Choose JSON or both in the product configuration.`),
          { status: response.status, code: null, rawBody: null, requestId: response.headers.get("x-request-id"), retryAfterSeconds: retryAfter(response) },
        );
      }
      const body = await response.json();
      if (!response.ok) {
        // status, code, rawBody, requestId and retryAfterSeconds let
        // describeCalculationError (@illustrata/client-sdk/calls) read it like a released runtime's error.
        throw Object.assign(new Error(body?.error?.message || body?.message || (typeof body?.error === "string" ? body.error : `Illustrata returned ${response.status}.`)), {
          status: response.status,
          code: typeof body?.code === "string" ? body.code : null,
          rawBody: body,
          requestId: response.headers.get("x-request-id") ?? (typeof body?.requestId === "string" ? body.requestId : null),
          retryAfterSeconds: retryAfter(response),
        });
      }
      return body as T;
    },
    reportError() { /* Do not log request data or credentials from development runs. */ },
  };
}

/** `Retry-After` in seconds (delta-seconds or an HTTP date), or null. */
function retryAfter(response: Response): number | null {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}
