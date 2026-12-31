import * as React from "react"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

/**
 * pi-web has no theme provider: `<html data-theme="dark|light">` is the single
 * source of truth (`index.html` bootstraps it, `src/theme.ts` + `App.tsx` keep
 * it in sync). Follow that attribute instead of pulling in `next-themes`.
 */
function useHostTheme(): "light" | "dark" {
  const read = (): "light" | "dark" =>
    document.documentElement.dataset.theme === "light" ? "light" : "dark"
  const [theme, setTheme] = React.useState(read)
  React.useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
    return () => observer.disconnect()
  }, [])
  return theme
}

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useHostTheme()

  // `toastOptions` (e.g. `closeButtonAriaLabel`) is owned by the host
  // (`src/main.tsx`); the preset's unstyled `cn-toast` class was dropped so
  // callers do not silently replace a dead class map.
  return (
    <Sonner
      theme={theme}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          // pi-web tokens (see the token bridge in `src/styles.css`).
          "--normal-bg": "var(--bg-popover)",
          "--normal-text": "var(--text)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
