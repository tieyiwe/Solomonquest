import * as React from "react";
import { Input } from "@/components/ui/input";
import { formatPhone } from "@/lib/phoneFormat";

type Props = Omit<React.ComponentProps<"input">, "type" | "onChange" | "value"> & {
  value: string | undefined;
  onChange: (value: string) => void;
};

/**
 * A phone field that adds the dashes between digit groups itself
 * (lib/phoneFormat.ts). While typing at the end it formats as you go; an edit
 * in the middle is left alone until the field loses focus, so the cursor
 * never jumps.
 */
export const PhoneInput = React.forwardRef<HTMLInputElement, Props>(({ value, onChange, onBlur, ...props }, ref) => (
  <Input
    {...props}
    ref={ref}
    type="tel"
    inputMode="tel"
    autoComplete={props.autoComplete ?? "tel"}
    value={value ?? ""}
    onChange={(e) => {
      const el = e.target;
      const atEnd = el.selectionStart === null || el.selectionStart === el.value.length;
      onChange(atEnd ? formatPhone(el.value) : el.value);
    }}
    onBlur={(e) => {
      const formatted = formatPhone(e.target.value);
      if (formatted !== e.target.value) onChange(formatted);
      onBlur?.(e);
    }}
  />
));
PhoneInput.displayName = "PhoneInput";
