import type { CSSOptions, PluginOption } from "vite";

/**
 * Per-repository settings, in `illustrata.config.ts` at the repository root.
 * The release builder, the checks and (by convention) the repository's own
 * Vite configs all read this one file, so a style or build setting is written
 * once.
 */
export interface IllustrataConfig {
  /**
   * Vite plugins the UI needs to compile, such as `tailwindcss()`. Do not add
   * `@vitejs/plugin-react`; the builder adds it.
   */
  plugins?: PluginOption[];
  /** Vite CSS options, such as PostCSS plugins. */
  css?: CSSOptions;
  /** Module exporting `Calculator` and `CALCULATOR_CSS`. Default `src/index.ts`. */
  entry?: string;
  /**
   * Optional product query builder passed to the runtime: a module relative
   * to the repository root and the name of its export.
   */
  buildQuery?: { from: string; export: string };
  /**
   * Build the runtime that sends request contracts: a `calculate` call that
   * declares `{ contract }` (the product's own `requestContract`, for a
   * product that answers from its PDF product) gets
   * `?contract=<definitionKey>&contractVersion=<contractVersion>`, and a
   * declared contract the product does not have is rejected before sending.
   * A call that declares none is sent exactly as before. Set it when a
   * product module sends PDF products' requests; the platform refuses such a
   * call without the contract. Default `false`: `contract` is ignored and the
   * release is byte-for-byte what earlier SDK versions built (apart from the
   * version comment). Product-backed tools only. Read from the config the
   * build loads (a tool's own `illustrata.config.ts` wins over the root's).
   */
  requestContracts?: boolean;
  /** Plain product keys supported by this screen. Requires requestContracts. */
  engineContracts?: Array<{ definitionKey: string; requestVersions: string[]; responseVersions: string[] }>;
  checks?: IllustrataChecksConfig;
  /**
   * Where the repository keeps its tools, shared code and contracts. Only
   * read from the repository root's config. Leave it out for the usual
   * layouts (one tool at the root, or `tools/<tool>/` with `shared/`).
   */
  layout?: IllustrataLayoutConfig;
}

/**
 * Folder settings, relative to the repository root. Set them in a repository
 * that also holds other code, such as PDF products:
 * `{ toolsDir: "ui", sharedDir: "ui/shared", contractsDir: "contracts" }`.
 */
export interface IllustrataLayoutConfig {
  /**
   * Folder holding one folder per tool (`<toolsDir>/<tool>/` with its
   * `calculator.manifest.json`). Default: the repository root when it holds
   * a manifest, otherwise `tools`.
   */
  toolsDir?: string;
  /** Code shared by the tools; imports only itself (and `contractsDir`). Default `shared`. */
  sharedDir?: string;
  /**
   * Plain data and types the UI and the PDF products agree on. When set,
   * every zone of a tool and the shared folder may import it, and it may
   * import only itself. Default: none (imports from outside the tool and the
   * shared folder are refused).
   */
  contractsDir?: string;
}

export interface IllustrataChecksConfig {
  /** Import-boundary check. `false` turns it off. */
  boundaries?: false | { srcDir?: string };
  /** Product-removal check. */
  removal?: {
    /** Folder holding one subfolder per product module. Default `src/products`. */
    productsDir?: string;
    /** The registry file listing modules one per line. Default `src/products/registry.ts`. */
    registry?: string;
    /**
     * Type check run with the product removed. Default `npm run check-types`.
     * A repository that also holds PDF products uses its UI-only script, such
     * as `npm run ui:check-types`.
     */
    typecheckCommand?: string;
    /** Tests run with the product removed. Default `npm test`; for example `npm run ui:test`. */
    testCommand?: string;
    /**
     * Every command that must pass with the product removed, replacing the
     * whole default list (type check, boundaries, tests, release build) and
     * `typecheckCommand`/`testCommand`.
     */
    commands?: string[];
  };
  /** Release smoke test. */
  smoke?: {
    /** JSON file of host-shaped products to mount the release with. */
    products?: string;
  };
}

/** Identity helper that gives `illustrata.config.ts` type checking. */
export function defineIllustrataConfig(config: IllustrataConfig): IllustrataConfig {
  return config;
}
