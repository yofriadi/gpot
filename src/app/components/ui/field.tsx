import * as React from "react";

import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

/**
 * Field wires its control to the field error: the error id flows to the control
 * via context, so `Input`/`NativeSelect`/`Checkbox` inside a Field carry
 * `aria-invalid` and `aria-describedby` pointing at the error element. If the
 * control lives outside a Field (e.g. LoginPage/DashboardPage inputs), pass
 * `aria-invalid`/`aria-describedby` on it directly — the props win over context.
 */
const FieldContext = React.createContext<{
  describedBy?: string;
  invalid?: boolean;
}>({});

function Field({
  className,
  describedById,
  invalid,
  ...props
}: React.ComponentProps<"div"> & {
  /** Id of the element (e.g. `FieldError`) describing this field's error. */
  describedById?: string;
  /** Whether the field is currently in an error state. */
  invalid?: boolean;
}) {
  const ctx = React.useMemo(
    () => ({ describedBy: describedById, invalid }),
    [describedById, invalid],
  );
  return (
    <FieldContext.Provider value={ctx}>
      <div data-slot="field" className={cn("grid gap-2", className)} {...props} />
    </FieldContext.Provider>
  );
}

/** Read the enclosing Field's error wiring (undefined outside a Field). */
function useFieldContext() {
  return React.useContext(FieldContext);
}

function FieldError({ className, children, ...props }: React.ComponentProps<"p">) {
  if (!children) return null;

  return (
    <p
      data-slot="field-error"
      role="alert"
      className={cn("text-sm text-destructive", className)}
      {...props}
    >
      {children}
    </p>
  );
}

export { Field, FieldError, NativeSelect, useFieldContext };
