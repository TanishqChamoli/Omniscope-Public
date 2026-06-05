import * as React from "react"
import { Slider as SliderPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

/**
 * Slider component with Omniscope dark-theme styling.
 *
 * Built on Radix UI Slider for full accessibility (keyboard, ARIA).
 * Styled with amber accent to match the Palantir HUD aesthetic.
 *
 * @example
 * ```tsx
 * <Slider value={[0.75]} onValueChange={([v]) => setVal(v)} min={0} max={1} step={0.01} />
 * ```
 */
function Slider({
  className,
  defaultValue,
  value,
  onValueChange,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root>) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      onValueChange={onValueChange}
      className={cn(
        "relative flex w-full touch-none select-none items-center",
        className
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className="relative h-1 w-full grow overflow-hidden rounded-full bg-[#374151]"
      >
        <SliderPrimitive.Range
          data-slot="slider-range"
          className="absolute h-full bg-[--accent-amber]/60"
        />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        data-slot="slider-thumb"
        className={cn(
          "block h-3 w-3 rounded-full border border-[--accent-amber]/80 bg-[--accent-amber] shadow-sm",
          "transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent-amber] focus-visible:ring-offset-2 focus-visible:ring-offset-[--bg-panel]",
          "disabled:pointer-events-none disabled:opacity-50",
          "hover:bg-[--accent-amber]/90"
        )}
      />
    </SliderPrimitive.Root>
  )
}

export { Slider }
