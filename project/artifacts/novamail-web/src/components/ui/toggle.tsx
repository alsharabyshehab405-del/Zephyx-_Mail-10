import { toggleVariants } from "./style-variants";
import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils"



export interface ToggleProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof toggleVariants> {
  asChild?: boolean
  pressed?: boolean
  onPressedChange?: (pressed: boolean) => void
}

const Toggle = React.forwardRef<HTMLButtonElement, ToggleProps>(
  ({ className, variant, size, pressed, onPressedChange, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"

    return (
      <Comp
        type="button"
        className={cn(toggleVariants({ variant, size, className }))}
        aria-pressed={pressed}
        data-state={pressed ? "on" : "off"}
        onClick={(e) => {
          if (onPressedChange) onPressedChange(!pressed)
          if (props.onClick) props.onClick(e)
        }}
        ref={ref}
        {...props}
      />
    )
  }
)

Toggle.displayName = "Toggle"

export { Toggle };
