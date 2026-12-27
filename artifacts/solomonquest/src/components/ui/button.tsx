import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// On a phone a long label (French, Portuguese and Spanish run a third longer,
// and people enlarge their text) wraps onto a second line, balanced, and the
// button grows with it: it is never cut and never pushes the page sideways.
// A fixed height (h-8, h-11) only holds from `sm` up; min-h-* keeps the tap
// size. In a table, which scrolls by itself, actions stay on one line.
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 text-center whitespace-nowrap max-sm:whitespace-normal max-sm:max-w-full max-sm:text-balance max-sm:break-words [td_&]:whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 max-sm:[&>svg[class*='mr-']]:mr-0" +
" hover-elevate active-elevate-2",
  {
    variants: {
      variant: {
        default:
           // @replit: no hover, and add primary border
           "bg-primary text-primary-foreground border border-primary-border",
        destructive:
          "bg-destructive text-destructive-foreground shadow-sm border-destructive-border",
        outline:
          // @replit Shows the background color of whatever card / sidebar / accent background it is inside of.
          // Inherits the current text color. Uses shadow-xs. no shadow on active
          // No hover state
          " border [border-color:var(--button-outline)] shadow-xs active:shadow-none ",
        secondary:
          // @replit border, no hover, no shadow, secondary border.
          "border bg-secondary text-secondary-foreground border border-secondary-border ",
        // @replit no hover, transparent border
        ghost: "border border-transparent",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        // @replit changed sizes
        default: "min-h-11 max-sm:h-auto sm:min-h-9 px-4 py-2",
        sm: "min-h-10 max-sm:h-auto sm:min-h-8 rounded-md px-3 max-sm:py-1.5 text-xs",
        lg: "min-h-11 max-sm:h-auto sm:min-h-10 rounded-md px-8 max-sm:px-5 max-sm:py-2",
        icon: "h-10 w-10 sm:h-9 sm:w-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
