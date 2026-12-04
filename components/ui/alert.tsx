import { cn } from "@/lib/utils";

export function Alert({ className, variant = "default", ...props }: React.HTMLAttributes<HTMLDivElement> & { variant?: "default" | "destructive" }) {
  const destructive = variant === "destructive";
  return <div role={destructive ? "alert" : undefined} className={cn("rounded-xl border border-border bg-white p-4 text-sm shadow-sm", destructive && "border-red-200 bg-red-50", className)} {...props} />;
}
export function AlertTitle({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) { return <p className={cn("font-extrabold", className)} {...props} />; }
export function AlertDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) { return <p className={cn("mt-1 leading-6 text-muted-foreground", className)} {...props} />; }
