import type { ReactNode } from "react";

// Screen readers often skip text that arrives together with its live region,
// so the region stays mounted and only its contents change.
export function LiveRegion({
  role = "status",
  className,
  children,
}: {
  role?: "status" | "alert";
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div role={role} className={children ? className : "sr-only"}>
      {children}
    </div>
  );
}
