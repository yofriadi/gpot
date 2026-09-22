import * as React from "react";

import { useFieldContext } from "@/components/ui/field";
import { cn } from "@/lib/utils";

function NativeSelect({
  className,
  "aria-invalid": ariaInvalidProp,
  "aria-describedby": ariaDescribedByProp,
  ...props
}: React.ComponentProps<"select">) {
  // Prefer explicit props; fall back to the enclosing Field's error wiring.
  const field = useFieldContext();
  const ariaInvalid = ariaInvalidProp ?? (field.invalid || undefined);
  const ariaDescribedBy = ariaDescribedByProp ?? field.describedBy;

  return (
    <select
      data-slot="native-select"
      className={cn(
        // `[@media(pointer:coarse)]:text-base` is NOT redundant with the bare
        // `text-base`: `md:` is a width query, so an iPad-class coarse-pointer
        // device at ≥768px would otherwise render 14px selects and iOS would
        // zoom on focus. Tailwind emits the coarse-pointer rule after the `md:`
        // one, so it wins there. Zoom is never disabled instead.
        "h-8 w-full min-w-0 rounded-2xl border border-transparent bg-input/50 px-2.5 py-1 text-base transition-[color,box-shadow] duration-(--duration-ui) ease-(--ease-out) outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm [@media(pointer:coarse)]:text-base dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className,
      )}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      {...props}
    />
  );
}

export { NativeSelect };
