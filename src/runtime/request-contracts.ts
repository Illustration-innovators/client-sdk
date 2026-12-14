// Request contracts: what a release built with `requestContracts: true` in
// illustrata.config adds to the runtime. A product that answers from its PDF
// product carries `requestContract` in the tool's config. A call whose body is
// that PDF product's request declares it (`{ contract }`); the runtime then
// adds `?contract=<definitionKey>&contractVersion=<contractVersion>`, so the
// platform can refuse a call built for another contract or channel.
//
// The contract travels only with a call that declares it: a call that
// declares none is sent exactly as before, whatever the product. A declared
// contract that does not match the product's own (or a rates call, or a
// product with none) is rejected before anything is sent, because that body
// would otherwise reach Spark under the wrong names.
//
// The builder compiles this module only into a tool that opts in
// (lib/build.mjs), so every other release is byte-for-byte what it was. It
// wraps the unchanged runtime (mount-calculator.tsx, api/embed-client.ts)
// rather than replacing it: a call that declares no contract passes the
// template's own options object through untouched and leaves on the same
// transport, so its URL, body and headers are exactly as before.
import { createElement, type ComponentType } from "react";
import { buildCalculatorProductQuery, type CalculatorProductRequestOptions } from "./api/embed-client";

type QueryBuilder = (options: CalculatorProductRequestOptions) => URLSearchParams | string | undefined;

interface Contract {
  definitionKey: string;
  contractVersion: string;
}

type CallOptions = CalculatorProductRequestOptions & { contract?: unknown };

interface RuntimeLike {
  products: Array<{ slug: string; requestContract?: unknown }>;
  calculate<T>(slug: string, inputs: Record<string, unknown>, options?: CallOptions): Promise<T>;
}

/** Carries the checked contract from `calculate` to the query builder. A
 * symbol, so it cannot collide with an option a template or a custom query
 * builder uses. */
const CONTRACT = Symbol("illustrata.requestContract");

type MarkedOptions = CallOptions & { [CONTRACT]?: Contract };

/** The endpoint role that always stays on the product's own rates address. */
const RATES_ROLE = "rates";

/** Whether the call goes to rates, normalised as the platform does (trimmed, any case). */
function isRatesCall(options: CallOptions): boolean {
  return typeof options.endpoint === "string" && options.endpoint.trim().toLowerCase() === RATES_ROLE;
}

function readContract(value: unknown): Contract | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { definitionKey, contractVersion } = value as Record<string, unknown>;
  if (typeof definitionKey !== "string" || !definitionKey || typeof contractVersion !== "string" || !contractVersion) return null;
  return { definitionKey, contractVersion };
}

function describe(contract: Contract): string {
  return `${contract.definitionKey} (contract version ${contract.contractVersion})`;
}

/** A developer error: the call was not sent. */
export function requestContractError(message: string): Error {
  const error = new Error(message);
  error.name = "RequestContractError";
  return error;
}

/**
 * The contract to send with a call, null when the call declares none, or a
 * `RequestContractError` when the declared contract cannot be sent.
 */
export function contractForCall(
  products: RuntimeLike["products"],
  slug: string,
  options: CallOptions = {},
): Contract | null | Error {
  const declaredValue = options.contract;
  if (declaredValue === undefined || declaredValue === null) return null;
  const declared = readContract(declaredValue);
  if (!declared) {
    return requestContractError(`The call to ${slug} declares a contract that is not { definitionKey, contractVersion }; it was not sent.`);
  }
  if (isRatesCall(options)) {
    return requestContractError(`The rates call to ${slug} (endpoint ${JSON.stringify(options.endpoint)}) declares contract ${describe(declared)}; rates calls take Spark's input names and never a contract. It was not sent.`);
  }
  const own = readContract(products.find((product) => product.slug === slug)?.requestContract);
  if (!own) {
    return requestContractError(`The call to ${slug} declares contract ${describe(declared)}, but the product has no requestContract: it answers from Spark, which needs Spark's input names. It was not sent.`);
  }
  if (own.definitionKey !== declared.definitionKey || own.contractVersion !== declared.contractVersion) {
    return requestContractError(`The call to ${slug} declares contract ${describe(declared)}, but the product answers from ${describe(own)}. It was not sent.`);
  }
  return own;
}

/** Adds `contract` and `contractVersion` to the query the inner builder produced, after its parameters. */
export function withContractQuery(inner: QueryBuilder = buildCalculatorProductQuery): QueryBuilder {
  return (options) => {
    const query = inner(options);
    const contract = (options as MarkedOptions)[CONTRACT];
    if (!contract) return query;
    const params = new URLSearchParams(query ?? undefined);
    params.set("contract", contract.definitionKey);
    params.set("contractVersion", contract.contractVersion);
    return params;
  };
}

/** A runtime whose `calculate` checks and marks calls that declare a contract. */
export function withContractRuntime<R extends RuntimeLike>(runtime: R): R {
  return {
    ...runtime,
    calculate<T>(slug: string, inputs: Record<string, unknown>, options?: CallOptions): Promise<T> {
      const contract = contractForCall(runtime.products, slug, options);
      if (contract === null) return runtime.calculate<T>(slug, inputs, options);
      if (contract instanceof Error) return Promise.reject(contract);
      const marked: MarkedOptions = { ...options, [CONTRACT]: contract };
      return runtime.calculate<T>(slug, inputs, marked);
    },
  };
}

/**
 * The component and query builder the builder passes to `runCalculator` for a
 * tool with `requestContracts: true`. `buildQuery` is the tool's own
 * `buildQuery` hook when it has one.
 */
export function requestContractCalculator(
  Calculator: ComponentType<any>,
  buildQuery?: QueryBuilder,
): [ComponentType<any>, QueryBuilder] {
  const wrapped = new WeakMap<object, RuntimeLike>();
  function RequestContractCalculator(props: { runtime?: RuntimeLike; host?: Element }) {
    const { runtime } = props;
    if (!runtime) return createElement(Calculator, props);
    let contractRuntime = wrapped.get(runtime);
    if (!contractRuntime) {
      contractRuntime = withContractRuntime(runtime);
      wrapped.set(runtime, contractRuntime);
    }
    return createElement(Calculator, { ...props, runtime: contractRuntime });
  }
  return [RequestContractCalculator, withContractQuery(buildQuery)];
}
