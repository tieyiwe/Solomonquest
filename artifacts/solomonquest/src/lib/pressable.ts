import type { KeyboardEvent } from "react";

/**
 * Something clickable that can't be a <button> (a card, a table cell, a drop
 * zone): reachable with Tab, pressed with Enter or Space, announced as what
 * it is. Spread it next to onClick; pass the same action.
 */
export function pressable(press: () => void, role: "button" | "checkbox" = "button") {
  return {
    role,
    tabIndex: 0,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      press();
    },
  };
}
