/**
 * Icon barrel — every icon in the shell is a `lucide-react` icon.
 *
 * Phase 1 replaced the 17 hand-drawn SVGs with lucide components. The export
 * names stay as thin aliases so untouched call sites (Phase 2 pages) keep
 * compiling; new/migrated code imports lucide directly (`import { Settings }
 * from "lucide-react"`). Default icon size is lucide's 24px grid at 14–16px
 * (`size={14}` / `className="size-3.5"`), matching what the shadcn `Button`
 * already applies to icon children.
 *
 * This file is deleted in Phase 3 once every call site imports lucide directly.
 */
import { ChevronRight, Square, type LucideProps } from "lucide-react";
import { cn } from "@/lib/utils";

/** Props of any icon in the barrel (lucide's `size`, `className`, `strokeWidth`, …). */
export type IconProps = LucideProps;

export {
  Menu as MenuIcon,
  Plus as PlusIcon,
  ArrowDown as ArrowDownIcon,
  ArrowUp as SendIcon,
  Paperclip as PaperclipIcon,
  X as XIcon,
  LogOut as LogoutIcon,
  RefreshCw as RefreshIcon,
  CircleAlert as AlertIcon,
  Check as CheckIcon,
  CircleOff as OfflineIcon,
  Sun as SunIcon,
  Moon as MoonIcon,
  Monitor as MonitorIcon,
  Settings as GearIcon,
} from "lucide-react";

/** Solid stop square (the old `StopIcon` was a filled rounded square). */
export function StopIcon(props: IconProps) {
  return <Square {...props} fill="currentColor" aria-hidden="true" />;
}

/** Chevron with the shared `.chevron` / `.chevron.open` rotation used by menu and fold triggers. */
export function ChevronIcon({ open, className, ...props }: IconProps & { open?: boolean }) {
  return <ChevronRight {...props} className={cn("chevron", open && "open", className)} aria-hidden="true" />;
}
