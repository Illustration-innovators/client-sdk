import type { IllustrataCalculatorRuntime } from "../../../../../src/contract/index";
import type { MygaProductCode } from "../../../contracts/myga";
import { Badge } from "../../shared/Badge";
import css from "./styles.css?inline";

export const CALCULATOR_CSS: string = css;

const FIRST: MygaProductCode = "MYGA5";

export default function Calculator({ runtime }: { runtime: IllustrataCalculatorRuntime }) {
  return (
    <section className="rounded-lg border p-4" data-first-code={FIRST}>
      <h1>illustration <Badge>{runtime.products.length} products</Badge></h1>
    </section>
  );
}
