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
        "h-8 w-full min-w-0 rounded-2xl border border-transparent bg-input/50 px-2.5 py-1 text-base transition-[color,box-shadow] duration-200 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className,
      )}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      {...props}
    />
  );
}

export { NativeSelect };
