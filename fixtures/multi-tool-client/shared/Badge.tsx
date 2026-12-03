import type { ReactNode } from "react";

// Shared by every tool. Its utility class appears nowhere else, so a tool's
// bundle only contains it when Tailwind scans shared/.
export function Badge({ children }: { children: ReactNode }) {
  return <span className="bg-shared-accent rounded px-2 text-white">{children}</span>;
}
