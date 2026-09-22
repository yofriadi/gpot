import {
  Input as InputPrimitive,
  type InputProps as InputPrimitiveProps,
} from "@base-ui/react/input";

import { useFieldContext } from "@/components/ui/field";
import { cn } from "@/lib/utils";

function Input({
  className,
  type,
  "aria-invalid": ariaInvalidProp,
  "aria-describedby": ariaDescribedByProp,
  ...props
}: Omit<InputPrimitiveProps, "className"> & { className?: string }) {
  // Prefer explicit props; fall back to the enclosing Field's error wiring.
  const field = useFieldContext();
  const ariaInvalid = ariaInvalidProp ?? (field.invalid || undefined);
  const ariaDescribedBy = ariaDescribedByProp ?? field.describedBy;

  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        // `[@media(pointer:coarse)]:text-base` is NOT redundant with the bare
        // `text-base`: `md:` is a width query, so an iPad-class coarse-pointer
        // device at ≥768px would otherwise render 14px inputs and iOS would
        // zoom on focus. Tailwind emits the coarse-pointer rule after the `md:`
        // one, so it wins there. Zoom is never disabled instead.
        "h-8 w-full min-w-0 rounded-2xl border border-transparent bg-input/50 px-2.5 py-1 text-base transition-[color,box-shadow] duration-(--duration-ui) ease-(--ease-out) outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm [@media(pointer:coarse)]:text-base dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className,
      )}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      {...props}
    />
  );
}

export { Input };
