import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * M3 outlined text field: the label rests inside the field like a placeholder
 * and floats up to the top border (notch) when the field is focused or
 * filled — Google's outlined text-field pattern (48px dense height). Built on the Base UI
 * Input primitive and a plain `<label>`; controlled (`value`/`onChange`).
 */
export function TextField({
  label,
  id: idProp,
  value,
  onChange,
  onFocus,
  onBlur,
  isInvalid,
  describedById,
  /** Background under the floated label chip — the surrounding surface. */
  surfaceClass = "bg-popover",
  className,
  ...props
}: {
  label: string;
  id?: string;
  value: string;
  onChange: React.ChangeEventHandler<HTMLInputElement>;
  onFocus?: React.FocusEventHandler<HTMLInputElement>;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
  isInvalid?: boolean;
  /** Id of the element (e.g. `FieldError`) describing this field's error. */
  describedById?: string;
  surfaceClass?: string;
  className?: string;
} & Omit<
  React.ComponentProps<typeof Input>,
  | "value"
  | "onChange"
  | "onFocus"
  | "onBlur"
  | "id"
  | "className"
  | "children"
  | "aria-invalid"
  | "aria-describedby"
>) {
  const autoId = useId();
  const id = idProp ?? autoId;
  const [focused, setFocused] = useState(false);
  // Resting label = placeholder; floats on focus or when filled.
  const floated = focused || value.length > 0;

  return (
    <div className="relative">
      <Input
        id={id}
        value={value}
        onChange={onChange}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        aria-invalid={isInvalid || undefined}
        aria-describedby={describedById}
        className={cn(
          // 48px height; constant top padding reserves the floated-label
          // space so the text never jumps when the label animates.
          "h-12 rounded-lg border-input bg-transparent px-4 pt-2.5 pb-2",
          // The floating label is the only placeholder — the native one
          // never renders (nothing appears under the floated label).
          "placeholder:text-transparent",
          className,
        )}
        {...props}
      />
      <Label
        htmlFor={id}
        className={cn(
          // Named properties, not a blanket all-property transition: the only
          // things that change as the label floats are its color, its `top`
          // offset and its font size. `-translate-y-1/2` is constant (the label
          // is always centered on whatever `top` it currently has), so the list
          // is knowable statically. `top` and `font-size` DO trigger layout —
          // naming the properties bounds the work to three known ones instead of
          // every property on the element; it is not a claim that nothing here
          // relayouts. The cost is acceptable because the label is a single
          // absolutely-positioned leaf with `pointer-events-none` and no
          // dependents. The alternative (`translate` plus a fixed font size)
          // would change the M3 notch treatment.
          "pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 rounded px-1 text-sm leading-none font-normal text-muted-foreground transition-[color,top,font-size] duration-(--duration-press) ease-(--ease-out) select-none",
          // Floated: sits on the border as the field title (M3 label-small).
          floated && "top-0 text-xs",
          focused && "text-primary",
          isInvalid && "text-destructive",
          // Masks the border under the floated label (M3 notch).
          surfaceClass,
        )}
      >
        {label}
      </Label>
    </div>
  );
}
