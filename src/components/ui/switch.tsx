import * as React from "react"
import { Switch as SwitchPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/**
 * Toggle switch component with Omniscope dark-theme styling.
 * 
 * @param size - "default" (h-7 w-12) or "sm" (h-6 w-10). Both are large enough to be clickable.
 * @param className - Override or extend default styles. Use `data-[state=checked]:bg-[color]` to change ON color.
 */
function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer inline-flex shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent shadow-sm transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent-amber] focus-visible:ring-offset-2 focus-visible:ring-offset-[--bg-panel]",
        "disabled:cursor-not-allowed disabled:opacity-50",
        "data-[state=unchecked]:bg-[#374151] data-[state=unchecked]:hover:bg-[#4b5563]",
        "data-[state=checked]:bg-[--accent-amber]",
        size === "default" ? "h-7 w-12" : "h-6 w-10",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block rounded-full bg-white shadow-lg ring-0 transition-transform",
          size === "default" ? "h-5 w-5" : "h-4 w-4",
          "data-[state=checked]:translate-x-[calc(100%+2px)] data-[state=unchecked]:translate-x-0.5"
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
