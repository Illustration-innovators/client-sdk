import type { ReactNode } from "react";
import { MYGA_PRODUCT_CODES } from "../../contracts/myga";

// Shared by the tools; it may import contracts/. Its utility class appears
// nowhere else, so a tool's bundle only contains it when Tailwind scans
// ui/shared/.
export function Badge({ children }: { children: ReactNode }) {
  return <span className="bg-shared-accent rounded px-2 text-white" title={MYGA_PRODUCT_CODES.join(", ")}>{children}</span>;
}
