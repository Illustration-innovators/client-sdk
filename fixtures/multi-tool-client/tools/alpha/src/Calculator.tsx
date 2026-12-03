import type { IllustrataCalculatorRuntime } from "../../../../../src/contract/index";
import { Badge } from "../../../shared/Badge";
import css from "./styles.css?inline";

export const CALCULATOR_CSS: string = css;

export default function Calculator({ runtime }: { runtime: IllustrataCalculatorRuntime }) {
  return (
    <section className="rounded-lg border p-4">
      <h1>Alpha <Badge>shared</Badge></h1>
      <ul>
        {runtime.products.map((product) => (
          <li key={product.slug} data-product={product.slug}>{product.name}</li>
        ))}
      </ul>
    </section>
  );
}
