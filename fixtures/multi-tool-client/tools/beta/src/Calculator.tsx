import type { IllustrataCalculatorRuntime } from "../../../../../src/contract/index";
import { Badge } from "../../../shared/Badge";
import css from "./styles.css?inline";

export const CALCULATOR_CSS: string = css;

export default function Calculator({ runtime }: { runtime: IllustrataCalculatorRuntime }) {
  return (
    <section className="grid gap-7 p-6">
      <p>Beta <Badge>{runtime.products.length} products</Badge></p>
    </section>
  );
}
