"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  return (
    <div className="page-container grid min-h-[60vh] place-items-center text-center" role="alert">
      <div className="max-w-md">
        <span className="mx-auto grid size-12 place-items-center rounded-xl bg-red-50 text-red-700"><TriangleAlert size={23} /></span>
        <h1 ref={headingRef} tabIndex={-1} className="mt-4 font-display text-3xl font-semibold">Something went wrong</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">This page couldn’t load. Try again, or head back home.</p>
        <div className="mt-6 flex justify-center gap-3">
          <Button onClick={reset}>Try again</Button>
          <Button asChild variant="secondary"><Link href="/app">Go home</Link></Button>
        </div>
      </div>
    </div>
  );
}
