import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * A plain `<label>`: pairing it with a control is `htmlFor` + `id`, which
 * needs no primitive. (Base UI's `Field.Label` exists for controls inside
 * `Field.Root`; this app wires labels through the local `Field` context
 * instead — see field.tsx.)
 */
function Label({ className, ...props }: React.ComponentProps<"label">) {
  return (
    <label
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-disabled:pointer-events-none group-data-disabled:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50 peer-data-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Label };
