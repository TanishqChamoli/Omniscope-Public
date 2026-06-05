import * as React from "react"
import { Tooltip as TooltipPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/**
 * Provider that enables tooltips for its subtree. Mount once near the app root.
 *
 * @param delayDuration - Hover delay (ms) before a tooltip opens. Defaults to 200.
 */
function TooltipProvider({
  delayDuration = 200,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

/** Root tooltip container — wraps a single trigger + content pair. */
function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

/** The element that, when hovered/focused, reveals the tooltip content. */
function TooltipTrigger(
  props: React.ComponentProps<typeof TooltipPrimitive.Trigger>
) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

/**
 * Tooltip popup content styled for the Omniscope/Palantir aesthetic:
 * an opaque elevated slate surface (distinct from the equally-dark panels it
 * floats over), mono font, bright primary text, and a strong drop shadow so it
 * reads clearly against both the panels and the 3D globe.
 *
 * @param sideOffset - Distance (px) from the trigger. Defaults to 6.
 */
function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-w-[220px] rounded border border-slate-600 bg-slate-800 px-2.5 py-1.5",
          "font-mono text-xs leading-snug text-[--text-primary] shadow-lg shadow-black/50",
          className
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
