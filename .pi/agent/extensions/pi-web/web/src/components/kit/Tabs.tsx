import * as React from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export { TabsContent, TabsList, TabsTrigger };

/**
 * `Tabs` root with the orientation actually forwarded to Radix.
 *
 * The vendored `ui/tabs.tsx` destructures `orientation` off the props and only
 * writes it to `data-orientation` — it never hands it to `TabsPrimitive.Root`,
 * so inside Radix the tab list stayed `horizontal` (arrow keys left/right,
 * `aria-orientation="horizontal"`) while the CSS laid it out as a vertical
 * rail. Re-rendering the same Radix root with `orientation` forwarded fixes the
 * roving focus group / `aria-orientation`; the vendored `TabsList`,
 * `TabsTrigger` and `TabsContent` share the same Radix Tabs context, so they
 * compose with it unchanged (vendor file untouched).
 */
export function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn("group/tabs flex gap-2 data-horizontal:flex-col", className)}
      {...props}
    />
  );
}
