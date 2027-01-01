import * as React from "react";
import { createContext, createElement, forwardRef, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import { flushSync } from "react-dom";
// \0pi-web-plugin-css:/home/sang/.pi/agent/extensions/pi-panel/pi-web/kanban/web.css?plugin-css
var web_default = "/*! tailwindcss v4.3.5 | MIT License | https://tailwindcss.com */\n@layer properties{@supports (((-webkit-hyphens:none)) and (not (margin-trim:block))) or ((-moz-orient:inline) and (not (color:rgb(from red r g b)))){:root,:host{--shimmer-angle:20deg}*,:before,:after,::backdrop{--tw-translate-x:0;--tw-translate-y:0;--tw-translate-z:0;--tw-rotate-x:initial;--tw-rotate-y:initial;--tw-rotate-z:initial;--tw-skew-x:initial;--tw-skew-y:initial;--tw-pan-x:initial;--tw-pan-y:initial;--tw-pinch-zoom:initial;--tw-space-x-reverse:0;--tw-border-style:solid;--tw-leading:initial;--tw-font-weight:initial;--tw-tracking:initial;--tw-ordinal:initial;--tw-slashed-zero:initial;--tw-numeric-figure:initial;--tw-numeric-spacing:initial;--tw-numeric-fraction:initial;--tw-shadow:0 0 #0000;--tw-shadow-color:initial;--tw-shadow-alpha:100%;--tw-inset-shadow:0 0 #0000;--tw-inset-shadow-color:initial;--tw-inset-shadow-alpha:100%;--tw-ring-color:initial;--tw-ring-shadow:0 0 #0000;--tw-inset-ring-color:initial;--tw-inset-ring-shadow:0 0 #0000;--tw-ring-inset:initial;--tw-ring-offset-width:0px;--tw-ring-offset-color:#fff;--tw-ring-offset-shadow:0 0 #0000;--tw-outline-style:solid;--tw-blur:initial;--tw-brightness:initial;--tw-contrast:initial;--tw-grayscale:initial;--tw-hue-rotate:initial;--tw-invert:initial;--tw-opacity:initial;--tw-saturate:initial;--tw-sepia:initial;--tw-drop-shadow:initial;--tw-drop-shadow-color:initial;--tw-drop-shadow-alpha:100%;--tw-drop-shadow-size:initial;--tw-duration:initial;--tw-ease:initial;--tw-content:\"\";--tw-backdrop-blur:initial;--tw-backdrop-brightness:initial;--tw-backdrop-contrast:initial;--tw-backdrop-grayscale:initial;--tw-backdrop-hue-rotate:initial;--tw-backdrop-invert:initial;--tw-backdrop-opacity:initial;--tw-backdrop-saturate:initial;--tw-backdrop-sepia:initial;--tw-animation-delay:0s;--tw-animation-direction:normal;--tw-animation-duration:initial;--tw-animation-fill-mode:none;--tw-animation-iteration-count:1;--tw-enter-blur:initial;--tw-enter-opacity:1;--tw-enter-rotate:0deg;--tw-enter-scale:1;--tw-enter-translate-x:0;--tw-enter-translate-y:0;--tw-exit-blur:initial;--tw-exit-opacity:1;--tw-exit-rotate:0deg;--tw-exit-scale:1;--tw-exit-translate-x:0;--tw-exit-translate-y:0;--scroll-fade-t:0px;--scroll-fade-b:0px;--scroll-fade-s:0px;--scroll-fade-e:0px;--scroll-fade-mask:initial;--shimmer-image:initial;--shimmer-text-fill:initial}}}@layer theme{:root,:host{--color-black:#000;--spacing:.25rem;--container-xs:20rem;--container-sm:24rem;--text-xs:.75rem;--text-xs--line-height:calc(1 / .75);--text-sm:.875rem;--text-sm--line-height:calc(1.25 / .875);--text-base:1rem;--text-base--line-height:calc(1.5 / 1);--text-xl:1.25rem;--text-xl--line-height:calc(1.75 / 1.25);--font-weight-medium:500;--font-weight-semibold:600;--font-weight-bold:700;--tracking-tight:-.025em;--tracking-widest:.1em;--leading-relaxed:1.625;--radius-xs:.125rem;--radius-sm:calc(var(--radius) * .6);--ease-in-out:cubic-bezier(.4, 0, .2, 1);--animate-pulse:pulse 2s cubic-bezier(.4, 0, .6, 1) infinite;--blur-xs:4px;--default-transition-duration:.15s;--default-transition-timing-function:cubic-bezier(.4, 0, .2, 1);--default-font-family:var(--sans);--default-mono-font-family:var(--mono)}}@layer base{*,:after,:before,::backdrop{box-sizing:border-box;border:0 solid;margin:0;padding:0}::file-selector-button{box-sizing:border-box;border:0 solid;margin:0;padding:0}html,:host{-webkit-text-size-adjust:100%;tab-size:4;line-height:1.5;font-family:var(--default-font-family,-apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Helvetica Neue\", \"Noto Sans\", Arial, sans-serif, \"Apple Color Emoji\", \"Segoe UI Emoji\", \"Segoe UI Symbol\", \"Noto Color Emoji\");font-feature-settings:var(--default-font-feature-settings,normal);font-variation-settings:var(--default-font-variation-settings,normal);-webkit-tap-highlight-color:transparent}hr{height:0;color:inherit;border-top-width:1px}abbr:where([title]){-webkit-text-decoration:underline dotted;text-decoration:underline dotted}h1,h2,h3,h4,h5,h6{font-size:inherit;font-weight:inherit}a{color:inherit;-webkit-text-decoration:inherit;-webkit-text-decoration:inherit;-webkit-text-decoration:inherit;text-decoration:inherit}b,strong{font-weight:bolder}code,kbd,samp,pre{font-family:var(--default-mono-font-family,ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, \"Liberation Mono\", \"Courier New\", monospace);font-feature-settings:var(--default-mono-font-feature-settings,normal);font-variation-settings:var(--default-mono-font-variation-settings,normal);font-size:1em}small{font-size:80%}sub,sup{vertical-align:baseline;font-size:75%;line-height:0;position:relative}sub{bottom:-.25em}sup{top:-.5em}table{text-indent:0;border-color:inherit;border-collapse:collapse}:-moz-focusring:where(:not(iframe)){outline:auto}progress{vertical-align:baseline}summary{display:list-item}ol,ul,menu{list-style:none}img,svg,video,canvas,audio,iframe,embed,object{vertical-align:middle;display:block}img,video{max-width:100%;height:auto}button,input,select,optgroup,textarea{font:inherit;font-feature-settings:inherit;font-variation-settings:inherit;letter-spacing:inherit;color:inherit;opacity:1;background-color:#0000;border-radius:0}::file-selector-button{font:inherit;font-feature-settings:inherit;font-variation-settings:inherit;letter-spacing:inherit;color:inherit;opacity:1;background-color:#0000;border-radius:0}:where(select:is([multiple],[size])) optgroup{font-weight:bolder}:where(select:is([multiple],[size])) optgroup option{padding-inline-start:20px}::file-selector-button{margin-inline-end:4px}::placeholder{opacity:1}@supports (not ((-webkit-appearance:-apple-pay-button))) or (contain-intrinsic-size:1px){::placeholder{color:currentColor}@supports (color:color-mix(in lab, red, red)){::placeholder{color:color-mix(in oklab, currentcolor 50%, transparent)}}}textarea{resize:vertical}::-webkit-search-decoration{-webkit-appearance:none}::-webkit-date-and-time-value{min-height:1lh;text-align:inherit}::-webkit-datetime-edit{display:inline-flex}::-webkit-datetime-edit-fields-wrapper{padding:0}::-webkit-datetime-edit{padding-block:0}::-webkit-datetime-edit-year-field{padding-block:0}::-webkit-datetime-edit-month-field{padding-block:0}::-webkit-datetime-edit-day-field{padding-block:0}::-webkit-datetime-edit-hour-field{padding-block:0}::-webkit-datetime-edit-minute-field{padding-block:0}::-webkit-datetime-edit-second-field{padding-block:0}::-webkit-datetime-edit-millisecond-field{padding-block:0}::-webkit-datetime-edit-meridiem-field{padding-block:0}::-webkit-calendar-picker-indicator{line-height:1}:-moz-ui-invalid{box-shadow:none}button,input:where([type=button],[type=reset],[type=submit]){appearance:button}::file-selector-button{appearance:button}::-webkit-inner-spin-button{height:auto}::-webkit-outer-spin-button{height:auto}[hidden]:where(:not([hidden=until-found])){display:none!important}}@layer components;@layer utilities{.\\@container\\/card-header{container:card-header/inline-size}.pointer-events-none{pointer-events:none}.visible{visibility:visible}.sr-only{clip-path:inset(50%);white-space:nowrap;border-width:0;width:1px;height:1px;margin:-1px;padding:0;position:absolute;overflow:hidden}.absolute{position:absolute}.fixed{position:fixed}.relative{position:relative}.sticky{position:sticky}.inset-0{inset:0}.-top-1{top:calc(var(--spacing) * -1)}.top-0{top:0}.top-1{top:var(--spacing)}.top-1\\/2{top:50%}.top-1\\/3{top:33.3333%}.top-2{top:calc(var(--spacing) * 2)}.top-4{top:calc(var(--spacing) * 4)}.top-\\[5px\\]{top:5px}.right-0{right:0}.right-1{right:var(--spacing)}.right-2{right:calc(var(--spacing) * 2)}.right-4{right:calc(var(--spacing) * 4)}.right-\\[6px\\]{right:6px}.bottom-0{bottom:0}.left-1\\/2{left:50%}.isolate{isolation:isolate}.z-10{z-index:10}.z-20{z-index:20}.z-30{z-index:30}.z-50{z-index:50}.z-\\[15\\]{z-index:15}.z-\\[90\\]{z-index:90}.order-first{order:-9999}.order-last{order:9999}.col-start-2{grid-column-start:2}.row-span-2{grid-row:span 2/span 2}.row-start-1{grid-row-start:1}.container{width:100%}@media (min-width:40rem){.container{max-width:40rem}}@media (min-width:48rem){.container{max-width:48rem}}@media (min-width:64rem){.container{max-width:64rem}}@media (min-width:80rem){.container{max-width:80rem}}@media (min-width:96rem){.container{max-width:96rem}}.-m-0\\.5{margin:calc(var(--spacing) * -.5)}.-m-px{margin:-1px}.m-0{margin:0}.-mx-1{margin-inline:calc(var(--spacing) * -1)}.mx-3{margin-inline:calc(var(--spacing) * 3)}.mx-auto{margin-inline:auto}.my-0\\.5{margin-block:calc(var(--spacing) * .5)}.my-1{margin-block:var(--spacing)}.my-1\\.5{margin-block:calc(var(--spacing) * 1.5)}.-mt-2{margin-top:calc(var(--spacing) * -2)}.mt-2{margin-top:calc(var(--spacing) * 2)}.mt-auto{margin-top:auto}.mr-auto{margin-right:auto}.mb-0{margin-bottom:0}.mb-0\\.5{margin-bottom:calc(var(--spacing) * .5)}.mb-2{margin-bottom:calc(var(--spacing) * 2)}.-ml-0\\.5{margin-left:calc(var(--spacing) * -.5)}.-ml-\\[5px\\]{margin-left:-5px}.ml-0{margin-left:0}.ml-auto{margin-left:auto}.no-scrollbar{-ms-overflow-style:none;scrollbar-width:none}.no-scrollbar::-webkit-scrollbar{display:none}.line-clamp-2{-webkit-line-clamp:2;-webkit-box-orient:vertical;display:-webkit-box;overflow:hidden}.block{display:block}.flex{display:flex}.grid{display:grid}.hidden{display:none}.inline{display:inline}.inline-block{display:inline-block}.inline-flex{display:inline-flex}.field-sizing-content{field-sizing:content}.field-sizing-fixed{field-sizing:fixed}.aspect-square{aspect-ratio:1}.size-1\\.5{width:calc(var(--spacing) * 1.5);height:calc(var(--spacing) * 1.5)}.size-2{width:calc(var(--spacing) * 2);height:calc(var(--spacing) * 2)}.size-2\\.5{width:calc(var(--spacing) * 2.5);height:calc(var(--spacing) * 2.5)}.size-3{width:calc(var(--spacing) * 3);height:calc(var(--spacing) * 3)}.size-3\\.5{width:calc(var(--spacing) * 3.5);height:calc(var(--spacing) * 3.5)}.size-4{width:calc(var(--spacing) * 4);height:calc(var(--spacing) * 4)}.size-5{width:calc(var(--spacing) * 5);height:calc(var(--spacing) * 5)}.size-6{width:calc(var(--spacing) * 6);height:calc(var(--spacing) * 6)}.size-7{width:calc(var(--spacing) * 7);height:calc(var(--spacing) * 7)}.size-8{width:calc(var(--spacing) * 8);height:calc(var(--spacing) * 8)}.size-10{width:calc(var(--spacing) * 10);height:calc(var(--spacing) * 10)}.size-\\[18px\\]{width:18px;height:18px}.size-full{width:100%;height:100%}.size-px{width:1px;height:1px}.h-0\\.5{height:calc(var(--spacing) * .5)}.h-1{height:var(--spacing)}.h-4{height:calc(var(--spacing) * 4)}.h-5{height:calc(var(--spacing) * 5)}.h-6{height:calc(var(--spacing) * 6)}.h-7{height:calc(var(--spacing) * 7)}.h-8{height:calc(var(--spacing) * 8)}.h-8\\!{height:calc(var(--spacing) * 8)!important}.h-\\[3px\\]{height:3px}.h-\\[17px\\]{height:17px}.h-\\[18px\\]{height:18px}.h-\\[22px\\]{height:22px}.h-\\[26px\\]{height:26px}.h-\\[30px\\]{height:30px}.h-\\[45px\\]{height:45px}.h-auto{height:auto}.h-px{height:1px}.max-h-\\(--radix-dropdown-menu-content-available-height\\){max-height:var(--radix-dropdown-menu-content-available-height)}.max-h-\\(--radix-select-content-available-height\\){max-height:var(--radix-select-content-available-height)}.max-h-72{max-height:calc(var(--spacing) * 72)}.max-h-\\[82dvh\\]{max-height:82dvh}.max-h-\\[200px\\]{max-height:200px}.max-h-\\[240px\\]{max-height:240px}.max-h-\\[calc\\(100dvh-2rem\\)\\]{max-height:calc(100dvh - 2rem)}.min-h-0{min-height:0}.min-h-7{min-height:calc(var(--spacing) * 7)}.min-h-11{min-height:calc(var(--spacing) * 11)}.min-h-16{min-height:calc(var(--spacing) * 16)}.min-h-20{min-height:calc(var(--spacing) * 20)}.min-h-40{min-height:calc(var(--spacing) * 40)}.min-h-\\[44px\\]{min-height:44px}.min-h-\\[52px\\]{min-height:52px}.min-h-\\[64px\\]{min-height:64px}.min-h-\\[66px\\]{min-height:66px}.min-h-\\[72px\\]{min-height:72px}.min-h-\\[92px\\]{min-height:92px}.w-\\(--radix-dropdown-menu-trigger-width\\){width:var(--radix-dropdown-menu-trigger-width)}.w-9{width:calc(var(--spacing) * 9)}.w-16{width:calc(var(--spacing) * 16)}.w-72{width:calc(var(--spacing) * 72)}.w-\\[13px\\]{width:13px}.w-\\[220px\\]{width:220px}.w-\\[260px\\]{width:260px}.w-\\[min\\(var\\(--kb-drawer-w\\)\\,100\\%\\)\\]{width:min(var(--kb-drawer-w), 100%)}.w-auto{width:auto}.w-fit{width:fit-content}.w-full{width:100%}.max-w-\\[130px\\]{max-width:130px}.max-w-\\[220px\\]{max-width:220px}.max-w-\\[560px\\]{max-width:560px}.max-w-\\[calc\\(100\\%-2rem\\)\\]{max-width:calc(100% - 2rem)}.max-w-\\[min\\(300px\\,82vw\\)\\]{max-width:min(300px,82vw)}.max-w-\\[min\\(420px\\,calc\\(100\\%-2rem\\)\\)\\]{max-width:min(420px,100% - 2rem)}.max-w-\\[min\\(440px\\,calc\\(100\\%-2rem\\)\\)\\]{max-width:min(440px,100% - 2rem)}.max-w-\\[min\\(560px\\,calc\\(100\\%-2rem\\)\\)\\]{max-width:min(560px,100% - 2rem)}.max-w-\\[var\\(--kb-col-w\\)\\]{max-width:var(--kb-col-w)}.max-w-full{max-width:100%}.max-w-none{max-width:none}.max-w-sm{max-width:var(--container-sm)}.max-w-xs{max-width:var(--container-xs)}.min-w-0{min-width:0}.min-w-4{min-width:calc(var(--spacing) * 4)}.min-w-32{min-width:calc(var(--spacing) * 32)}.min-w-\\[17px\\]{min-width:17px}.min-w-\\[168px\\]{min-width:168px}.min-w-\\[196px\\]{min-width:196px}.flex-1{flex:1}.flex-\\[0_0_100\\%\\]{flex:0 0 100%}.flex-\\[0_0_auto\\]{flex:none}.flex-\\[0_0_var\\(--kb-col-w\\)\\]{flex:0 0 var(--kb-col-w)}.flex-\\[0_1_220px\\]{flex:0 220px}.flex-\\[0_1_auto\\]{flex:0 auto}.flex-\\[1_1_auto\\]{flex:auto}.flex-none{flex:none}.shrink-0{flex-shrink:0}.origin-\\(--radix-dropdown-menu-content-transform-origin\\){transform-origin:var(--radix-dropdown-menu-content-transform-origin)}.origin-\\(--radix-popover-content-transform-origin\\){transform-origin:var(--radix-popover-content-transform-origin)}.origin-\\(--radix-select-content-transform-origin\\){transform-origin:var(--radix-select-content-transform-origin)}.origin-\\(--radix-tooltip-content-transform-origin\\){transform-origin:var(--radix-tooltip-content-transform-origin)}.-translate-x-1\\/2{--tw-translate-x:calc(calc(1 / 2 * 100%) * -1);translate:var(--tw-translate-x) var(--tw-translate-y)}.-translate-y-1\\/2{--tw-translate-y:calc(calc(1 / 2 * 100%) * -1);translate:var(--tw-translate-x) var(--tw-translate-y)}.translate-y-0{--tw-translate-y:0px;translate:var(--tw-translate-x) var(--tw-translate-y)}.translate-y-\\[calc\\(-50\\%_-_2px\\)\\]{--tw-translate-y:calc(-50% - 2px);translate:var(--tw-translate-x) var(--tw-translate-y)}.rotate-1{rotate:1deg}.rotate-45{rotate:45deg}.rotate-\\[1\\.5deg\\]{rotate:1.5deg}.transform{transform:var(--tw-rotate-x, ) var(--tw-rotate-y, ) var(--tw-rotate-z, ) var(--tw-skew-x, ) var(--tw-skew-y, )}.animate-\\[pi-kanban-pulse_1\\.4s_ease-in-out_infinite\\]{animation:1.4s ease-in-out infinite pi-kanban-pulse}.animate-pulse{animation:var(--animate-pulse)}.cursor-default{cursor:default}.cursor-grab{cursor:grab}.cursor-pointer{cursor:pointer}.cursor-text{cursor:text}.touch-pan-y{--tw-pan-y:pan-y;touch-action:var(--tw-pan-x, ) var(--tw-pan-y, ) var(--tw-pinch-zoom, )}.touch-manipulation{touch-action:manipulation}.touch-none{touch-action:none}.resize-none{resize:none}.resize-y{resize:vertical}.scroll-my-1{scroll-margin-block:var(--spacing)}.scroll-py-1{scroll-padding-block:var(--spacing)}.\\[scrollbar-width\\:none\\]{scrollbar-width:none}.\\[scrollbar-width\\:thin\\]{scrollbar-width:thin}.\\[scrollbar-color\\:var\\(--scrollbar-thumb\\)_transparent\\]{scrollbar-color:var(--scrollbar-thumb) transparent}.list-decimal{list-style-type:decimal}.list-disc{list-style-type:disc}.auto-rows-min{grid-auto-rows:min-content}.grid-cols-\\[54px_minmax\\(0\\,1fr\\)\\]{grid-template-columns:54px minmax(0,1fr)}.grid-cols-\\[minmax\\(0\\,1fr\\)_232px\\]{grid-template-columns:minmax(0,1fr) 232px}.flex-col{flex-direction:column}.flex-col-reverse{flex-direction:column-reverse}.flex-row{flex-direction:row}.flex-wrap{flex-wrap:wrap}.place-content-center{place-content:center}.items-baseline{align-items:baseline}.items-center{align-items:center}.items-start{align-items:flex-start}.items-stretch{align-items:stretch}.justify-between{justify-content:space-between}.justify-center{justify-content:center}.justify-end{justify-content:flex-end}.justify-start{justify-content:flex-start}.gap-\\(--card-spacing\\){gap:var(--card-spacing)}.gap-0{gap:0}.gap-0\\.5{gap:calc(var(--spacing) * .5)}.gap-1{gap:var(--spacing)}.gap-1\\.5{gap:calc(var(--spacing) * 1.5)}.gap-2{gap:calc(var(--spacing) * 2)}.gap-2\\.5{gap:calc(var(--spacing) * 2.5)}.gap-3{gap:calc(var(--spacing) * 3)}.gap-4{gap:calc(var(--spacing) * 4)}.gap-\\[3px\\]{gap:3px}.gap-\\[5px\\]{gap:5px}.gap-\\[7px\\]{gap:7px}.gap-\\[18px\\]{gap:18px}.gap-x-1\\.5{column-gap:calc(var(--spacing) * 1.5)}:where(.-space-x-2>:not(:last-child)){--tw-space-x-reverse:0;margin-inline-start:calc(calc(var(--spacing) * -2) * var(--tw-space-x-reverse));margin-inline-end:calc(calc(var(--spacing) * -2) * calc(1 - var(--tw-space-x-reverse)))}.gap-y-1{row-gap:var(--spacing)}.self-start{align-self:flex-start}.justify-self-end{justify-self:flex-end}.truncate{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}.overflow-hidden{overflow:hidden}.overflow-x-auto{overflow-x:auto}.overflow-x-hidden{overflow-x:hidden}.overflow-y-auto{overflow-y:auto}.overflow-y-hidden{overflow-y:hidden}.overscroll-contain{overscroll-behavior:contain}.rounded-\\[2px\\]{border-radius:2px}.rounded-\\[4px\\]{border-radius:4px}.rounded-\\[calc\\(var\\(--radius-sm\\)-2px\\)\\]{border-radius:calc(var(--radius-sm) - 2px)}.rounded-\\[var\\(--kb-radius-card\\)\\]{border-radius:var(--kb-radius-card)}.rounded-full{border-radius:2147483647px}.rounded-lg{border-radius:var(--radius)}.rounded-md{border-radius:calc(var(--radius) * .8)}.rounded-none{border-radius:0}.rounded-sm{border-radius:calc(var(--radius) * .6)}.rounded-xl{border-radius:calc(var(--radius) * 1.4)}.rounded-xl\\!{border-radius:calc(var(--radius) * 1.4)!important}.rounded-xs{border-radius:var(--radius-xs)}.rounded-t-2xl{border-top-left-radius:calc(var(--radius) * 1.8);border-top-right-radius:calc(var(--radius) * 1.8)}.rounded-t-lg{border-top-left-radius:var(--radius);border-top-right-radius:var(--radius)}.rounded-b-lg{border-bottom-right-radius:var(--radius);border-bottom-left-radius:var(--radius)}.border{border-style:var(--tw-border-style);border-width:1px}.border-0{border-style:var(--tw-border-style);border-width:0}.border-t{border-top-style:var(--tw-border-style);border-top-width:1px}.border-b{border-bottom-style:var(--tw-border-style);border-bottom-width:1px}.border-b-2{border-bottom-style:var(--tw-border-style);border-bottom-width:2px}.border-l{border-left-style:var(--tw-border-style);border-left-width:1px}.border-l-2{border-left-style:var(--tw-border-style);border-left-width:2px}.border-dashed{--tw-border-style:dashed;border-style:dashed}.border-border{border-color:var(--border)}.border-card{border-color:var(--bg-elev)}.border-destructive-border{border-color:var(--red-border)}.border-input{border-color:var(--border-strong)}.border-primary{border-color:var(--accent)}.border-primary-border{border-color:var(--accent-border)}.border-primary-soft{border-color:var(--accent-soft)}.border-transparent{border-color:#0000}.border-warning-border{border-color:var(--amber-border)}.bg-\\[var\\(--bg-active\\)\\]{background-color:var(--bg-active)}.bg-\\[var\\(--blue\\)\\]{background-color:var(--blue)}.bg-\\[var\\(--kb-scrim\\)\\]{background-color:var(--kb-scrim)}.bg-\\[var\\(--purple\\)\\]{background-color:var(--purple)}.bg-background{background-color:var(--bg)}.bg-black\\/80{background-color:#000c}@supports (color:color-mix(in lab, red, red)){.bg-black\\/80{background-color:color-mix(in oklab, var(--color-black) 80%, transparent)}}.bg-border,.bg-border\\/50{background-color:var(--border)}@supports (color:color-mix(in lab, red, red)){.bg-border\\/50{background-color:color-mix(in oklab, var(--border) 50%, transparent)}}.bg-card{background-color:var(--bg-elev)}.bg-destructive{background-color:var(--red)}.bg-destructive-soft{background-color:var(--red-soft)}.bg-destructive\\/10{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.bg-destructive\\/10{background-color:color-mix(in oklab, var(--red) 10%, transparent)}}.bg-faint{background-color:var(--text-faint)}.bg-foreground{background-color:var(--text)}.bg-input,.bg-input\\/20{background-color:var(--border-strong)}@supports (color:color-mix(in lab, red, red)){.bg-input\\/20{background-color:color-mix(in oklab, var(--border-strong) 20%, transparent)}}.bg-muted{background-color:var(--bg-elev-2)}.bg-popover{background-color:var(--bg-popover)}.bg-primary{background-color:var(--accent)}.bg-primary-soft{background-color:var(--accent-soft)}.bg-secondary{background-color:var(--bg-elev-2)}.bg-transparent{background-color:#0000}.bg-warning{background-color:var(--amber)}.bg-warning-soft{background-color:var(--amber-soft)}.bg-\\[linear-gradient\\(to_left\\,var\\(--bg\\)_232px\\,var\\(--border\\)_232px\\,var\\(--border\\)_233px\\,transparent_233px\\)\\]{background-image:linear-gradient(to left,var(--bg) 232px,var(--border) 232px,var(--border) 233px,transparent 233px)}.bg-clip-padding{background-clip:padding-box}.fill-foreground{fill:var(--text)}.object-cover{object-fit:cover}.p-0{padding:0}.p-0\\.5{padding:calc(var(--spacing) * .5)}.p-1{padding:var(--spacing)}.p-1\\.5{padding:calc(var(--spacing) * 1.5)}.p-2\\.5{padding:calc(var(--spacing) * 2.5)}.p-3{padding:calc(var(--spacing) * 3)}.p-4{padding:calc(var(--spacing) * 4)}.p-6{padding:calc(var(--spacing) * 6)}.p-\\[0_8px_8px\\]{padding:0 8px 8px}.p-\\[9px_10px\\]{padding:9px 10px}.p-\\[9px_10px_7px\\]{padding:9px 10px 7px}.px-\\(--card-spacing\\){padding-inline:var(--card-spacing)}.px-0{padding-inline:0}.px-1{padding-inline:var(--spacing)}.px-1\\.5{padding-inline:calc(var(--spacing) * 1.5)}.px-2{padding-inline:calc(var(--spacing) * 2)}.px-2\\.5{padding-inline:calc(var(--spacing) * 2.5)}.px-3{padding-inline:calc(var(--spacing) * 3)}.px-3\\.5{padding-inline:calc(var(--spacing) * 3.5)}.px-4{padding-inline:calc(var(--spacing) * 4)}.px-7{padding-inline:calc(var(--spacing) * 7)}.px-\\[5px\\]{padding-inline:5px}.px-\\[7px\\]{padding-inline:7px}.px-\\[9px\\]{padding-inline:9px}.px-\\[11px\\]{padding-inline:11px}.py-\\(--card-spacing\\){padding-block:var(--card-spacing)}.py-0{padding-block:0}.py-0\\.5{padding-block:calc(var(--spacing) * .5)}.py-1{padding-block:var(--spacing)}.py-1\\.5{padding-block:calc(var(--spacing) * 1.5)}.py-2{padding-block:calc(var(--spacing) * 2)}.py-2\\.5{padding-block:calc(var(--spacing) * 2.5)}.py-3\\.5{padding-block:calc(var(--spacing) * 3.5)}.py-6{padding-block:calc(var(--spacing) * 6)}.py-8{padding-block:calc(var(--spacing) * 8)}.py-\\[5px\\]{padding-block:5px}.py-\\[7px\\]{padding-block:7px}.py-\\[9px\\]{padding-block:9px}.py-px{padding-block:1px}.pt-1{padding-top:var(--spacing)}.pt-2{padding-top:calc(var(--spacing) * 2)}.pt-2\\.5{padding-top:calc(var(--spacing) * 2.5)}.pt-3{padding-top:calc(var(--spacing) * 3)}.pt-\\[22px\\]{padding-top:22px}.pr-1{padding-right:var(--spacing)}.pr-2{padding-right:calc(var(--spacing) * 2)}.pr-8{padding-right:calc(var(--spacing) * 8)}.pr-\\[7px\\]{padding-right:7px}.pb-0{padding-bottom:0}.pb-0\\.5{padding-bottom:calc(var(--spacing) * .5)}.pb-1\\.5{padding-bottom:calc(var(--spacing) * 1.5)}.pb-2{padding-bottom:calc(var(--spacing) * 2)}.pb-3\\.5{padding-bottom:calc(var(--spacing) * 3.5)}.pb-6{padding-bottom:calc(var(--spacing) * 6)}.pb-8{padding-bottom:calc(var(--spacing) * 8)}.pb-\\[env\\(safe-area-inset-bottom\\,0px\\)\\]{padding-bottom:env(safe-area-inset-bottom,0px)}.pl-2{padding-left:calc(var(--spacing) * 2)}.pl-3\\.5{padding-left:calc(var(--spacing) * 3.5)}.pl-5{padding-left:calc(var(--spacing) * 5)}.pl-\\[5px\\]{padding-left:5px}.pl-\\[7px\\]{padding-left:7px}.pl-\\[11px\\]{padding-left:11px}.text-center{text-align:center}.text-left{text-align:left}.align-\\[-1px\\]{vertical-align:-1px}.font-heading{font-family:var(--sans)}.font-mono{font-family:var(--mono)}.text-sm{font-size:var(--text-sm);line-height:var(--tw-leading,var(--text-sm--line-height))}.text-xl{font-size:var(--text-xl);line-height:var(--tw-leading,var(--text-xl--line-height))}.text-xs{font-size:var(--text-xs);line-height:var(--tw-leading,var(--text-xs--line-height))}.text-xs\\/relaxed{font-size:var(--text-xs);line-height:var(--leading-relaxed)}.text-\\[0\\.92em\\]{font-size:.92em}.text-\\[0\\.625rem\\]{font-size:.625rem}.text-\\[8px\\]{font-size:8px}.text-\\[9px\\]{font-size:9px}.text-\\[10\\.5px\\]{font-size:10.5px}.text-\\[10px\\]{font-size:10px}.text-\\[11\\.5px\\]{font-size:11.5px}.text-\\[11px\\]{font-size:11px}.text-\\[12\\.5px\\]{font-size:12.5px}.text-\\[13\\.5px\\]{font-size:13.5px}.text-\\[13px\\]{font-size:13px}.text-\\[14\\.5px\\]{font-size:14.5px}.text-\\[15\\.5px\\]{font-size:15.5px}.text-\\[15px\\]{font-size:15px}.text-\\[17px\\]{font-size:17px}.leading-\\[1\\.3\\]{--tw-leading:1.3;line-height:1.3}.leading-\\[1\\.5\\]{--tw-leading:1.5;line-height:1.5}.leading-\\[1\\.6\\]{--tw-leading:1.6;line-height:1.6}.leading-\\[1\\.25\\]{--tw-leading:1.25;line-height:1.25}.leading-\\[1\\.35\\]{--tw-leading:1.35;line-height:1.35}.leading-\\[1\\.55\\]{--tw-leading:1.55;line-height:1.55}.leading-none{--tw-leading:1;line-height:1}.font-bold{--tw-font-weight:var(--font-weight-bold);font-weight:var(--font-weight-bold)}.font-medium{--tw-font-weight:var(--font-weight-medium);font-weight:var(--font-weight-medium)}.font-semibold{--tw-font-weight:var(--font-weight-semibold);font-weight:var(--font-weight-semibold)}.tracking-\\[-0\\.01em\\]{--tw-tracking:-.01em;letter-spacing:-.01em}.tracking-\\[0\\.02em\\]{--tw-tracking:.02em;letter-spacing:.02em}.tracking-\\[0\\.06em\\]{--tw-tracking:.06em;letter-spacing:.06em}.tracking-tight{--tw-tracking:var(--tracking-tight);letter-spacing:var(--tracking-tight)}.tracking-widest{--tw-tracking:var(--tracking-widest);letter-spacing:var(--tracking-widest)}.text-balance{text-wrap:balance}.\\[overflow-wrap\\:anywhere\\]{overflow-wrap:anywhere}.break-words{overflow-wrap:break-word}.text-ellipsis{text-overflow:ellipsis}.whitespace-normal{white-space:normal}.whitespace-nowrap{white-space:nowrap}.whitespace-pre{white-space:pre}.\\[tab-size\\:2\\]{tab-size:2}.text-\\[var\\(--blue\\)\\]{color:var(--blue)}.text-\\[var\\(--purple\\)\\]{color:var(--purple)}.text-background{color:var(--bg)}.text-card-foreground{color:var(--text)}.text-current{color:currentColor}.text-destructive{color:var(--red)}.text-destructive-foreground{color:var(--red-text)}.text-faint{color:var(--text-faint)}.text-foreground{color:var(--text)}.text-muted-foreground{color:var(--text-dim)}.text-popover-foreground{color:var(--text)}.text-primary{color:var(--accent)}.text-primary-foreground{color:var(--accent-contrast)}.text-secondary-foreground{color:var(--text)}.text-warning{color:var(--amber)}.lowercase{text-transform:lowercase}.normal-case{text-transform:none}.uppercase{text-transform:uppercase}.tabular-nums{--tw-numeric-spacing:tabular-nums;font-variant-numeric:var(--tw-ordinal, ) var(--tw-slashed-zero, ) var(--tw-numeric-figure, ) var(--tw-numeric-spacing, ) var(--tw-numeric-fraction, )}.underline{text-decoration-line:underline}.underline-offset-2{text-underline-offset:2px}.underline-offset-4{text-underline-offset:4px}.opacity-0{opacity:0}.opacity-40{opacity:.4}.opacity-50{opacity:.5}.opacity-75{opacity:.75}.opacity-85{opacity:.85}.bg-blend-color{background-blend-mode:color}.shadow{--tw-shadow:0 1px 3px 0 var(--tw-shadow-color,#0000001a), 0 1px 2px -1px var(--tw-shadow-color,#0000001a);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-\\[0_0_0_1px_var\\(--accent-soft\\)\\,var\\(--kb-card-shadow\\)\\]{--tw-shadow:0 0 0 1px var(--tw-shadow-color,var(--accent-soft)), var(--kb-card-shadow);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-\\[0_0_0_2px_var\\(--accent-soft\\)\\]{--tw-shadow:0 0 0 2px var(--tw-shadow-color,var(--accent-soft));box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-\\[0_0_0_3px_var\\(--accent-soft\\)\\]{--tw-shadow:0 0 0 3px var(--tw-shadow-color,var(--accent-soft));box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-\\[0_0_0_3px_var\\(--amber-soft\\)\\]{--tw-shadow:0 0 0 3px var(--tw-shadow-color,var(--amber-soft));box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-\\[0_0_0_3px_var\\(--red-soft\\)\\]{--tw-shadow:0 0 0 3px var(--tw-shadow-color,var(--red-soft));box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-\\[var\\(--kb-card-shadow\\)\\]{--tw-shadow:var(--kb-card-shadow);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-\\[var\\(--shadow-pop\\)\\]{--tw-shadow:var(--shadow-pop);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-\\[var\\(--shadow-sheet\\)\\]{--tw-shadow:var(--shadow-sheet);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-lg{--tw-shadow:0 10px 15px -3px var(--tw-shadow-color,#0000001a), 0 4px 6px -4px var(--tw-shadow-color,#0000001a);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-md{--tw-shadow:0 4px 6px -1px var(--tw-shadow-color,#0000001a), 0 2px 4px -2px var(--tw-shadow-color,#0000001a);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.shadow-none{--tw-shadow:0 0 #0000;box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(1px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring-0{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(0px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring-1{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(1px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring-2{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.ring-background{--tw-ring-color:var(--bg)}.ring-foreground\\/10{--tw-ring-color:var(--text)}@supports (color:color-mix(in lab, red, red)){.ring-foreground\\/10{--tw-ring-color:color-mix(in oklab, var(--text) 10%, transparent)}}.outline-hidden{--tw-outline-style:none;outline-style:none}@media (forced-colors:active){.outline-hidden{outline-offset:2px;outline:2px solid #0000}}.outline{outline-style:var(--tw-outline-style);outline-width:1px}.blur{--tw-blur:blur(8px);filter:var(--tw-blur, ) var(--tw-brightness, ) var(--tw-contrast, ) var(--tw-grayscale, ) var(--tw-hue-rotate, ) var(--tw-invert, ) var(--tw-saturate, ) var(--tw-sepia, ) var(--tw-drop-shadow, )}.filter{filter:var(--tw-blur, ) var(--tw-brightness, ) var(--tw-contrast, ) var(--tw-grayscale, ) var(--tw-hue-rotate, ) var(--tw-invert, ) var(--tw-saturate, ) var(--tw-sepia, ) var(--tw-drop-shadow, )}.transition{transition-property:color,background-color,border-color,outline-color,text-decoration-color,fill,stroke,--tw-gradient-from,--tw-gradient-via,--tw-gradient-to,opacity,box-shadow,transform,translate,scale,rotate,filter,-webkit-backdrop-filter,backdrop-filter,display,content-visibility,overlay,pointer-events;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-\\[background\\,border-color\\,box-shadow\\,transform\\]{transition-property:background,border-color,box-shadow,transform;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-\\[border-color\\,box-shadow\\]{transition-property:border-color,box-shadow;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-\\[opacity\\,background-color\\,color\\]{transition-property:opacity,background-color,color;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-all{transition-property:all;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-colors{transition-property:color,background-color,border-color,outline-color,text-decoration-color,fill,stroke,--tw-gradient-from,--tw-gradient-via,--tw-gradient-to;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-opacity{transition-property:opacity;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-shadow{transition-property:box-shadow;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-transform{transition-property:transform,translate,scale,rotate;transition-timing-function:var(--tw-ease,var(--default-transition-timing-function));transition-duration:var(--tw-duration,var(--default-transition-duration))}.transition-none{transition-property:none}.duration-100{--tw-duration:.1s;transition-duration:.1s}.duration-200{--tw-duration:.2s;transition-duration:.2s}.ease-in-out{--tw-ease:var(--ease-in-out);transition-timing-function:var(--ease-in-out)}.outline-none{--tw-outline-style:none;outline-style:none}.select-none{-webkit-user-select:none;user-select:none}.\\[--card-spacing\\:--spacing\\(4\\)\\]{--card-spacing:calc(var(--spacing) * 4)}.\\[--kb-drawer-w\\:880px\\]{--kb-drawer-w:880px}.\\[clip-path\\:inset\\(50\\%\\)\\]{clip-path:inset(50%)}.running{animation-play-state:running}:is(:where(.group\\/card):focus-within .group-focus-within\\/card\\:opacity-100),:is(:where(.group\\/col):focus-within .group-focus-within\\/col\\:opacity-100),:is(:where(.group\\/desc):focus-within .group-focus-within\\/desc\\:opacity-100),:is(:where(.group\\/rail):focus-within .group-focus-within\\/rail\\:opacity-100){opacity:1}@media (hover:hover){:is(:where(.group\\/card):hover .group-hover\\/card\\:opacity-100),:is(:where(.group\\/col):hover .group-hover\\/col\\:opacity-100),:is(:where(.group\\/desc):hover .group-hover\\/desc\\:opacity-100),:is(:where(.group\\/editable):hover .group-hover\\/editable\\:opacity-100),:is(:where(.group\\/rail):hover .group-hover\\/rail\\:opacity-100){opacity:1}}:is(:where(.group\\/dropdown-menu-item):focus .group-focus\\/dropdown-menu-item\\:text-accent-foreground){color:var(--text)}:is(:where(.group\\/editable):focus-visible .group-focus-visible\\/editable\\:opacity-100){opacity:1}:is(:where(.group\\/field):has(:disabled) .group-has-disabled\\/field\\:opacity-50){opacity:.5}:is(:where(.group\\/avatar-group):has([data-size=lg]) .group-has-data-\\[size\\=lg\\]\\/avatar-group\\:size-10){width:calc(var(--spacing) * 10);height:calc(var(--spacing) * 10)}:is(:where(.group\\/avatar-group):has([data-size=sm]) .group-has-data-\\[size\\=sm\\]\\/avatar-group\\:size-6){width:calc(var(--spacing) * 6);height:calc(var(--spacing) * 6)}:is(:where(.group\\/command-item):has([data-slot=command-shortcut]) .group-has-data-\\[slot\\=command-shortcut\\]\\/command-item\\:hidden){display:none}:is(:where(.group\\/field-label):has(:focus-visible) .group-has-\\[\\:focus-visible\\]\\/field-label\\:ring-0){--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(0px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}:is(:where(.group\\/field-label):has(:focus-visible) .group-has-\\[\\:focus-visible\\]\\/field-label\\:not-data-checked\\:border-input):not(:where([data-state=checked]),:where([data-checked]:not([data-checked=false]))){border-color:var(--border-strong)}:is(:where(.group\\/input-group):has(>input) .group-has-\\[\\>input\\]\\/input-group\\:pt-2){padding-top:calc(var(--spacing) * 2)}:is(:where(.group\\/input-group):has(>input) .group-has-\\[\\>input\\]\\/input-group\\:pb-2){padding-bottom:calc(var(--spacing) * 2)}:is(:where(.group\\/command-item)[data-checked=true] .group-data-\\[checked\\=true\\]\\/command-item\\:opacity-100){opacity:1}:is(:where(.group)[data-disabled=true] .group-data-\\[disabled\\=true\\]\\:pointer-events-none){pointer-events:none}:is(:where(.group)[data-disabled=true] .group-data-\\[disabled\\=true\\]\\:opacity-50),:is(:where(.group\\/input-group)[data-disabled=true] .group-data-\\[disabled\\=true\\]\\/input-group\\:opacity-50){opacity:.5}:is(:where(.group\\/avatar)[data-size=default] .group-data-\\[size\\=default\\]\\/avatar\\:size-2\\.5){width:calc(var(--spacing) * 2.5);height:calc(var(--spacing) * 2.5)}:is(:where(.group\\/avatar)[data-size=lg] .group-data-\\[size\\=lg\\]\\/avatar\\:size-3){width:calc(var(--spacing) * 3);height:calc(var(--spacing) * 3)}:is(:where(.group\\/avatar)[data-size=sm] .group-data-\\[size\\=sm\\]\\/avatar\\:size-2){width:calc(var(--spacing) * 2);height:calc(var(--spacing) * 2)}:is(:where(.group\\/avatar)[data-size=sm] .group-data-\\[size\\=sm\\]\\/avatar\\:text-xs){font-size:var(--text-xs);line-height:var(--tw-leading,var(--text-xs--line-height))}:is(:where(.group\\/details)[data-state=open] .group-data-\\[state\\=open\\]\\/details\\:rotate-90),:is(:where(.group\\/railprops)[data-state=open] .group-data-\\[state\\=open\\]\\/railprops\\:rotate-90){rotate:90deg}:is(:where(.group\\/command-item):where([data-selected=true]) .group-data-selected\\/command-item\\:text-foreground){color:var(--text)}:is(:where(.peer):disabled~.peer-disabled\\:cursor-not-allowed){cursor:not-allowed}:is(:where(.peer):disabled~.peer-disabled\\:opacity-50){opacity:.5}.file\\:inline-flex::file-selector-button{display:inline-flex}.file\\:h-6::file-selector-button{height:calc(var(--spacing) * 6)}.file\\:border-0::file-selector-button{border-style:var(--tw-border-style);border-width:0}.file\\:bg-transparent::file-selector-button{background-color:#0000}.file\\:text-xs\\/relaxed::file-selector-button{font-size:var(--text-xs);line-height:var(--leading-relaxed)}.file\\:font-medium::file-selector-button{--tw-font-weight:var(--font-weight-medium);font-weight:var(--font-weight-medium)}.file\\:text-foreground::file-selector-button{color:var(--text)}.placeholder\\:text-faint::placeholder{color:var(--text-faint)}.placeholder\\:text-muted-foreground::placeholder{color:var(--text-dim)}.after\\:absolute:after{content:var(--tw-content);position:absolute}.after\\:inset-0:after{content:var(--tw-content);inset:0}.after\\:-inset-x-3:after{content:var(--tw-content);inset-inline:calc(var(--spacing) * -3)}.after\\:-inset-y-2:after{content:var(--tw-content);inset-block:calc(var(--spacing) * -2)}.after\\:hidden:after{content:var(--tw-content);display:none}.after\\:rounded-full:after{content:var(--tw-content);border-radius:2147483647px}.after\\:border:after{content:var(--tw-content);border-style:var(--tw-border-style);border-width:1px}.after\\:border-border:after{content:var(--tw-content);border-color:var(--border)}.after\\:mix-blend-darken:after{content:var(--tw-content);mix-blend-mode:darken}.first\\:ml-0:first-child{margin-left:0}.first\\:border-t-0:first-child{border-top-style:var(--tw-border-style);border-top-width:0}@media (hover:hover){.hover\\:border-border:hover{border-color:var(--border)}.hover\\:border-input:hover{border-color:var(--border-strong)}.hover\\:border-primary:hover{border-color:var(--accent)}.hover\\:bg-\\[color-mix\\(in_oklch\\,var\\(--secondary\\)\\,var\\(--foreground\\)_5\\%\\)\\]:hover{background-color:var(--secondary)}@supports (color:color-mix(in lab, red, red)){.hover\\:bg-\\[color-mix\\(in_oklch\\,var\\(--secondary\\)\\,var\\(--foreground\\)_5\\%\\)\\]:hover{background-color:color-mix(in oklch,var(--secondary),var(--foreground) 5%)}}.hover\\:bg-\\[var\\(--bg-active\\)\\]:hover{background-color:var(--bg-active)}.hover\\:bg-accent:hover{background-color:var(--bg-hover)}.hover\\:bg-destructive-soft:hover{background-color:var(--red-soft)}.hover\\:bg-destructive\\/20:hover{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.hover\\:bg-destructive\\/20:hover{background-color:color-mix(in oklab, var(--red) 20%, transparent)}}.hover\\:bg-input\\/50:hover{background-color:var(--border-strong)}@supports (color:color-mix(in lab, red, red)){.hover\\:bg-input\\/50:hover{background-color:color-mix(in oklab, var(--border-strong) 50%, transparent)}}.hover\\:bg-muted:hover{background-color:var(--bg-elev-2)}.hover\\:bg-primary\\/80:hover{background-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.hover\\:bg-primary\\/80:hover{background-color:color-mix(in oklab, var(--accent) 80%, transparent)}}.hover\\:bg-transparent:hover{background-color:#0000}.hover\\:text-destructive-foreground:hover{color:var(--red-text)}.hover\\:text-destructive-foreground-strong:hover{color:var(--red-text-strong)}.hover\\:text-foreground:hover{color:var(--text)}.hover\\:text-muted-foreground:hover{color:var(--text-dim)}.hover\\:underline:hover{text-decoration-line:underline}.hover\\:shadow-\\[var\\(--kb-card-shadow-hover\\)\\]:hover{--tw-shadow:var(--kb-card-shadow-hover);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}}.focus\\:bg-accent:focus{background-color:var(--bg-hover)}.focus\\:text-accent-foreground:focus{color:var(--text)}.focus\\:shadow-\\[0_0_0_2px_var\\(--accent-soft\\)\\]:focus{--tw-shadow:0 0 0 2px var(--tw-shadow-color,var(--accent-soft));box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}:is(.focus\\:\\*\\*\\:text-accent-foreground:focus *),:is(.not-data-\\[variant\\=destructive\\]\\:focus\\:\\*\\*\\:text-accent-foreground:not([data-variant=destructive]):focus *){color:var(--text)}.focus-visible\\:border-destructive\\/40:focus-visible{border-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.focus-visible\\:border-destructive\\/40:focus-visible{border-color:color-mix(in oklab, var(--red) 40%, transparent)}}.focus-visible\\:border-ring:focus-visible{border-color:var(--accent)}.focus-visible\\:opacity-100:focus-visible{opacity:1}.focus-visible\\:ring-0:focus-visible{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(0px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.focus-visible\\:ring-2:focus-visible{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.focus-visible\\:ring-\\[3px\\]:focus-visible{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(3px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.focus-visible\\:ring-destructive\\/20:focus-visible{--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.focus-visible\\:ring-destructive\\/20:focus-visible{--tw-ring-color:color-mix(in oklab, var(--red) 20%, transparent)}}.focus-visible\\:ring-ring\\/30:focus-visible{--tw-ring-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.focus-visible\\:ring-ring\\/30:focus-visible{--tw-ring-color:color-mix(in oklab, var(--accent) 30%, transparent)}}.focus-visible\\:ring-ring\\/50:focus-visible{--tw-ring-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.focus-visible\\:ring-ring\\/50:focus-visible{--tw-ring-color:color-mix(in oklab, var(--accent) 50%, transparent)}}.focus-visible\\:outline-2:focus-visible{outline-style:var(--tw-outline-style);outline-width:2px}.focus-visible\\:-outline-offset-2:focus-visible{outline-offset:calc(2px * -1)}.focus-visible\\:outline-offset-1:focus-visible{outline-offset:1px}.focus-visible\\:outline-offset-2:focus-visible{outline-offset:2px}.focus-visible\\:outline-primary:focus-visible{outline-color:var(--accent)}.active\\:cursor-grabbing:active{cursor:grabbing}.active\\:bg-destructive-soft:active{background-color:var(--red-soft)}.active\\:not-aria-\\[haspopup\\]\\:translate-y-px:active:not([aria-haspopup]){--tw-translate-y:1px;translate:var(--tw-translate-x) var(--tw-translate-y)}.disabled\\:pointer-events-none:disabled{pointer-events:none}.disabled\\:cursor-not-allowed:disabled{cursor:not-allowed}.disabled\\:opacity-50:disabled{opacity:.5}.disabled\\:opacity-60:disabled{opacity:.6}:where([data-slot=combobox-content]) .in-data-\\[slot\\=combobox-content\\]\\:focus-within\\:border-inherit:focus-within{border-color:inherit}:where([data-slot=combobox-content]) .in-data-\\[slot\\=combobox-content\\]\\:focus-within\\:ring-0:focus-within{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(0px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}:where([data-slot=dialog-content]) .in-data-\\[slot\\=dialog-content\\]\\:rounded-md,.has-data-\\[align\\=block-end\\]\\:rounded-md:has([data-align=block-end]),.has-data-\\[align\\=block-start\\]\\:rounded-md:has([data-align=block-start]){border-radius:calc(var(--radius) * .8)}.has-data-\\[icon\\=inline-end\\]\\:pr-1\\.5:has([data-icon=inline-end]){padding-right:calc(var(--spacing) * 1.5)}.has-data-\\[icon\\=inline-end\\]\\:pr-2:has([data-icon=inline-end]){padding-right:calc(var(--spacing) * 2)}.has-data-\\[icon\\=inline-start\\]\\:pl-1\\.5:has([data-icon=inline-start]){padding-left:calc(var(--spacing) * 1.5)}.has-data-\\[icon\\=inline-start\\]\\:pl-2:has([data-icon=inline-start]){padding-left:calc(var(--spacing) * 2)}.has-data-\\[slot\\=card-action\\]\\:grid-cols-\\[1fr_auto\\]:has([data-slot=card-action]){grid-template-columns:1fr auto}.has-data-\\[slot\\=card-description\\]\\:grid-rows-\\[auto_auto\\]:has([data-slot=card-description]){grid-template-rows:auto auto}.has-data-\\[slot\\=kbd\\]\\:pr-1\\.5:has([data-slot=kbd]){padding-right:calc(var(--spacing) * 1.5)}.has-\\[textarea\\]\\:rounded-md:has(:is(textarea)){border-radius:calc(var(--radius) * .8)}.has-\\[\\>\\[data-align\\=block-end\\]\\]\\:h-auto:has(>[data-align=block-end]){height:auto}.has-\\[\\>\\[data-align\\=block-end\\]\\]\\:flex-col:has(>[data-align=block-end]){flex-direction:column}.has-\\[\\>\\[data-align\\=block-start\\]\\]\\:h-auto:has(>[data-align=block-start]){height:auto}.has-\\[\\>\\[data-align\\=block-start\\]\\]\\:flex-col:has(>[data-align=block-start]){flex-direction:column}.has-\\[\\>button\\]\\:mr-\\[-0\\.275rem\\]:has(>button){margin-right:-.275rem}.has-\\[\\>button\\]\\:ml-\\[-0\\.275rem\\]:has(>button){margin-left:-.275rem}.has-\\[\\>img\\:first-child\\]\\:pt-0:has(>img:first-child){padding-top:0}.has-\\[\\>kbd\\]\\:mr-\\[-0\\.275rem\\]:has(>kbd){margin-right:-.275rem}.has-\\[\\>kbd\\]\\:ml-\\[-0\\.275rem\\]:has(>kbd){margin-left:-.275rem}.has-\\[\\>svg\\]\\:p-0:has(>svg){padding:0}.has-\\[\\>textarea\\]\\:h-auto:has(>textarea){height:auto}.aria-current\\:border-primary-border[aria-current=true]{border-color:var(--accent-border)}.aria-current\\:bg-primary-soft[aria-current=true]{background-color:var(--accent-soft)}.aria-current\\:font-semibold[aria-current=true]{--tw-font-weight:var(--font-weight-semibold);font-weight:var(--font-weight-semibold)}.aria-expanded\\:bg-muted[aria-expanded=true],.aria-expanded\\:bg-secondary[aria-expanded=true]{background-color:var(--bg-elev-2)}.aria-expanded\\:text-foreground[aria-expanded=true],.aria-expanded\\:text-secondary-foreground[aria-expanded=true]{color:var(--text)}.aria-invalid\\:border-destructive[aria-invalid=true]{border-color:var(--red)}.aria-invalid\\:ring-0[aria-invalid=true]{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(0px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.aria-invalid\\:ring-2[aria-invalid=true]{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.aria-invalid\\:ring-destructive\\/20[aria-invalid=true]{--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.aria-invalid\\:ring-destructive\\/20[aria-invalid=true]{--tw-ring-color:color-mix(in oklab, var(--red) 20%, transparent)}}.aria-invalid\\:aria-checked\\:border-primary[aria-invalid=true][aria-checked=true]{border-color:var(--accent)}.aria-pressed\\:border-primary-border[aria-pressed=true]{border-color:var(--accent-border)}.aria-pressed\\:bg-primary-soft[aria-pressed=true]{background-color:var(--accent-soft)}.aria-pressed\\:text-primary[aria-pressed=true]{color:var(--accent)}.aria-selected\\:text-foreground[aria-selected=true]{color:var(--text)}.data-inset\\:pl-7\\.5[data-inset]{padding-left:calc(var(--spacing) * 7.5)}.data-placeholder\\:text-muted-foreground[data-placeholder]{color:var(--text-dim)}.data-\\[align-trigger\\=true\\]\\:animate-none[data-align-trigger=true]{animation:none}.data-\\[disabled\\=true\\]\\:pointer-events-none[data-disabled=true]{pointer-events:none}.data-\\[disabled\\=true\\]\\:opacity-50[data-disabled=true]{opacity:.5}.data-\\[kanban-column-dragging\\=true\\]\\:opacity-60[data-kanban-column-dragging=true]{opacity:.6}.data-\\[position\\=popper\\]\\:h-\\(--radix-select-trigger-height\\)[data-position=popper]{height:var(--radix-select-trigger-height)}.data-\\[position\\=popper\\]\\:w-full[data-position=popper]{width:100%}.data-\\[position\\=popper\\]\\:min-w-\\(--radix-select-trigger-width\\)[data-position=popper]{min-width:var(--radix-select-trigger-width)}.data-\\[side\\=bottom\\]\\:inset-x-0[data-side=bottom]{inset-inline:0}.data-\\[side\\=bottom\\]\\:bottom-0[data-side=bottom]{bottom:0}.data-\\[side\\=bottom\\]\\:h-auto[data-side=bottom]{height:auto}.data-\\[side\\=bottom\\]\\:translate-y-1[data-side=bottom]{--tw-translate-y:var(--spacing);translate:var(--tw-translate-x) var(--tw-translate-y)}.data-\\[side\\=bottom\\]\\:border-t[data-side=bottom]{border-top-style:var(--tw-border-style);border-top-width:1px}.data-\\[side\\=bottom\\]\\:slide-in-from-top-2[data-side=bottom]{--tw-enter-translate-y:calc(2 * var(--spacing) * -1)}.data-\\[side\\=left\\]\\:inset-y-0[data-side=left]{inset-block:0}.data-\\[side\\=left\\]\\:left-0[data-side=left]{left:0}.data-\\[side\\=left\\]\\:h-full[data-side=left]{height:100%}.data-\\[side\\=left\\]\\:w-3\\/4[data-side=left]{width:75%}.data-\\[side\\=left\\]\\:-translate-x-1[data-side=left]{--tw-translate-x:calc(var(--spacing) * -1);translate:var(--tw-translate-x) var(--tw-translate-y)}.data-\\[side\\=left\\]\\:border-r[data-side=left]{border-right-style:var(--tw-border-style);border-right-width:1px}.data-\\[side\\=left\\]\\:slide-in-from-right-2[data-side=left]{--tw-enter-translate-x:calc(2 * var(--spacing))}.data-\\[side\\=right\\]\\:inset-y-0[data-side=right]{inset-block:0}.data-\\[side\\=right\\]\\:right-0[data-side=right]{right:0}.data-\\[side\\=right\\]\\:h-full[data-side=right]{height:100%}.data-\\[side\\=right\\]\\:w-3\\/4[data-side=right]{width:75%}.data-\\[side\\=right\\]\\:translate-x-1[data-side=right]{--tw-translate-x:var(--spacing);translate:var(--tw-translate-x) var(--tw-translate-y)}.data-\\[side\\=right\\]\\:border-l[data-side=right]{border-left-style:var(--tw-border-style);border-left-width:1px}.data-\\[side\\=right\\]\\:slide-in-from-left-2[data-side=right]{--tw-enter-translate-x:calc(2 * var(--spacing) * -1)}.data-\\[side\\=top\\]\\:inset-x-0[data-side=top]{inset-inline:0}.data-\\[side\\=top\\]\\:top-0[data-side=top]{top:0}.data-\\[side\\=top\\]\\:h-auto[data-side=top]{height:auto}.data-\\[side\\=top\\]\\:-translate-y-1[data-side=top]{--tw-translate-y:calc(var(--spacing) * -1);translate:var(--tw-translate-x) var(--tw-translate-y)}.data-\\[side\\=top\\]\\:border-b[data-side=top]{border-bottom-style:var(--tw-border-style);border-bottom-width:1px}.data-\\[side\\=top\\]\\:slide-in-from-bottom-2[data-side=top]{--tw-enter-translate-y:calc(2 * var(--spacing))}.data-\\[size\\=default\\]\\:h-7[data-size=default]{height:calc(var(--spacing) * 7)}.data-\\[size\\=lg\\]\\:size-10[data-size=lg]{width:calc(var(--spacing) * 10);height:calc(var(--spacing) * 10)}.data-\\[size\\=sm\\]\\:size-6[data-size=sm]{width:calc(var(--spacing) * 6);height:calc(var(--spacing) * 6)}.data-\\[size\\=sm\\]\\:h-6[data-size=sm]{height:calc(var(--spacing) * 6)}.data-\\[size\\=sm\\]\\:\\[--card-spacing\\:--spacing\\(3\\)\\][data-size=sm]{--card-spacing:calc(var(--spacing) * 3)}:is(.\\*\\:data-\\[slot\\=avatar\\]\\:ring-2>*)[data-slot=avatar]{--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}:is(.\\*\\:data-\\[slot\\=avatar\\]\\:ring-background>*)[data-slot=avatar]{--tw-ring-color:var(--bg)}:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:relative *)[data-slot=kbd]{position:relative}:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:isolate *)[data-slot=kbd]{isolation:isolate}:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:z-50 *)[data-slot=kbd]{z-index:50}:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:rounded-\\[calc\\(var\\(--radius-sm\\)-2px\\)\\] *)[data-slot=kbd]{border-radius:calc(var(--radius-sm) - 2px)}:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:rounded-sm *)[data-slot=kbd]{border-radius:calc(var(--radius) * .6)}:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:bg-muted-foreground\\/10 *)[data-slot=kbd]{background-color:var(--text-dim)}@supports (color:color-mix(in lab, red, red)){:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:bg-muted-foreground\\/10 *)[data-slot=kbd]{background-color:color-mix(in oklab, var(--text-dim) 10%, transparent)}}:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:px-1 *)[data-slot=kbd]{padding-inline:var(--spacing)}:is(.\\*\\*\\:data-\\[slot\\=kbd\\]\\:text-\\[0\\.625rem\\] *)[data-slot=kbd]{font-size:.625rem}:is(.\\*\\:data-\\[slot\\=select-value\\]\\:line-clamp-1>*)[data-slot=select-value]{-webkit-line-clamp:1;-webkit-box-orient:vertical;display:-webkit-box;overflow:hidden}:is(.\\*\\:data-\\[slot\\=select-value\\]\\:flex>*)[data-slot=select-value]{display:flex}:is(.\\*\\:data-\\[slot\\=select-value\\]\\:items-center>*)[data-slot=select-value]{align-items:center}:is(.\\*\\:data-\\[slot\\=select-value\\]\\:gap-1\\.5>*)[data-slot=select-value]{gap:calc(var(--spacing) * 1.5)}.data-\\[state\\=closed\\]\\:overflow-hidden[data-state=closed]{overflow:hidden}.data-\\[state\\=delayed-open\\]\\:animate-in[data-state=delayed-open]{animation:enter var(--tw-animation-duration,var(--tw-duration,.15s)) var(--tw-ease,ease) var(--tw-animation-delay,0s) var(--tw-animation-iteration-count,1) var(--tw-animation-direction,normal) var(--tw-animation-fill-mode,none)}.data-\\[state\\=delayed-open\\]\\:fade-in-0[data-state=delayed-open]{--tw-enter-opacity:0}.data-\\[state\\=delayed-open\\]\\:zoom-in-95[data-state=delayed-open]{--tw-enter-scale:.95}.data-\\[state\\=instant-open\\]\\:animate-in[data-state=instant-open]{animation:enter var(--tw-animation-duration,var(--tw-duration,.15s)) var(--tw-ease,ease) var(--tw-animation-delay,0s) var(--tw-animation-iteration-count,1) var(--tw-animation-direction,normal) var(--tw-animation-fill-mode,none)}.data-\\[state\\=instant-open\\]\\:fade-in-0[data-state=instant-open]{--tw-enter-opacity:0}.data-\\[state\\=instant-open\\]\\:zoom-in-95[data-state=instant-open]{--tw-enter-scale:.95}.data-\\[variant\\=destructive\\]\\:text-destructive[data-variant=destructive]{color:var(--red)}.data-\\[variant\\=destructive\\]\\:focus\\:bg-destructive\\/10[data-variant=destructive]:focus{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.data-\\[variant\\=destructive\\]\\:focus\\:bg-destructive\\/10[data-variant=destructive]:focus{background-color:color-mix(in oklab, var(--red) 10%, transparent)}}.data-\\[variant\\=destructive\\]\\:focus\\:text-destructive[data-variant=destructive]:focus{color:var(--red)}@supports ((-webkit-backdrop-filter:var(--tw)) or (backdrop-filter:var(--tw))){.supports-backdrop-filter\\:backdrop-blur-xs{--tw-backdrop-blur:blur(var(--blur-xs));-webkit-backdrop-filter:var(--tw-backdrop-blur, ) var(--tw-backdrop-brightness, ) var(--tw-backdrop-contrast, ) var(--tw-backdrop-grayscale, ) var(--tw-backdrop-hue-rotate, ) var(--tw-backdrop-invert, ) var(--tw-backdrop-opacity, ) var(--tw-backdrop-saturate, ) var(--tw-backdrop-sepia, );backdrop-filter:var(--tw-backdrop-blur, ) var(--tw-backdrop-brightness, ) var(--tw-backdrop-contrast, ) var(--tw-backdrop-grayscale, ) var(--tw-backdrop-hue-rotate, ) var(--tw-backdrop-invert, ) var(--tw-backdrop-opacity, ) var(--tw-backdrop-saturate, ) var(--tw-backdrop-sepia, )}}@media not all and (min-width:820px){.max-\\[820px\\]\\:fixed{position:fixed}.max-\\[820px\\]\\:static{position:static}.max-\\[820px\\]\\:inset-0{inset:0}.max-\\[820px\\]\\:inset-x-0{inset-inline:0}.max-\\[820px\\]\\:bottom-0{bottom:0}.max-\\[820px\\]\\:z-40{z-index:40}.max-\\[820px\\]\\:order-1{order:1}.max-\\[820px\\]\\:order-2{order:2}.max-\\[820px\\]\\:order-3{order:3}.max-\\[820px\\]\\:order-4{order:4}.max-\\[820px\\]\\:order-5{order:5}.max-\\[820px\\]\\:order-first{order:-9999}.max-\\[820px\\]\\:m-0{margin:0}.max-\\[820px\\]\\:flex{display:flex}.max-\\[820px\\]\\:hidden{display:none}.max-\\[820px\\]\\:inline-flex{display:inline-flex}.max-\\[820px\\]\\:size-11{width:calc(var(--spacing) * 11);height:calc(var(--spacing) * 11)}.max-\\[820px\\]\\:h-10{height:calc(var(--spacing) * 10)}.max-\\[820px\\]\\:h-11{height:calc(var(--spacing) * 11)}.max-\\[820px\\]\\:h-\\[34px\\]{height:34px}.max-\\[820px\\]\\:h-\\[38px\\]{height:38px}.max-\\[820px\\]\\:h-\\[100dvh\\]{height:100dvh}.max-\\[820px\\]\\:min-h-12{min-height:calc(var(--spacing) * 12)}.max-\\[820px\\]\\:min-h-\\[44px\\]{min-height:44px}.max-\\[820px\\]\\:min-h-\\[88px\\]{min-height:88px}.max-\\[820px\\]\\:w-auto{width:auto}.max-\\[820px\\]\\:w-full{width:100%}.max-\\[820px\\]\\:flex-\\[3_1_0\\]{flex:3 1 0}.max-\\[820px\\]\\:flex-\\[4_1_0\\]{flex:4 1 0}.max-\\[820px\\]\\:flex-none{flex:none}.max-\\[820px\\]\\:\\[scroll-snap-type\\:x_proximity\\]{scroll-snap-type:x proximity}.max-\\[820px\\]\\:\\[scroll-snap-align\\:start\\]{scroll-snap-align:start}.max-\\[820px\\]\\:\\[scroll-snap-stop\\:always\\]{scroll-snap-stop:always}.max-\\[820px\\]\\:\\[scroll-padding-left\\:8px\\]{scroll-padding-left:8px}.max-\\[820px\\]\\:\\[scrollbar-width\\:none\\]{scrollbar-width:none}.max-\\[820px\\]\\:grid-cols-1{grid-template-columns:repeat(1,minmax(0,1fr))}.max-\\[820px\\]\\:grid-cols-\\[64px_minmax\\(0\\,1fr\\)\\]{grid-template-columns:64px minmax(0,1fr)}.max-\\[820px\\]\\:flex-nowrap{flex-wrap:nowrap}.max-\\[820px\\]\\:justify-end{justify-content:flex-end}.max-\\[820px\\]\\:gap-0{gap:0}.max-\\[820px\\]\\:gap-1\\.5{gap:calc(var(--spacing) * 1.5)}.max-\\[820px\\]\\:gap-2{gap:calc(var(--spacing) * 2)}.max-\\[820px\\]\\:gap-3\\.5{gap:calc(var(--spacing) * 3.5)}.max-\\[820px\\]\\:gap-4{gap:calc(var(--spacing) * 4)}.max-\\[820px\\]\\:overflow-hidden{overflow:hidden}.max-\\[820px\\]\\:\\[overscroll-behavior-x\\:contain\\]{overscroll-behavior-x:contain}.max-\\[820px\\]\\:border{border-style:var(--tw-border-style);border-width:1px}.max-\\[820px\\]\\:border-t{border-top-style:var(--tw-border-style);border-top-width:1px}.max-\\[820px\\]\\:border-b{border-bottom-style:var(--tw-border-style);border-bottom-width:1px}.max-\\[820px\\]\\:border-l-0{border-left-style:var(--tw-border-style);border-left-width:0}.max-\\[820px\\]\\:border-border{border-color:var(--border)}.max-\\[820px\\]\\:bg-background{background-color:var(--bg)}.max-\\[820px\\]\\:bg-card{background-color:var(--bg-elev)}.max-\\[820px\\]\\:bg-secondary{background-color:var(--bg-elev-2)}.max-\\[820px\\]\\:bg-none{background-image:none}.max-\\[820px\\]\\:p-0{padding:0}.max-\\[820px\\]\\:p-3{padding:calc(var(--spacing) * 3)}.max-\\[820px\\]\\:p-\\[4px_6px_4px_10px\\]{padding:4px 6px 4px 10px}.max-\\[820px\\]\\:p-\\[10px_8px_12px\\]{padding:10px 8px 12px}.max-\\[820px\\]\\:p-\\[16px_16px_24px\\]{padding:16px 16px 24px}.max-\\[820px\\]\\:px-2\\.5{padding-inline:calc(var(--spacing) * 2.5)}.max-\\[820px\\]\\:px-3{padding-inline:calc(var(--spacing) * 3)}.max-\\[820px\\]\\:px-3\\.5{padding-inline:calc(var(--spacing) * 3.5)}.max-\\[820px\\]\\:py-1\\.5{padding-block:calc(var(--spacing) * 1.5)}.max-\\[820px\\]\\:py-2{padding-block:calc(var(--spacing) * 2)}.max-\\[820px\\]\\:pt-1{padding-top:var(--spacing)}.max-\\[820px\\]\\:pt-\\[env\\(safe-area-inset-top\\,0px\\)\\]{padding-top:env(safe-area-inset-top,0px)}.max-\\[820px\\]\\:pr-\\[34px\\]{padding-right:34px}.max-\\[820px\\]\\:pb-3\\.5{padding-bottom:calc(var(--spacing) * 3.5)}.max-\\[820px\\]\\:pb-\\[calc\\(8px\\+env\\(safe-area-inset-bottom\\,0px\\)\\)\\]{padding-bottom:calc(8px + env(safe-area-inset-bottom,0px))}.max-\\[820px\\]\\:pb-\\[calc\\(96px\\+env\\(safe-area-inset-bottom\\,0px\\)\\)\\]{padding-bottom:calc(96px + env(safe-area-inset-bottom,0px))}.max-\\[820px\\]\\:text-base{font-size:var(--text-base);line-height:var(--tw-leading,var(--text-base--line-height))}.max-\\[820px\\]\\:text-xs{font-size:var(--text-xs);line-height:var(--tw-leading,var(--text-xs--line-height))}.max-\\[820px\\]\\:text-\\[11\\.5px\\]{font-size:11.5px}.max-\\[820px\\]\\:text-\\[11px\\]{font-size:11px}.max-\\[820px\\]\\:text-\\[12\\.5px\\]{font-size:12.5px}.max-\\[820px\\]\\:text-\\[13px\\]{font-size:13px}.max-\\[820px\\]\\:text-\\[15\\.5px\\]{font-size:15.5px}.max-\\[820px\\]\\:text-\\[18px\\]{font-size:18px}.max-\\[820px\\]\\:leading-\\[1\\.55\\]{--tw-leading:1.55;line-height:1.55}.max-\\[820px\\]\\:leading-\\[1\\.65\\]{--tw-leading:1.65;line-height:1.65}.max-\\[820px\\]\\:opacity-100{opacity:1}}@media not all and (min-width:640px){.max-\\[640px\\]\\:hidden{display:none}.max-\\[640px\\]\\:\\[scroll-snap-type\\:x_mandatory\\]{scroll-snap-type:x mandatory}.max-\\[640px\\]\\:p-\\[14px_12px_20px\\]{padding:14px 12px 20px}.max-\\[640px\\]\\:px-1\\.5{padding-inline:calc(var(--spacing) * 1.5)}.max-\\[640px\\]\\:px-2{padding-inline:calc(var(--spacing) * 2)}}@media (min-width:40rem){.sm\\:max-w-\\[420px\\]{max-width:420px}.sm\\:max-w-\\[440px\\]{max-width:440px}.sm\\:max-w-\\[560px\\]{max-width:560px}.sm\\:max-w-sm{max-width:var(--container-sm)}.sm\\:flex-row{flex-direction:row}.sm\\:justify-end{justify-content:flex-end}.data-\\[side\\=left\\]\\:sm\\:max-w-sm[data-side=left],.data-\\[side\\=right\\]\\:sm\\:max-w-sm[data-side=right]{max-width:var(--container-sm)}}@media (min-width:48rem){.md\\:text-xs\\/relaxed{font-size:var(--text-xs);line-height:var(--leading-relaxed)}}.dark\\:border-secondary:where([data-theme=dark] *,[data-theme=dark]){border-color:var(--bg-elev-2)}.dark\\:bg-card:where([data-theme=dark] *,[data-theme=dark]){background-color:var(--bg-elev)}.dark\\:bg-destructive\\/20:where([data-theme=dark] *,[data-theme=dark]){background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:bg-destructive\\/20:where([data-theme=dark] *,[data-theme=dark]){background-color:color-mix(in oklab, var(--red) 20%, transparent)}}.dark\\:bg-input\\/30:where([data-theme=dark] *,[data-theme=dark]){background-color:var(--border-strong)}@supports (color:color-mix(in lab, red, red)){.dark\\:bg-input\\/30:where([data-theme=dark] *,[data-theme=dark]){background-color:color-mix(in oklab, var(--border-strong) 30%, transparent)}}.dark\\:bg-secondary:where([data-theme=dark] *,[data-theme=dark]){background-color:var(--bg-elev-2)}.dark\\:bg-transparent:where([data-theme=dark] *,[data-theme=dark]){background-color:#0000}.dark\\:after\\:mix-blend-lighten:where([data-theme=dark] *,[data-theme=dark]):after{content:var(--tw-content);mix-blend-mode:lighten}@media (hover:hover){.dark\\:hover\\:bg-destructive\\/30:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:hover\\:bg-destructive\\/30:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:color-mix(in oklab, var(--red) 30%, transparent)}}.dark\\:hover\\:bg-input\\/50:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:var(--border-strong)}@supports (color:color-mix(in lab, red, red)){.dark\\:hover\\:bg-input\\/50:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:color-mix(in oklab, var(--border-strong) 50%, transparent)}}.dark\\:hover\\:bg-muted\\/50:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:var(--bg-elev-2)}@supports (color:color-mix(in lab, red, red)){.dark\\:hover\\:bg-muted\\/50:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:color-mix(in oklab, var(--bg-elev-2) 50%, transparent)}}.dark\\:hover\\:bg-transparent:where([data-theme=dark] *,[data-theme=dark]):hover{background-color:#0000}}.dark\\:focus-visible\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark]):focus-visible{--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:focus-visible\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark]):focus-visible{--tw-ring-color:color-mix(in oklab, var(--red) 40%, transparent)}}.dark\\:aria-invalid\\:border-destructive\\/50:where([data-theme=dark] *,[data-theme=dark])[aria-invalid=true]{border-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:aria-invalid\\:border-destructive\\/50:where([data-theme=dark] *,[data-theme=dark])[aria-invalid=true]{border-color:color-mix(in oklab, var(--red) 50%, transparent)}}.dark\\:aria-invalid\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark])[aria-invalid=true]{--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:aria-invalid\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark])[aria-invalid=true]{--tw-ring-color:color-mix(in oklab, var(--red) 40%, transparent)}}.dark\\:data-\\[variant\\=destructive\\]\\:focus\\:bg-destructive\\/20:where([data-theme=dark] *,[data-theme=dark])[data-variant=destructive]:focus{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:data-\\[variant\\=destructive\\]\\:focus\\:bg-destructive\\/20:where([data-theme=dark] *,[data-theme=dark])[data-variant=destructive]:focus{background-color:color-mix(in oklab, var(--red) 20%, transparent)}}.data-open\\:animate-in:where([data-state=open]),.data-open\\:animate-in:where([data-open]:not([data-open=false])){animation:enter var(--tw-animation-duration,var(--tw-duration,.15s)) var(--tw-ease,ease) var(--tw-animation-delay,0s) var(--tw-animation-iteration-count,1) var(--tw-animation-direction,normal) var(--tw-animation-fill-mode,none)}.data-open\\:bg-accent:where([data-state=open]),.data-open\\:bg-accent:where([data-open]:not([data-open=false])){background-color:var(--bg-hover)}.data-open\\:text-accent-foreground:where([data-state=open]),.data-open\\:text-accent-foreground:where([data-open]:not([data-open=false])){color:var(--text)}.data-open\\:fade-in-0:where([data-state=open]),.data-open\\:fade-in-0:where([data-open]:not([data-open=false])){--tw-enter-opacity:0}.data-open\\:zoom-in-95:where([data-state=open]),.data-open\\:zoom-in-95:where([data-open]:not([data-open=false])){--tw-enter-scale:.95}.data-\\[side\\=bottom\\]\\:data-open\\:slide-in-from-bottom-10[data-side=bottom]:where([data-state=open]),.data-\\[side\\=bottom\\]\\:data-open\\:slide-in-from-bottom-10[data-side=bottom]:where([data-open]:not([data-open=false])){--tw-enter-translate-y:calc(.1 * 100%)}.data-\\[side\\=left\\]\\:data-open\\:slide-in-from-left-10[data-side=left]:where([data-state=open]),.data-\\[side\\=left\\]\\:data-open\\:slide-in-from-left-10[data-side=left]:where([data-open]:not([data-open=false])){--tw-enter-translate-x:calc(.1 * -100%)}.data-\\[side\\=right\\]\\:data-open\\:slide-in-from-right-10[data-side=right]:where([data-state=open]),.data-\\[side\\=right\\]\\:data-open\\:slide-in-from-right-10[data-side=right]:where([data-open]:not([data-open=false])){--tw-enter-translate-x:calc(.1 * 100%)}.data-\\[side\\=top\\]\\:data-open\\:slide-in-from-top-10[data-side=top]:where([data-state=open]),.data-\\[side\\=top\\]\\:data-open\\:slide-in-from-top-10[data-side=top]:where([data-open]:not([data-open=false])){--tw-enter-translate-y:calc(.1 * -100%)}.data-closed\\:animate-out:where([data-state=closed]),.data-closed\\:animate-out:where([data-closed]:not([data-closed=false])){animation:exit var(--tw-animation-duration,var(--tw-duration,.15s)) var(--tw-ease,ease) var(--tw-animation-delay,0s) var(--tw-animation-iteration-count,1) var(--tw-animation-direction,normal) var(--tw-animation-fill-mode,none)}.data-closed\\:fade-out-0:where([data-state=closed]),.data-closed\\:fade-out-0:where([data-closed]:not([data-closed=false])){--tw-exit-opacity:0}.data-closed\\:zoom-out-95:where([data-state=closed]),.data-closed\\:zoom-out-95:where([data-closed]:not([data-closed=false])){--tw-exit-scale:.95}.data-\\[side\\=bottom\\]\\:data-closed\\:slide-out-to-bottom-10[data-side=bottom]:where([data-state=closed]),.data-\\[side\\=bottom\\]\\:data-closed\\:slide-out-to-bottom-10[data-side=bottom]:where([data-closed]:not([data-closed=false])){--tw-exit-translate-y:calc(.1 * 100%)}.data-\\[side\\=left\\]\\:data-closed\\:slide-out-to-left-10[data-side=left]:where([data-state=closed]),.data-\\[side\\=left\\]\\:data-closed\\:slide-out-to-left-10[data-side=left]:where([data-closed]:not([data-closed=false])){--tw-exit-translate-x:calc(.1 * -100%)}.data-\\[side\\=right\\]\\:data-closed\\:slide-out-to-right-10[data-side=right]:where([data-state=closed]),.data-\\[side\\=right\\]\\:data-closed\\:slide-out-to-right-10[data-side=right]:where([data-closed]:not([data-closed=false])){--tw-exit-translate-x:calc(.1 * 100%)}.data-\\[side\\=top\\]\\:data-closed\\:slide-out-to-top-10[data-side=top]:where([data-state=closed]),.data-\\[side\\=top\\]\\:data-closed\\:slide-out-to-top-10[data-side=top]:where([data-closed]:not([data-closed=false])){--tw-exit-translate-y:calc(.1 * -100%)}.data-checked\\:border-primary:where([data-state=checked]),.data-checked\\:border-primary:where([data-checked]:not([data-checked=false])){border-color:var(--accent)}.data-checked\\:bg-primary:where([data-state=checked]),.data-checked\\:bg-primary:where([data-checked]:not([data-checked=false])){background-color:var(--accent)}.data-checked\\:text-primary-foreground:where([data-state=checked]),.data-checked\\:text-primary-foreground:where([data-checked]:not([data-checked=false])){color:var(--accent-contrast)}:is(:where(.group\\/field-label):has(:focus-visible) .group-has-\\[\\:focus-visible\\]\\/field-label\\:data-checked\\:border-primary):where([data-state=checked]),:is(:where(.group\\/field-label):has(:focus-visible) .group-has-\\[\\:focus-visible\\]\\/field-label\\:data-checked\\:border-primary):where([data-checked]:not([data-checked=false])){border-color:var(--accent)}.dark\\:data-checked\\:bg-primary:where([data-theme=dark] *,[data-theme=dark]):where([data-state=checked]),.dark\\:data-checked\\:bg-primary:where([data-theme=dark] *,[data-theme=dark]):where([data-checked]:not([data-checked=false])){background-color:var(--accent)}.data-selected\\:bg-muted:where([data-selected=true]){background-color:var(--bg-elev-2)}.data-selected\\:text-foreground:where([data-selected=true]){color:var(--text)}.data-disabled\\:pointer-events-none:where([data-disabled=true]),.data-disabled\\:pointer-events-none:where([data-disabled]:not([data-disabled=false])){pointer-events:none}.data-disabled\\:opacity-50:where([data-disabled=true]),.data-disabled\\:opacity-50:where([data-disabled]:not([data-disabled=false])){opacity:.5}.\\[\\&_code\\]\\:rounded-sm code{border-radius:calc(var(--radius) * .6)}.\\[\\&_code\\]\\:bg-\\[var\\(--bg-active\\)\\] code{background-color:var(--bg-active)}.\\[\\&_code\\]\\:px-1 code{padding-inline:var(--spacing)}.\\[\\&_code\\]\\:py-px code{padding-block:1px}.\\[\\&_code\\]\\:font-mono code{font-family:var(--mono)}.\\[\\&_code\\]\\:text-\\[11px\\] code{font-size:11px}.\\[\\&_code\\]\\:text-foreground code{color:var(--text)}.\\[\\&_p\\]\\:m-0 p{margin:0}.\\[\\&_p\\]\\:max-w-\\[46ch\\] p{max-width:46ch}.\\[\\&_svg\\]\\:pointer-events-none svg{pointer-events:none}.\\[\\&_svg\\]\\:shrink-0 svg{flex-shrink:0}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-2\\.5 svg:not([class*=size-]){width:calc(var(--spacing) * 2.5);height:calc(var(--spacing) * 2.5)}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-3 svg:not([class*=size-]){width:calc(var(--spacing) * 3);height:calc(var(--spacing) * 3)}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-3\\.5 svg:not([class*=size-]){width:calc(var(--spacing) * 3.5);height:calc(var(--spacing) * 3.5)}.\\[\\&_svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-4 svg:not([class*=size-]){width:calc(var(--spacing) * 4);height:calc(var(--spacing) * 4)}.\\[\\.border-b\\]\\:pb-\\(--card-spacing\\).border-b{padding-bottom:var(--card-spacing)}.\\[\\.border-b\\]\\:pb-2.border-b{padding-bottom:calc(var(--spacing) * 2)}.\\[\\.border-t\\]\\:pt-\\(--card-spacing\\).border-t{padding-top:var(--card-spacing)}.\\[\\.border-t\\]\\:pt-2.border-t{padding-top:calc(var(--spacing) * 2)}:is(.\\*\\*\\:\\[\\[cmdk-group-heading\\]\\]\\:px-2\\.5 *)[cmdk-group-heading]{padding-inline:calc(var(--spacing) * 2.5)}:is(.\\*\\*\\:\\[\\[cmdk-group-heading\\]\\]\\:py-1\\.5 *)[cmdk-group-heading]{padding-block:calc(var(--spacing) * 1.5)}:is(.\\*\\*\\:\\[\\[cmdk-group-heading\\]\\]\\:text-xs *)[cmdk-group-heading]{font-size:var(--text-xs);line-height:var(--tw-leading,var(--text-xs--line-height))}:is(.\\*\\*\\:\\[\\[cmdk-group-heading\\]\\]\\:font-medium *)[cmdk-group-heading]{--tw-font-weight:var(--font-weight-medium);font-weight:var(--font-weight-medium)}:is(.\\*\\*\\:\\[\\[cmdk-group-heading\\]\\]\\:text-muted-foreground *)[cmdk-group-heading]{color:var(--text-dim)}:is(.\\*\\:\\[a\\]\\:underline>*):is(a){text-decoration-line:underline}:is(.\\*\\:\\[a\\]\\:underline-offset-3>*):is(a){text-underline-offset:3px}@media (hover:hover){.\\[a\\]\\:hover\\:bg-destructive\\/20:is(a):hover{background-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.\\[a\\]\\:hover\\:bg-destructive\\/20:is(a):hover{background-color:color-mix(in oklab, var(--red) 20%, transparent)}}.\\[a\\]\\:hover\\:bg-muted:is(a):hover{background-color:var(--bg-elev-2)}.\\[a\\]\\:hover\\:bg-primary\\/80:is(a):hover{background-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.\\[a\\]\\:hover\\:bg-primary\\/80:is(a):hover{background-color:color-mix(in oklab, var(--accent) 80%, transparent)}}.\\[a\\]\\:hover\\:bg-secondary\\/80:is(a):hover{background-color:var(--bg-elev-2)}@supports (color:color-mix(in lab, red, red)){.\\[a\\]\\:hover\\:bg-secondary\\/80:is(a):hover{background-color:color-mix(in oklab, var(--bg-elev-2) 80%, transparent)}}.\\[a\\]\\:hover\\:text-muted-foreground:is(a):hover{color:var(--text-dim)}:is(.\\*\\:\\[a\\]\\:hover\\:text-foreground>*):is(a):hover{color:var(--text)}}:is(.\\*\\:\\[img\\:first-child\\]\\:rounded-t-lg>*):is(img:first-child){border-top-left-radius:var(--radius);border-top-right-radius:var(--radius)}:is(.\\*\\:\\[img\\:last-child\\]\\:rounded-b-lg>*):is(img:last-child){border-bottom-right-radius:var(--radius);border-bottom-left-radius:var(--radius)}:is(.\\*\\:\\[span\\]\\:last\\:flex>*):is(span):last-child{display:flex}:is(.\\*\\:\\[span\\]\\:last\\:items-center>*):is(span):last-child{align-items:center}:is(.\\*\\:\\[span\\]\\:last\\:gap-2>*):is(span):last-child{gap:calc(var(--spacing) * 2)}:is(.data-\\[variant\\=destructive\\]\\:\\*\\:\\[svg\\]\\:text-destructive[data-variant=destructive]>*):is(svg){color:var(--red)}:is(.data-selected\\:\\*\\:\\[svg\\]\\:text-foreground:where([data-selected=true])>*):is(svg){color:var(--text)}.has-\\[\\[data-slot\\=input-group-control\\]\\:focus-visible\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\=input-group-control\\]\\:focus-visible\\)\\)\\]\\:border-ring:has([data-slot=input-group-control]:focus-visible):not(:has([popover] [data-slot=input-group-control]:focus-visible)){border-color:var(--accent)}.has-\\[\\[data-slot\\=input-group-control\\]\\:focus-visible\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\=input-group-control\\]\\:focus-visible\\)\\)\\]\\:ring-2:has([data-slot=input-group-control]:focus-visible):not(:has([popover] [data-slot=input-group-control]:focus-visible)){--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.has-\\[\\[data-slot\\=input-group-control\\]\\:focus-visible\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\=input-group-control\\]\\:focus-visible\\)\\)\\]\\:ring-ring\\/30:has([data-slot=input-group-control]:focus-visible):not(:has([popover] [data-slot=input-group-control]:focus-visible)){--tw-ring-color:var(--accent)}@supports (color:color-mix(in lab, red, red)){.has-\\[\\[data-slot\\=input-group-control\\]\\:focus-visible\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\=input-group-control\\]\\:focus-visible\\)\\)\\]\\:ring-ring\\/30:has([data-slot=input-group-control]:focus-visible):not(:has([popover] [data-slot=input-group-control]:focus-visible)){--tw-ring-color:color-mix(in oklab, var(--accent) 30%, transparent)}}.has-\\[\\[data-slot\\]\\[aria-invalid\\=true\\]\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\]\\[aria-invalid\\=true\\]\\)\\)\\]\\:border-destructive:has([data-slot][aria-invalid=true]):not(:has([popover] [data-slot][aria-invalid=true])){border-color:var(--red)}.has-\\[\\[data-slot\\]\\[aria-invalid\\=true\\]\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\]\\[aria-invalid\\=true\\]\\)\\)\\]\\:ring-2:has([data-slot][aria-invalid=true]):not(:has([popover] [data-slot][aria-invalid=true])){--tw-ring-shadow:var(--tw-ring-inset, ) 0 0 0 calc(2px + var(--tw-ring-offset-width)) var(--tw-ring-color,currentcolor);box-shadow:var(--tw-inset-shadow), var(--tw-inset-ring-shadow), var(--tw-ring-offset-shadow), var(--tw-ring-shadow), var(--tw-shadow)}.has-\\[\\[data-slot\\]\\[aria-invalid\\=true\\]\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\]\\[aria-invalid\\=true\\]\\)\\)\\]\\:ring-destructive\\/20:has([data-slot][aria-invalid=true]):not(:has([popover] [data-slot][aria-invalid=true])){--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.has-\\[\\[data-slot\\]\\[aria-invalid\\=true\\]\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\]\\[aria-invalid\\=true\\]\\)\\)\\]\\:ring-destructive\\/20:has([data-slot][aria-invalid=true]):not(:has([popover] [data-slot][aria-invalid=true])){--tw-ring-color:color-mix(in oklab, var(--red) 20%, transparent)}}.dark\\:has-\\[\\[data-slot\\]\\[aria-invalid\\=true\\]\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\]\\[aria-invalid\\=true\\]\\)\\)\\]\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark]):has([data-slot][aria-invalid=true]):not(:has([popover] [data-slot][aria-invalid=true])){--tw-ring-color:var(--red)}@supports (color:color-mix(in lab, red, red)){.dark\\:has-\\[\\[data-slot\\]\\[aria-invalid\\=true\\]\\]\\:\\[\\&\\:not\\(\\:has\\(\\[popover\\]_\\[data-slot\\]\\[aria-invalid\\=true\\]\\)\\)\\]\\:ring-destructive\\/40:where([data-theme=dark] *,[data-theme=dark]):has([data-slot][aria-invalid=true]):not(:has([popover] [data-slot][aria-invalid=true])){--tw-ring-color:color-mix(in oklab, var(--red) 40%, transparent)}}.\\[\\&\\>\\[data-slot\\=progress-indicator\\]\\]\\:bg-primary>[data-slot=progress-indicator]{background-color:var(--accent)}.\\[\\&\\>a\\]\\:underline>a{text-decoration-line:underline}.\\[\\&\\>a\\]\\:underline-offset-4>a{text-underline-offset:4px}.\\[\\&\\>a\\:hover\\]\\:text-primary>a:hover{color:var(--accent)}.has-\\[\\>\\[data-align\\=block-end\\]\\]\\:\\[\\&\\>input\\]\\:pt-3:has(>[data-align=block-end])>input{padding-top:calc(var(--spacing) * 3)}.has-\\[\\>\\[data-align\\=block-start\\]\\]\\:\\[\\&\\>input\\]\\:pb-3:has(>[data-align=block-start])>input{padding-bottom:calc(var(--spacing) * 3)}.has-\\[\\>\\[data-align\\=inline-end\\]\\]\\:\\[\\&\\>input\\]\\:pr-1\\.5:has(>[data-align=inline-end])>input{padding-right:calc(var(--spacing) * 1.5)}.has-\\[\\>\\[data-align\\=inline-start\\]\\]\\:\\[\\&\\>input\\]\\:pl-1\\.5:has(>[data-align=inline-start])>input{padding-left:calc(var(--spacing) * 1.5)}.\\[\\&\\>svg\\]\\:pointer-events-none>svg{pointer-events:none}.\\[\\&\\>svg\\]\\:size-2\\.5\\!>svg{width:calc(var(--spacing) * 2.5)!important;height:calc(var(--spacing) * 2.5)!important}.\\[\\&\\>svg\\]\\:size-3\\.5>svg{width:calc(var(--spacing) * 3.5);height:calc(var(--spacing) * 3.5)}.\\[\\&\\>svg\\]\\:size-4>svg{width:calc(var(--spacing) * 4);height:calc(var(--spacing) * 4)}:is(:where(.group\\/avatar-group):has([data-size=lg]) .group-has-data-\\[size\\=lg\\]\\/avatar-group\\:\\[\\&\\>svg\\]\\:size-5)>svg{width:calc(var(--spacing) * 5);height:calc(var(--spacing) * 5)}:is(:where(.group\\/avatar-group):has([data-size=sm]) .group-has-data-\\[size\\=sm\\]\\/avatar-group\\:\\[\\&\\>svg\\]\\:size-3)>svg{width:calc(var(--spacing) * 3);height:calc(var(--spacing) * 3)}:is(:where(.group\\/avatar)[data-size=default] .group-data-\\[size\\=default\\]\\/avatar\\:\\[\\&\\>svg\\]\\:size-2)>svg,:is(:where(.group\\/avatar)[data-size=lg] .group-data-\\[size\\=lg\\]\\/avatar\\:\\[\\&\\>svg\\]\\:size-2)>svg{width:calc(var(--spacing) * 2);height:calc(var(--spacing) * 2)}:is(:where(.group\\/avatar)[data-size=sm] .group-data-\\[size\\=sm\\]\\/avatar\\:\\[\\&\\>svg\\]\\:hidden)>svg{display:none}.\\[\\&\\>svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-3>svg:not([class*=size-]){width:calc(var(--spacing) * 3);height:calc(var(--spacing) * 3)}.\\[\\&\\>svg\\:not\\(\\[class\\*\\=\\'size-\\'\\]\\)\\]\\:size-3\\.5>svg:not([class*=size-]){width:calc(var(--spacing) * 3.5);height:calc(var(--spacing) * 3.5)}@media (hover:none){.\\[\\@media\\(hover\\:none\\)\\]\\:opacity-100{opacity:1}}}@property --tw-animation-delay{syntax:\"*\";inherits:false;initial-value:0s}@property --tw-animation-direction{syntax:\"*\";inherits:false;initial-value:normal}@property --tw-animation-duration{syntax:\"*\";inherits:false}@property --tw-animation-fill-mode{syntax:\"*\";inherits:false;initial-value:none}@property --tw-animation-iteration-count{syntax:\"*\";inherits:false;initial-value:1}@property --tw-enter-blur{syntax:\"*\";inherits:false}@property --tw-enter-opacity{syntax:\"*\";inherits:false;initial-value:1}@property --tw-enter-rotate{syntax:\"<angle>\";inherits:false;initial-value:0deg}@property --tw-enter-scale{syntax:\"<number>|<percentage>\";inherits:false;initial-value:1}@property --tw-enter-translate-x{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --tw-enter-translate-y{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --tw-exit-blur{syntax:\"*\";inherits:false}@property --tw-exit-opacity{syntax:\"*\";inherits:false;initial-value:1}@property --tw-exit-rotate{syntax:\"<angle>\";inherits:false;initial-value:0deg}@property --tw-exit-scale{syntax:\"<number>|<percentage>\";inherits:false;initial-value:1}@property --tw-exit-translate-x{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --tw-exit-translate-y{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-t{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-b{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-s{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-e{syntax:\"<length-percentage>\";inherits:false;initial-value:0}@property --scroll-fade-mask{syntax:\"*\";inherits:false}@property --shimmer-angle{syntax:\"<angle>\";inherits:true;initial-value:20deg}@property --shimmer-image{syntax:\"*\";inherits:false}@property --shimmer-text-fill{syntax:\"*\";inherits:false}@media (prefers-reduced-motion:reduce){.shimmer{-webkit-text-fill-color:currentColor;background-image:none;animation:none}}@property --tw-translate-x{syntax:\"*\";inherits:false;initial-value:0}@property --tw-translate-y{syntax:\"*\";inherits:false;initial-value:0}@property --tw-translate-z{syntax:\"*\";inherits:false;initial-value:0}@property --tw-rotate-x{syntax:\"*\";inherits:false}@property --tw-rotate-y{syntax:\"*\";inherits:false}@property --tw-rotate-z{syntax:\"*\";inherits:false}@property --tw-skew-x{syntax:\"*\";inherits:false}@property --tw-skew-y{syntax:\"*\";inherits:false}@property --tw-pan-x{syntax:\"*\";inherits:false}@property --tw-pan-y{syntax:\"*\";inherits:false}@property --tw-pinch-zoom{syntax:\"*\";inherits:false}@property --tw-space-x-reverse{syntax:\"*\";inherits:false;initial-value:0}@property --tw-border-style{syntax:\"*\";inherits:false;initial-value:solid}@property --tw-leading{syntax:\"*\";inherits:false}@property --tw-font-weight{syntax:\"*\";inherits:false}@property --tw-tracking{syntax:\"*\";inherits:false}@property --tw-ordinal{syntax:\"*\";inherits:false}@property --tw-slashed-zero{syntax:\"*\";inherits:false}@property --tw-numeric-figure{syntax:\"*\";inherits:false}@property --tw-numeric-spacing{syntax:\"*\";inherits:false}@property --tw-numeric-fraction{syntax:\"*\";inherits:false}@property --tw-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-shadow-color{syntax:\"*\";inherits:false}@property --tw-shadow-alpha{syntax:\"<percentage>\";inherits:false;initial-value:100%}@property --tw-inset-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-inset-shadow-color{syntax:\"*\";inherits:false}@property --tw-inset-shadow-alpha{syntax:\"<percentage>\";inherits:false;initial-value:100%}@property --tw-ring-color{syntax:\"*\";inherits:false}@property --tw-ring-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-inset-ring-color{syntax:\"*\";inherits:false}@property --tw-inset-ring-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-ring-inset{syntax:\"*\";inherits:false}@property --tw-ring-offset-width{syntax:\"<length>\";inherits:false;initial-value:0}@property --tw-ring-offset-color{syntax:\"*\";inherits:false;initial-value:#fff}@property --tw-ring-offset-shadow{syntax:\"*\";inherits:false;initial-value:0 0 #0000}@property --tw-outline-style{syntax:\"*\";inherits:false;initial-value:solid}@property --tw-blur{syntax:\"*\";inherits:false}@property --tw-brightness{syntax:\"*\";inherits:false}@property --tw-contrast{syntax:\"*\";inherits:false}@property --tw-grayscale{syntax:\"*\";inherits:false}@property --tw-hue-rotate{syntax:\"*\";inherits:false}@property --tw-invert{syntax:\"*\";inherits:false}@property --tw-opacity{syntax:\"*\";inherits:false}@property --tw-saturate{syntax:\"*\";inherits:false}@property --tw-sepia{syntax:\"*\";inherits:false}@property --tw-drop-shadow{syntax:\"*\";inherits:false}@property --tw-drop-shadow-color{syntax:\"*\";inherits:false}@property --tw-drop-shadow-alpha{syntax:\"<percentage>\";inherits:false;initial-value:100%}@property --tw-drop-shadow-size{syntax:\"*\";inherits:false}@property --tw-duration{syntax:\"*\";inherits:false}@property --tw-ease{syntax:\"*\";inherits:false}@property --tw-content{syntax:\"*\";inherits:false;initial-value:\"\"}@property --tw-backdrop-blur{syntax:\"*\";inherits:false}@property --tw-backdrop-brightness{syntax:\"*\";inherits:false}@property --tw-backdrop-contrast{syntax:\"*\";inherits:false}@property --tw-backdrop-grayscale{syntax:\"*\";inherits:false}@property --tw-backdrop-hue-rotate{syntax:\"*\";inherits:false}@property --tw-backdrop-invert{syntax:\"*\";inherits:false}@property --tw-backdrop-opacity{syntax:\"*\";inherits:false}@property --tw-backdrop-saturate{syntax:\"*\";inherits:false}@property --tw-backdrop-sepia{syntax:\"*\";inherits:false}@keyframes pulse{50%{opacity:.5}}@keyframes enter{0%{opacity:var(--tw-enter-opacity,1);transform:translate3d(var(--tw-enter-translate-x,0), var(--tw-enter-translate-y,0), 0) scale3d(var(--tw-enter-scale,1), var(--tw-enter-scale,1), var(--tw-enter-scale,1)) rotate(var(--tw-enter-rotate,0));filter:blur(var(--tw-enter-blur))}}@keyframes exit{to{opacity:var(--tw-exit-opacity,1);transform:translate3d(var(--tw-exit-translate-x,0), var(--tw-exit-translate-y,0), 0) scale3d(var(--tw-exit-scale,1), var(--tw-exit-scale,1), var(--tw-exit-scale,1)) rotate(var(--tw-exit-rotate,0));filter:blur(var(--tw-exit-blur))}}";
// node_modules/lucide-react/dist/esm/shared/src/utils/toKebabCase.mjs
const toKebabCase = (value) => {
	if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) return value;
	return (value.match(/\d+[xX]\d+|[A-Z]?[a-z]+|[A-Z]|\d+/g) ?? []).join("-").toLowerCase();
};
// node_modules/lucide-react/dist/esm/shared/src/utils/toLucideIconData.mjs
function toLucideIconData(iconName, iconNode, aliases = []) {
	if (iconNode == null) throw new Error("[lucide]: iconNode is required when icon name is used");
	return {
		name: toKebabCase(iconName),
		size: 24,
		node: iconNode,
		...aliases.length > 0 ? { aliases } : {}
	};
}
// node_modules/lucide-react/dist/esm/shared/src/utils/toCamelCase.mjs
const toCamelCase = (string) => {
	let out = "";
	let upperNext = false;
	for (const ch of string) {
		if (ch === "-" || ch === "_" || ch <= " ") {
			upperNext = out.length > 0;
			continue;
		}
		if (out.length === 0) out += ch.toLowerCase();
		else out += upperNext ? ch.toUpperCase() : ch;
		upperNext = false;
	}
	return out;
};
// node_modules/lucide-react/dist/esm/shared/src/utils/toPascalCase.mjs
const toPascalCase = (string) => {
	const camelCase = toCamelCase(string);
	return camelCase.charAt(0).toUpperCase() + camelCase.slice(1);
};
// node_modules/lucide-react/dist/esm/shared/src/utils/mergeClasses.mjs
const mergeClasses = (...classes) => {
	const tokens = /* @__PURE__ */ new Set();
	for (const cls of classes) {
		if (typeof cls !== "string") continue;
		for (const token of cls.split(/\s+/)) if (token) tokens.add(token);
	}
	return [...tokens].join(" ");
};
// node_modules/lucide-react/dist/esm/shared/src/build/defaultAttributes.mjs
const defaultAttributes = {
	xmlns: "http://www.w3.org/2000/svg",
	width: 24,
	height: 24,
	viewBox: "0 0 24 24",
	fill: "none",
	stroke: "currentColor",
	"stroke-width": 2,
	"stroke-linecap": "round",
	"stroke-linejoin": "round"
};
// node_modules/lucide-react/dist/esm/shared/src/build/buildLucideIconNode.mjs
function isDefined(value) {
	return value !== null && value !== void 0;
}
function buildLucideIconNode(icon, params = {}) {
	const attributeNames = params.attributeNames ?? {};
	const getAttributeName = (attributeName) => attributeNames[attributeName] ?? attributeName;
	const viewBoxWidth = icon.size ?? icon.width ?? defaultAttributes["width"];
	const viewBoxHeight = icon.size ?? icon.height ?? defaultAttributes["height"];
	const aliasClassNames = icon.aliases?.filter((alias) => typeof alias === "string" && alias.trim() !== "").map((alias) => `lucide-${alias}`) ?? [];
	const iconClassNames = [...icon.name ? [`lucide-${icon.name}`] : [], ...aliasClassNames];
	const classNamesFromClassName = params.className?.split(" ").filter(Boolean) ?? [];
	const className = params.includeDefaultClasses === false ? mergeClasses(...classNamesFromClassName) : mergeClasses("lucide", ...iconClassNames, ...classNamesFromClassName);
	let calculatedStrokeWidth = params.strokeWidth ?? defaultAttributes["stroke-width"];
	if (params.absoluteStrokeWidth) {
		const scaled = Number(calculatedStrokeWidth) * Number(icon.size ?? icon.width ?? defaultAttributes["width"]) / Number(params.size ?? params.width ?? defaultAttributes["width"]);
		if (Number.isFinite(scaled)) calculatedStrokeWidth = scaled;
	}
	return [
		"svg",
		{
			...Object.entries(defaultAttributes).reduce((attrs, [attrName, value]) => {
				attrs[getAttributeName(attrName)] = value;
				return attrs;
			}, {}),
			..."color" in params && params.color && { [getAttributeName("stroke")]: params.color },
			..."size" in params && isDefined(params.size) && {
				[getAttributeName("width")]: params.size,
				[getAttributeName("height")]: params.size
			},
			..."width" in params && isDefined(params.width) && { [getAttributeName("width")]: params.width },
			..."height" in params && isDefined(params.height) && { [getAttributeName("height")]: params.height },
			[getAttributeName("stroke-width")]: calculatedStrokeWidth,
			...className && { [getAttributeName("class")]: className },
			[getAttributeName("viewBox")]: `0 0 ${viewBoxWidth} ${viewBoxHeight}`,
			...params.hasA11yProp === false ? { [getAttributeName("aria-hidden")]: "true" } : {},
			..."attributes" in params && params.attributes
		},
		icon.node.map((child) => {
			const [name, attrs, children] = child;
			const nextAttrs = params.nonScalingStroke ? {
				[getAttributeName("vector-effect")]: "non-scaling-stroke",
				...attrs
			} : attrs;
			return children ? [
				name,
				nextAttrs,
				children
			] : [name, nextAttrs];
		})
	];
}
// node_modules/lucide-react/dist/esm/shared/src/build/buildLucideIconForReact.mjs
function buildLucideIconForReact(icon, params = {}) {
	return buildLucideIconNode(icon, {
		...params,
		attributeNames: {
			...params.attributeNames,
			class: "className",
			"stroke-width": "strokeWidth",
			"stroke-linecap": "strokeLinecap",
			"stroke-linejoin": "strokeLinejoin",
			"vector-effect": "vectorEffect"
		}
	});
}
// node_modules/lucide-react/dist/esm/shared/src/utils/hasA11yProp.mjs
const hasA11yProp = (props) => {
	if (props == null || typeof props !== "object") return false;
	for (const prop in props) if (Object.prototype.hasOwnProperty.call(props, prop) && (prop.startsWith("aria-") || prop === "role" || prop === "title") && props[prop] != null) return true;
	return false;
};
// node_modules/lucide-react/dist/esm/context.mjs
const LucideContext = createContext({});
const useLucideContext = () => useContext(LucideContext);
// node_modules/lucide-react/dist/esm/Icon.mjs
/**
* @license lucide-react v1.97.0 - ISC
*
* This source code is licensed under the ISC license.
* See the LICENSE file in the root directory of this source tree.
*/
const Icon = forwardRef(({ color, size, width, height, strokeWidth, absoluteStrokeWidth, nonScalingStroke, className = "", children, iconNode = [], icon = {
	node: iconNode,
	aliases: [],
	size: 24
}, ...rest }, ref) => {
	const { size: contextSize = 24, strokeWidth: contextStrokeWidth = 2, absoluteStrokeWidth: contextAbsoluteStrokeWidth = false, nonScalingStroke: contextNonScalingStroke = false, color: contextColor = "currentColor", className: contextClass = "" } = useLucideContext() ?? {};
	const hasAccessibleProp = hasA11yProp(rest);
	const [name, svgAttributes, builtIconNode = []] = buildLucideIconForReact(icon, {
		color: color ?? contextColor,
		width: width ?? size ?? contextSize,
		height: height ?? size ?? contextSize,
		strokeWidth: strokeWidth ?? contextStrokeWidth,
		absoluteStrokeWidth: absoluteStrokeWidth ?? contextAbsoluteStrokeWidth,
		nonScalingStroke: nonScalingStroke ?? contextNonScalingStroke,
		className: mergeClasses(contextClass, className),
		hasA11yProp: hasAccessibleProp,
		attributes: rest
	});
	return createElement(name, {
		ref,
		...svgAttributes
	}, [...builtIconNode.map(([tag, attrs]) => createElement(tag, attrs)), ...Array.isArray(children) ? children : [children]]);
});
// node_modules/lucide-react/dist/esm/createLucideIcon.mjs
function createLucideIcon(iconDataOrName, iconNode = [], aliases = []) {
	const iconData = typeof iconDataOrName === "string" ? toLucideIconData(iconDataOrName, iconNode, aliases) : iconDataOrName;
	const Component = forwardRef(({ className, ...props }, ref) => createElement(Icon, {
		ref,
		icon: iconData,
		className,
		...props
	}));
	if (iconData.name) Component.displayName = toPascalCase(iconData.name);
	return Component;
}
// node_modules/lucide-react/dist/esm/icons/calendar.mjs
const __iconData$18 = {
	name: "calendar",
	size: 24,
	node: [
		["path", {
			d: "M8 2v3",
			key: "1ioesn"
		}],
		["path", {
			d: "M16 2v3",
			key: "otl347"
		}],
		["rect", {
			x: "3",
			y: "3",
			width: "18",
			height: "18",
			rx: "2",
			key: "h1oib"
		}],
		["path", {
			d: "M3 9h18",
			key: "1pudct"
		}]
	]
};
__iconData$18.node;
const Calendar = createLucideIcon(__iconData$18);
// node_modules/lucide-react/dist/esm/icons/check.mjs
const __iconData$17 = {
	name: "check",
	size: 24,
	node: [["path", {
		d: "M20 6 9 17l-5-5",
		key: "1gmf2c"
	}]]
};
__iconData$17.node;
const Check = createLucideIcon(__iconData$17);
// node_modules/lucide-react/dist/esm/icons/chevron-down.mjs
const __iconData$16 = {
	name: "chevron-down",
	size: 24,
	node: [["path", {
		d: "m6 9 6 6 6-6",
		key: "qrunsl"
	}]]
};
__iconData$16.node;
const ChevronDown = createLucideIcon(__iconData$16);
// node_modules/lucide-react/dist/esm/icons/chevron-right.mjs
const __iconData$15 = {
	name: "chevron-right",
	size: 24,
	node: [["path", {
		d: "m9 18 6-6-6-6",
		key: "mthhwq"
	}]]
};
__iconData$15.node;
const ChevronRight = createLucideIcon(__iconData$15);
// node_modules/lucide-react/dist/esm/icons/chevron-up.mjs
const __iconData$14 = {
	name: "chevron-up",
	size: 24,
	node: [["path", {
		d: "m18 15-6-6-6 6",
		key: "153udz"
	}]]
};
__iconData$14.node;
const ChevronUp = createLucideIcon(__iconData$14);
// node_modules/lucide-react/dist/esm/icons/columns-3.mjs
const __iconData$13 = {
	name: "columns-3",
	size: 24,
	node: [
		["rect", {
			width: "18",
			height: "18",
			x: "3",
			y: "3",
			rx: "2",
			key: "afitv7"
		}],
		["path", {
			d: "M9 3v18",
			key: "fh3hqa"
		}],
		["path", {
			d: "M15 3v18",
			key: "14nvp0"
		}]
	],
	aliases: ["panels-left-right"]
};
__iconData$13.node;
const Columns3 = createLucideIcon(__iconData$13);
// node_modules/lucide-react/dist/esm/icons/corner-down-right.mjs
const __iconData$12 = {
	name: "corner-down-right",
	size: 24,
	node: [["path", {
		d: "m15 10 5 5-5 5",
		key: "qqa56n"
	}], ["path", {
		d: "M4 4v7a4 4 0 0 0 4 4h12",
		key: "z08zvw"
	}]]
};
__iconData$12.node;
const CornerDownRight = createLucideIcon(__iconData$12);
// node_modules/lucide-react/dist/esm/icons/ellipsis-vertical.mjs
const __iconData$11 = {
	name: "ellipsis-vertical",
	size: 24,
	node: [
		["circle", {
			cx: "12",
			cy: "12",
			r: "1",
			key: "41hilf"
		}],
		["circle", {
			cx: "12",
			cy: "5",
			r: "1",
			key: "gxeob9"
		}],
		["circle", {
			cx: "12",
			cy: "19",
			r: "1",
			key: "lyex9k"
		}]
	],
	aliases: ["more-vertical"]
};
__iconData$11.node;
const EllipsisVertical = createLucideIcon(__iconData$11);
// node_modules/lucide-react/dist/esm/icons/funnel.mjs
const __iconData$10 = {
	name: "funnel",
	size: 24,
	node: [["path", {
		d: "M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z",
		key: "sc7q7i"
	}]],
	aliases: ["filter"]
};
__iconData$10.node;
const Funnel = createLucideIcon(__iconData$10);
// node_modules/lucide-react/dist/esm/icons/grip-vertical.mjs
const __iconData$9 = {
	name: "grip-vertical",
	size: 24,
	node: [
		["circle", {
			cx: "9",
			cy: "12",
			r: "1",
			key: "1vctgf"
		}],
		["circle", {
			cx: "9",
			cy: "5",
			r: "1",
			key: "hp0tcf"
		}],
		["circle", {
			cx: "9",
			cy: "19",
			r: "1",
			key: "fkjjf6"
		}],
		["circle", {
			cx: "15",
			cy: "12",
			r: "1",
			key: "1tmaij"
		}],
		["circle", {
			cx: "15",
			cy: "5",
			r: "1",
			key: "19l28e"
		}],
		["circle", {
			cx: "15",
			cy: "19",
			r: "1",
			key: "f4zoj3"
		}]
	]
};
__iconData$9.node;
const GripVertical = createLucideIcon(__iconData$9);
// node_modules/lucide-react/dist/esm/icons/message-square.mjs
const __iconData$8 = {
	name: "message-square",
	size: 24,
	node: [["path", {
		d: "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z",
		key: "18887p"
	}]]
};
__iconData$8.node;
const MessageSquare = createLucideIcon(__iconData$8);
// node_modules/lucide-react/dist/esm/icons/pencil.mjs
const __iconData$7 = {
	name: "pencil",
	size: 24,
	node: [["path", {
		d: "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",
		key: "1a8usu"
	}], ["path", {
		d: "m15 5 4 4",
		key: "1mk7zo"
	}]]
};
__iconData$7.node;
const Pencil = createLucideIcon(__iconData$7);
// node_modules/lucide-react/dist/esm/icons/plus.mjs
const __iconData$6 = {
	name: "plus",
	size: 24,
	node: [["path", {
		d: "M5 12h14",
		key: "1ays0h"
	}], ["path", {
		d: "M12 5v14",
		key: "s699le"
	}]]
};
__iconData$6.node;
const Plus = createLucideIcon(__iconData$6);
// node_modules/lucide-react/dist/esm/icons/refresh-cw.mjs
const __iconData$5 = {
	name: "refresh-cw",
	size: 24,
	node: [
		["path", {
			d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",
			key: "v9h5vc"
		}],
		["path", {
			d: "M21 3v5h-5",
			key: "1q7to0"
		}],
		["path", {
			d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",
			key: "3uifl3"
		}],
		["path", {
			d: "M8 16H3v5",
			key: "1cv678"
		}]
	]
};
__iconData$5.node;
const RefreshCw = createLucideIcon(__iconData$5);
// node_modules/lucide-react/dist/esm/icons/search.mjs
const __iconData$4 = {
	name: "search",
	size: 24,
	node: [["path", {
		d: "m21 21-4.34-4.34",
		key: "14j7rj"
	}], ["circle", {
		cx: "11",
		cy: "11",
		r: "8",
		key: "4ej97u"
	}]]
};
__iconData$4.node;
const Search = createLucideIcon(__iconData$4);
// node_modules/lucide-react/dist/esm/icons/settings.mjs
const __iconData$3 = {
	name: "settings",
	size: 24,
	node: [["path", {
		d: "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915",
		key: "1i5ecw"
	}], ["circle", {
		cx: "12",
		cy: "12",
		r: "3",
		key: "1v7zrd"
	}]]
};
__iconData$3.node;
const Settings = createLucideIcon(__iconData$3);
// node_modules/lucide-react/dist/esm/icons/sliders-horizontal.mjs
const __iconData$2 = {
	name: "sliders-horizontal",
	size: 24,
	node: [
		["path", {
			d: "M10 5H3",
			key: "1qgfaw"
		}],
		["path", {
			d: "M12 19H3",
			key: "yhmn1j"
		}],
		["path", {
			d: "M14 3v4",
			key: "1sua03"
		}],
		["path", {
			d: "M16 17v4",
			key: "1q0r14"
		}],
		["path", {
			d: "M21 12h-9",
			key: "1o4lsq"
		}],
		["path", {
			d: "M21 19h-5",
			key: "1rlt1p"
		}],
		["path", {
			d: "M21 5h-7",
			key: "1oszz2"
		}],
		["path", {
			d: "M8 10v4",
			key: "tgpxqk"
		}],
		["path", {
			d: "M8 12H3",
			key: "a7s4jb"
		}]
	]
};
__iconData$2.node;
const SlidersHorizontal = createLucideIcon(__iconData$2);
// node_modules/lucide-react/dist/esm/icons/triangle-exclamation-point.mjs
const __iconData$1 = {
	name: "triangle-exclamation-point",
	size: 24,
	node: [
		["path", {
			d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",
			key: "wmoenq"
		}],
		["path", {
			d: "M12 9v4",
			key: "juzpu7"
		}],
		["path", {
			d: "M12 17h.01",
			key: "p32p05"
		}]
	],
	aliases: ["alert-triangle", "triangle-alert"]
};
__iconData$1.node;
const TriangleExclamationPoint = createLucideIcon(__iconData$1);
// node_modules/lucide-react/dist/esm/icons/x.mjs
const __iconData = {
	name: "x",
	size: 24,
	node: [["path", {
		d: "M18 6 6 18",
		key: "1bl5f8"
	}], ["path", {
		d: "m6 6 12 12",
		key: "d8bk6v"
	}]]
};
__iconData.node;
const X$1 = createLucideIcon(__iconData);
// node_modules/cn/dist/tables.js
const P$1 = 48;
const U$1 = (s, o = 0) => {
	const out = new Int32Array(s.length);
	for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) - P$1 - o;
	return out;
};
const PS = (counts) => {
	const out = new Int32Array(counts.length + 1);
	for (let i = 0; i < counts.length; i++) out[i + 1] = out[i] + counts[i];
	return out;
};
const DZ = (s) => {
	const out = new Int32Array(s.length);
	let a = 0;
	for (let i = 0; i < s.length; i++) {
		const z = s.charCodeAt(i) - P$1;
		a += z >>> 1 ^ -(z & 1);
		out[i] = a;
	}
	return out;
};
const GROUP_COUNT = 384;
const customValidatorNames = [];
const edgeStart = PS(U$1("E0500002005282000000002000150000020021820000011200000003022202000300004200120000200420001200021200301200010400162000010000220021010:2192001200220012000220012000200200200400010200040000000000400200108200110100000022010313000162002000020020012020080213000228200000000082000000000120002000120020020040101020300130001001010"));
const labelStart = PS(U$1(":11111111211111119311546544411119731869:671397415686432441111111111161114151214313433415:78311132233313187211117221449443411141111151152226611131111112212518142224214215421421542142424242516171151615616347111111111197911327451111111111111111111113134714133513411111311111111111111111111112444411111342312715245411117:3"));
const labelText = "@containerabcdefghinlmoprstunderlineviawzccentlignnimatespectuto-colsrowsaglorightnessckdrop-sisbcontrastfiltergrayscalehue-rotateinvertopacityslurrightnessaturateepia-coniclinearpositionradialsizeockurrderttom-belrstxyespacing-xyaretoursorlnt-umnsendspantartainentrasteividerop-shadowurationcorationlay-xyasendillexontromlter-featuresstretchapr-xyayscaleidow-colsrowsue-rotatedentlinesetvert-beringsxyeshadoweiadingftnest-clamp-imageabein-lrstxyskx--b-coniclpositionrsizet-x-y-fromto-fromto-inearfromto-fromto-adialfromto-fromtofromtofromtofromtoblockhinlinew-screenesblockhinlinewbjectpacityrutlinederigin-offsetbelrstxyesrspective-originaceholderioghtng-offsettateundedw-xyz-belrstlreseslr-endspantartaturatecepiahizekewpace-taleroll-xyz-barmpbelrstxyesbelrstxyes-thumbrackadowrink-xyxyartrokeabextora-shadowpckingnsformitionlate-xyz-offsetill-changeoom";
const edgeTarget = (() => {
	const N = edgeStart.length - 1;
	const sizes = new Int32Array(N);
	for (let i = N - 1; i >= 0; i--) {
		let s = 1;
		let c = i + 1;
		for (let k = edgeStart[i]; k < edgeStart[i + 1]; k++) {
			s += sizes[c];
			c += sizes[c];
		}
		sizes[i] = s;
	}
	const out = new Int32Array(edgeStart[N]);
	let e = 0;
	for (let i = 0; i < N; i++) {
		let c = i + 1;
		for (let k = edgeStart[i]; k < edgeStart[i + 1]; k++) {
			out[e++] = c;
			c += sizes[c];
		}
	}
	return out;
})();
const nodeGroup = U$1("02000000000000900<=0?000B000F00F00ŏI0J0LNPRTVX0000]_a00000000000000000000000rst0000000zŏ00000000000ŏ0000000ŏ00000000000000000000000000000000000000000000000000000000000000Ë000000000000000000000Þ000000000000000000ð0000000ø0ùúûüýþÿĀāĂăĄąĆ000000000000000000000000000000000000000000ħ0ĨĪ00000000000000000000ļĽ00000Ŭ000000", 1);
const vlistPat = PS(U$1("123333359346463635126536711576"));
const vlistOps = U$1("93203242332583253248325D>E?F@03263243255B:032523853:0325B:8GA032542H<C=12727B:0328432553;D>E?3257D>032585:0325B:;0328B:032");
const vlistRef = U$1("012113445661666666789111:5;;;;;;;;444;;;:62999<1161=62>>?61:21@ABCD4446996:64E:::;:?::64:F114GHHIHHHHIHH1HH1HH1HHHHHH::EEJ4444::EE4444441691;644444114244444:;K6666555555555555555999666664444444444444444444444226?6:66644L9M?D:111::::6DE199");
const vlistGroup = DZ("020200202020020020020020020020200200200200200200200002020202001003040106000200200200200200200200200200200200200200200200200200200200200200200200200200200200020020020020020020002020200202002002002002002002002002002020002002020020200220200200200200200200200200200200020020020000200020002000200200200020020020002000200200200020020202002020202000200200020022000200200020020002002000200220002002000200W0Z00020020002002020002002000200g0j0002002000200200020020002002000200200020020002000200002000002002002002002000200020000200002002002002002002002020020020200200200200200200200200202020020020020020020020020002002002020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020020002002002002002002000200200200200200200200200200020202020002000200020002002002002000020200200");
const nodeVlist = (() => {
	const out = (/* @__PURE__ */ new Int32Array(319)).fill(-1);
	const A = DZ("02422242:222222242224222242442222222422222244442242226224222426222422442462222422622222222626222462242622422622422424242422222222422222222242422222222222222222622442224222222222222224424442262222222222222222222226224222424242422224422422422222");
	const V = DZ("02222222222222222222202222222222222222222222221422222222222222222222222222222222222Y\\222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222221422222222222222222222222222222222222222Ŀł222222222222222222");
	for (let i = 0; i < A.length; i++) out[A[i]] = V[i];
	return out;
})();
const SETS = "container |break-after- all auto avoid avoid-page column left page right|break-before- all auto avoid avoid-page column left page right|break-inside-a uto void void-column void-page|box-decoration- clone slice|box- border content| contents flow-root hidden table table-caption table-cell table-column table-column-group table-footer-group table-header-group table-row table-row-group| not-sr-only sr-only|float- end left none right start|clear- both end left none right start|isolat e ion-auto|overflow- auto clip hidden scroll visible|overflow-x- auto clip hidden scroll visible|overflow-y- auto clip hidden scroll visible|overscroll- auto contain none|overscroll-x- auto contain none|overscroll-y- auto contain none| absolute fixed relative static sticky| collapse invisible visible|justify- around baseline between center center-safe end end-safe evenly normal start stretch|justify-items- center center-safe end end-safe normal start stretch|justify-self- auto center center-safe end end-safe start stretch|items- baseline baseline-last center center-safe end end-safe start stretch|self- auto baseline baseline-last center center-safe end end-safe start stretch|place-content- around baseline between center center-safe end end-safe evenly start stretch|place-items- baseline center center-safe end end-safe start stretch|place-self- auto center center-safe end end-safe start stretch| antialiased subpixel-antialiased| italic not-italic|normal-nums |ordinal |slashed-zero | lining-nums oldstyle-nums| proportional-nums tabular-nums| diagonal-fractions stacked-fractions| no-underline overline| capitalize lowercase normal-case uppercase|truncate |whitespace- break-spaces normal nowrap pre pre-line pre-wrap|break- all keep normal words|wrap- anywhere break-word normal|hyphens- auto manual none|mix-blend- color color-burn color-dodge darken difference exclusion hard-light hue lighten luminosity multiply normal overlay plus-darker plus-lighter saturation screen soft-light|table- auto fixed|caption- bottom top|backface- hidden visible|appearance- auto none|scheme- dark light light-dark normal only-dark only-light|field-sizing- content fixed|pointer-events- auto none|resize  -none -x -y|snap- align-none center end start|snap- always normal|snap- both none x y|snap- mandatory proximity|touch- auto manipulation none|touch-pan- left right x|touch-pan- down up y|touch-pinch-zoom |select- all auto none text|forced-color-adjust- auto none| normal size| baseline bottom middle sub super text-bottom text-top top| bounce none ping pulse spin| auto square video| auto fr max min px|none | auto full px| fixed local scroll|clip- border content padding text|origin- border content padding| bottom bottom-left bottom-right center left left-bottom left-top right right-bottom right-top top top-left top-right| no-repeat repeat repeat-round repeat-space repeat-x repeat-y| auto contain cover|blend- color color-burn color-dodge darken difference exclusion hard-light hue lighten luminosity multiply normal overlay saturation screen soft-light|to- b bl br l r t tl tr| auto dvh fit full lh lvh max min px screen svh| dashed dotted double hidden none solid| collapse separate|px |auto |full | content none strict| inline-size size|layout |paint |style | around baseline between center center-safe end end-safe evenly normal start stretch| alias all-scroll auto cell col-resize context-menu copy crosshair default e-resize ew-resize grab grabbing help move n-resize ne-resize nesw-resize no-drop none not-allowed ns-resize nw-resize nwse-resize pointer progress row-resize s-resize se-resize sw-resize text vertical-text w-resize wait zoom-in zoom-out| dashed dotted double solid wavy| auto from-font|reverse |initial | in in-out initial linear out| col col-reverse row row-reverse| nowrap wrap wrap-reverse| auto initial none| black bold extrabold extralight light medium normal semibold thin| condensed expanded extra-condensed extra-expanded normal semi-condensed semi-expanded ultra-condensed ultra-expanded|flow- col col-dense dense row row-dense| none subgrid| auto dvh dvw fit full lh lvh lvw max min px screen svh svw| block flex grid table| auto dvw fit full lvw max min px screen svw| loose none normal px relaxed snug tight|through |item | inside outside| decimal disc none| auto px| clip-border clip-content clip-fill clip-padding clip-stroke clip-view no-clip| add exclude intersect subtract| alpha luminance match|origin- border content fill padding stroke view|type- alpha luminance| circle ellipse| closest-corner closest-side farthest-corner farthest-side|at- bottom bottom-left bottom-right center left left-bottom left-top right right-bottom right-top top top-left top-right| dvh fit full lh lvh max min none px screen svh| auto dvh dvw fit full lh lvh lvw max min none px screen svh svw| dvw fit full lvw max min none px screen svw| auto dvh dvw fit full lvh lvw max min none prose px svh svw| auto dvh dvw fit full lvh lvw max min none px screen svh svw| contain cover fill none scale-down| first last none| distant dramatic midrange near none normal|inset | full none|3d | auto smooth|gutter- auto both stable| auto none thin| inner none| auto dvh dvw fit full lvh lvw max min px svh svw|base | center end justify left right start| clip ellipsis| balance nowrap pretty wrap| normal tight tighter wide wider widest| cpu gpu none| 3d flat| all colors none opacity shadow transform| discrete normal| full px| auto dvh dvw fit full lvh lvw max min px screen svh svw| auto contents scroll transform".split("|").map((s) => {
	const tails = s.split(" ");
	const prefix = tails.shift();
	for (let i = 0; i < tails.length; i++) tails[i] = prefix + tails[i];
	return tails;
});
const AA = DZ("0000000000000000000000000000000000000000000000000000000000000262242:6@200000006:240B428:4422400002046044222426220026642642462026224222824220022400000000\\00N222422242222222224062242222222422226264222422222222222222442804222422222222222222222222220<4<0204260002444020204224422");
const AG = DZ("ɠ222222222222222222222222222222222222222222222222222222222222˕4222226>6ʰ22ʷʺʷʺʷ42ʴ2ʓ22>621422ɶ222ɹɼɷɺɷɺ22ɱ42222ɨ2ɧ26622ɘɓ244ƸƵ222]d24242ǖǓƚÄȫ2263ȨȥȨ2222222ǣ222222222222222222ǂƽ2ƾƵ2222222422222ƜƑ22222222222222222222144Ŧţ22Ţş222222222222222222222ĸ2ı68ĦģĦɡŰ4Ġ«®ĝ822ĔđĔ2ē2222622");
const AS = DZ("02222222222222222222222222222222222222222222222222222222222222222202021422222222CF2200GJ021042222WZ222IL0ad2c10h2222U00X202[^2w0000120zy|}22:22z22222222222G000qOVI00000{2<40000@00000G¦§000ª00000000000000021K¬«00®000000000000000000000222HGH_1¸222½2¾2222ÇÊ000­°2±");
const litAnchor = /* @__PURE__ */ new Int32Array(987);
const litGroup = /* @__PURE__ */ new Int32Array(987);
const litPool = /* @__PURE__ */ new Int32Array(987);
let poolText = "";
const poolOffsets = /* @__PURE__ */ new Int32Array(1022);
{
	const tailRef = /* @__PURE__ */ new Map();
	let nextRef = 0;
	let e = 0;
	for (let i = 0; i < AA.length; i++) for (const tail of SETS[AS[i]]) {
		let r = tailRef.get(tail);
		if (r === void 0) {
			r = nextRef++;
			tailRef.set(tail, r);
			poolOffsets[r * 2] = poolText.length;
			poolOffsets[r * 2 + 1] = tail.length;
			poolText += tail;
		}
		litAnchor[e] = AA[i];
		litGroup[e] = AG[i];
		litPool[e] = r;
		e++;
	}
}
const adjGid = DZ("0b2N:222@R>F@286¦2@H2D266226FB22B2>BD\\6N22222Z222D222p");
const adjStart = PS(U$1("1::24444432:442:44:44>222222:44:4421322511111311111114"));
const adjTgt = DZ("24A;33N=C@H4A;33N=C@<27;83:;8393NQ:3NQʰ222ˉºŴŽ2R2=18cƴÅŇ=cĞÛC1ƈǝȈ:ħ25=11D3A@4=<1;1DEr25;11B3?<6;:371BCn9@7=<8192>2E121@9@EHE@9>2T25511<398454131<=V25511<398454131<=ƧNž2Đå242L222290000f22500ɛ000ǘ222");
const patGid = U$1("ĳ");
const patTgt = U$1("");
const postfixLookupGroups = U$1("1");
var tables_generated_default = {
	GROUP_COUNT,
	customValidatorNames,
	edgeStart,
	labelStart,
	labelText,
	edgeTarget,
	nodeGroup,
	nodeVlist,
	vlistPat,
	vlistOps,
	vlistRef,
	vlistGroup,
	litAnchor,
	litGroup,
	litPool,
	poolOffsets,
	poolText,
	adjGid,
	adjStart,
	adjTgt,
	patGid,
	patTgt,
	postfixLookupGroups,
	orderSensitiveModifiers: "* ** after backdrop before details-content file first-letter first-line marker placeholder selection"
};
// node_modules/cn/dist/engine.js
const IS_JSC = "line" in /* @__PURE__ */ new Error();
const EXTERNAL = -1;
const DEAD = -1;
const fnv = (str, s, e) => {
	let h = 0x811c9dc5;
	for (let p = s; p < e; p++) h = Math.imul(h ^ str.charCodeAt(p), 16777619);
	return h;
};
const spanHash = (str, s, e) => {
	const len = e - s;
	let h = Math.imul(len, 0x9e3779b1) ^ str.charCodeAt(s);
	if (len > 3) {
		const q = len >> 2;
		const m = len >> 1;
		h = Math.imul(h ^ str.charCodeAt(s + 1) << 8 ^ str.charCodeAt(s + 2) << 16 ^ str.charCodeAt(s + q), 0x85ebca6b);
		h = Math.imul(h ^ str.charCodeAt(s + m) << 8 ^ str.charCodeAt(s + m + q) << 16 ^ str.charCodeAt(e - 3), 0xc2b2ae35);
		h ^= str.charCodeAt(e - 2) << 8 ^ str.charCodeAt(e - 1) << 16;
		for (let p = s + 3, q = e - 4; p < s + 8 && p < q; p++, q--) h = Math.imul(h ^ str.charCodeAt(p) ^ str.charCodeAt(q) << 8, 16777619);
	}
	return h ^ h >>> 15 | 0;
};
const createEngine = (T, validatorImpls, options = {}) => {
	const { GROUP_COUNT, edgeStart, labelStart, labelText, edgeTarget, nodeGroup, nodeVlist, vlistPat, vlistOps, vlistRef, vlistGroup, litAnchor, litGroup, litPool, poolOffsets, poolText, adjGid, adjStart, adjTgt, patGid, patTgt, postfixLookupGroups, customValidatorNames, orderSensitiveModifiers } = T;
	const adjRow = new Int32Array(GROUP_COUNT).fill(-1);
	for (let i = 0; i < adjGid.length; i++) adjRow[adjGid[i]] = i;
	let maxAdj = 0;
	for (let r = 0; r + 1 < adjStart.length; r++) {
		const n = adjStart[r + 1] - adjStart[r];
		if (n > maxAdj) maxAdj = n;
	}
	let CLAIM_PER_TOKEN = 32;
	while (CLAIM_PER_TOKEN < 2 * (1 + maxAdj + patGid.length)) CLAIM_PER_TOKEN <<= 1;
	const vgStart = new Int32Array(vlistRef.length + 1);
	for (let l = 0; l < vlistRef.length; l++) vgStart[l + 1] = vgStart[l] + vlistPat[vlistRef[l] + 1] - vlistPat[vlistRef[l]];
	const postfixLookupSet = new Uint8Array(GROUP_COUNT);
	for (let i = 0; i < postfixLookupGroups.length; i++) postfixLookupSet[postfixLookupGroups[i]] = 1;
	const nodeCount = edgeStart.length - 1;
	const nodeHasLit = new Uint8Array(nodeCount);
	let litMaxLen = 0;
	let litNoArb = true;
	for (let i = 0; i < litAnchor.length; i++) {
		nodeHasLit[litAnchor[i]] = 1;
		const len = poolOffsets[litPool[i] * 2 + 1];
		if (len > litMaxLen) litMaxLen = len;
		const c0 = poolText.charCodeAt(poolOffsets[litPool[i] * 2]);
		if (c0 === 91 || c0 === 40) litNoArb = false;
	}
	let LIT_SIZE = 1;
	while (LIT_SIZE < litAnchor.length * 2) LIT_SIZE <<= 1;
	const litTable = new Int32Array(LIT_SIZE).fill(-1);
	for (let i = 0; i < litAnchor.length; i++) {
		const off = poolOffsets[litPool[i] * 2];
		let idx = (fnv(poolText, off, off + poolOffsets[litPool[i] * 2 + 1]) ^ Math.imul(litAnchor[i], 0x9e3779b1) | 0) & LIT_SIZE - 1;
		while (litTable[idx] !== -1) idx = idx + 1 & LIT_SIZE - 1;
		litTable[idx] = i;
	}
	const litProbe = (anchor, input, s, e) => {
		let idx = (fnv(input, s, e) ^ Math.imul(anchor, 0x9e3779b1) | 0) & LIT_SIZE - 1;
		const len = e - s;
		for (;;) {
			const entry = litTable[idx];
			if (entry === -1) return -1;
			if (litAnchor[entry] === anchor && poolOffsets[litPool[entry] * 2 + 1] === len) {
				const off = poolOffsets[litPool[entry] * 2];
				let ok = true;
				for (let k = 0; k < len; k++) if (poolText.charCodeAt(off + k) !== input.charCodeAt(s + k)) {
					ok = false;
					break;
				}
				if (ok) return litGroup[entry];
			}
			idx = idx + 1 & LIT_SIZE - 1;
		}
	};
	const cacheSize = options.cacheSize ?? 8192;
	const RAW_PREFIX = options.prefix ?? T.prefix ?? "";
	const FULL_PREFIX = RAW_PREFIX === "" ? "" : RAW_PREFIX + ":";
	const FPL = FULL_PREFIX.length;
	const vCustom = (customValidatorNames ?? []).map((name) => {
		const fn = validatorImpls && validatorImpls[name];
		if (!fn) throw new Error("cn: missing validator " + name);
		return fn;
	});
	const lengthUnitRegex = /\d+(%|px|r?em|[sdl]?v([hwib]|min|max)|pt|pc|in|cm|mm|cap|ch|ex|r?lh|cq(w|h|i|b|min|max))|\b(calc|min|max|clamp)\(.+\)|^0$/;
	const colorFunctionRegex = /^(rgba?|hsla?|hwb|(ok)?(lab|lch)|color-mix)\(.+\)$/;
	const shadowRegex = /^(inset_)?-?((\d+)?\.?(\d+)[a-z]+|0)_-?((\d+)?\.?(\d+)[a-z]+|0)/;
	const imageRegex = /^(url|image|image-set|cross-fade|element|(repeating-)?(linear|radial|conic)-gradient)\(.+\)$/;
	let aKind = 0;
	let aLabelS = -1;
	let aLabelE = -1;
	let aValS = -1;
	let aValE = -1;
	const isWordCode = (c) => c >= 97 && c <= 122 || c >= 65 && c <= 90 || c >= 48 && c <= 57 || c === 95;
	const isUniWS = (c) => /\s/.test(String.fromCharCode(c));
	const analyzeArb = (input, s, e) => {
		aKind = 0;
		aLabelS = -1;
		if (e - s < 3) return;
		const c0 = input.charCodeAt(s);
		const cl = input.charCodeAt(e - 1);
		if (c0 === 91 && cl === 93) aKind = 1;
		else if (c0 === 40 && cl === 41) aKind = 2;
		else return;
		aValS = s + 1;
		aValE = e - 1;
		let p = s + 1;
		if (isWordCode(input.charCodeAt(p))) {
			p++;
			while (p < e - 1) {
				const c = input.charCodeAt(p);
				if (!isWordCode(c) && c !== 45) break;
				p++;
			}
			if (p < e - 2 && input.charCodeAt(p) === 58) {
				aLabelS = s + 1;
				aLabelE = p;
				aValS = p + 1;
			}
		}
	};
	const spanEq = (input, s, e, str) => {
		if (e - s !== str.length) return false;
		for (let i = 0; i < str.length; i++) if (input.charCodeAt(s + i) !== str.charCodeAt(i)) return false;
		return true;
	};
	const fractionRegex = /^\d+(?:\.\d+)?\/\d+(?:\.\d+)?$/;
	const tshirtRegex = /^(\d+(\.\d+)?)?(xs|sm|md|lg|xl)$/;
	const isNumStr = (v) => !!v && !Number.isNaN(Number(v));
	const spanIsNamedContainerQuery = (input, s, e) => {
		if (e - s < 11 || !spanEq(input, s, s + 10, "@container")) return false;
		if (input.charCodeAt(s + 10) === 47) return e - s >= 12;
		const c11 = input.charCodeAt(s + 11);
		return c11 === 115 && e - s >= 17 && spanEq(input, s + 10, s + 16, "-size/") || c11 === 110 && e - s >= 19 && spanEq(input, s + 10, s + 18, "-normal/");
	};
	const VKIND = [
		1,
		1,
		1,
		1,
		1,
		1,
		1,
		1,
		2,
		2,
		2,
		2,
		2,
		2,
		2
	];
	const VLABELS = "length|number|number weight|family-name|position percentage|length size bg-size|image url|shadow|length|family-name|position percentage|length size bg-size|image url|shadow|number weight".split("|").map((s) => s.split(" "));
	const VFALL = [
		2,
		3,
		1,
		0,
		0,
		0,
		4,
		5,
		0,
		0,
		0,
		0,
		0,
		1,
		1
	];
	const runValidator = (op, input, s, e) => {
		if (op >= 10) {
			if (op >= 25) return vCustom[op - 25](input.slice(s, e));
			const i = op - 10;
			if (aKind !== VKIND[i]) return false;
			if (aLabelS >= 0) {
				for (const L of VLABELS[i]) if (spanEq(input, aLabelS, aLabelE, L)) return true;
				return false;
			}
			switch (VFALL[i]) {
				case 0: return false;
				case 1: return true;
				case 2: {
					const v = input.slice(aValS, aValE);
					return lengthUnitRegex.test(v) && !colorFunctionRegex.test(v);
				}
				case 3: return isNumStr(input.slice(aValS, aValE));
				case 4: return imageRegex.test(input.slice(aValS, aValE));
				default: return shadowRegex.test(input.slice(aValS, aValE));
			}
		}
		switch (op) {
			case 0: return true;
			case 1: return aKind === 0;
			case 2: return aKind === 1;
			case 3: return aKind === 2;
			case 4: return fractionRegex.test(input.slice(s, e));
			case 5: return isNumStr(input.slice(s, e));
			case 6: {
				const v = input.slice(s, e);
				return !!v && Number.isInteger(Number(v));
			}
			case 7: return e > s && input.charCodeAt(e - 1) === 37 && isNumStr(input.slice(s, e - 1));
			case 8: return tshirtRegex.test(input.slice(s, e));
			default: return spanIsNamedContainerQuery(input, s, e);
		}
	};
	const orderSensitive = new Set(typeof orderSensitiveModifiers === "string" ? orderSensitiveModifiers.split(" ") : orderSensitiveModifiers);
	const internSpan = (map, input, s, e, imp, make) => {
		const h = fnv(input, s, e) ^ (imp ? 0x9e3779b9 : 0) | 0;
		let bucket = map.get(h);
		if (bucket !== void 0) outer: for (let b = 0; b < bucket.length; b++) {
			const en = bucket[b];
			if (en.imp !== imp || en.k.length !== e - s) continue;
			for (let i = 0; i < en.k.length; i++) if (en.k.charCodeAt(i) !== input.charCodeAt(s + i)) continue outer;
			return en.id;
		}
		else map.set(h, bucket = []);
		const k = input.slice(s, e);
		const id = make(k);
		bucket.push({
			k,
			imp,
			id
		});
		return id;
	};
	let ctxByHash = /* @__PURE__ */ new Map();
	let ctxByCanon = /* @__PURE__ */ new Map();
	let nextCtxId = 2;
	const MAX_CTX = 4096;
	const canonicalizeContext = (raw, important) => {
		const mods = [];
		let dB = 0, dP = 0, start = 0;
		for (let i = 0; i < raw.length; i++) {
			const c = raw.charCodeAt(i);
			if (dB === 0 && dP === 0 && c === 58) {
				mods.push(raw.slice(start, i));
				start = i + 1;
			} else if (c === 91) dB++;
			else if (c === 93) dB--;
			else if (c === 40) dP++;
			else if (c === 41) dP--;
		}
		mods.push(raw.slice(start));
		let canonical = mods[0];
		if (mods.length > 1) {
			const result = [];
			let segment = [];
			for (const mod of mods) if (mod.charCodeAt(0) === 91 || orderSensitive.has(mod)) {
				if (segment.length) {
					result.push(...segment.sort());
					segment = [];
				}
				result.push(mod);
			} else segment.push(mod);
			if (segment.length) result.push(...segment.sort());
			canonical = result.join(":");
		}
		const key = important ? canonical + " !" : canonical;
		let id = ctxByCanon.get(key);
		if (id === void 0) ctxByCanon.set(key, id = nextCtxId++);
		return id;
	};
	let dynByHash = /* @__PURE__ */ new Map();
	let nextDynId = GROUP_COUNT;
	const MAX_DYN = GROUP_COUNT + 4096;
	const newDynId = () => nextDynId++;
	const ID_LIMIT = 2097152;
	const TOKEN_TABLE = 8192;
	const memoHash = new Int32Array(TOKEN_TABLE);
	const memoStr = new Array(TOKEN_TABLE).fill(null);
	const memoGid = new Int32Array(TOKEN_TABLE);
	const memoCtx = new Int32Array(TOKEN_TABLE);
	const memoFlags = new Uint8Array(TOKEN_TABLE);
	let memoTick = 0;
	const memoPut = (way0, input, ts, te, h, gid, ctxId, flags) => {
		let slot = way0;
		if (memoStr[way0] !== null) {
			if (memoStr[way0 | 1] === null) slot = way0 | 1;
			else if ((memoTick++ & 3) === 0) slot = way0 | memoTick >> 2 & 1;
			else return;
		}
		memoStr[slot] = input.slice(ts, te);
		memoHash[slot] = h;
		memoGid[slot] = gid;
		memoCtx[slot] = ctxId;
		memoFlags[slot] = flags;
	};
	const memoReset = () => memoStr.fill(null);
	let cap = 256;
	let tokI32 = [
		new Int32Array(cap),
		new Int32Array(cap),
		new Int32Array(cap),
		new Int32Array(cap)
	];
	let [tokStart, tokEnd, tokGid, tokCtx] = tokI32;
	let tokFlags = new Uint8Array(cap);
	let keep = new Uint8Array(cap);
	const growTokens = () => {
		cap *= 2;
		tokI32 = tokI32.map((a) => {
			const n = new Int32Array(cap);
			n.set(a);
			return n;
		});
		[tokStart, tokEnd, tokGid, tokCtx] = tokI32;
		const nf = new Uint8Array(cap);
		nf.set(tokFlags);
		tokFlags = nf;
		keep = new Uint8Array(cap);
	};
	let ckptCap = 64;
	let ckptNode = new Int32Array(ckptCap);
	let ckptTail = new Int32Array(ckptCap);
	const claim0 = new Int32Array(GROUP_COUNT);
	let CLAIM_TABLE = 2048;
	let claimShift = 21;
	let claimKeys = new Float64Array(CLAIM_TABLE);
	let claimEpochs = new Int32Array(CLAIM_TABLE);
	let epoch = 0;
	const claimTest = (ctx, gid) => {
		if (ctx === 0 && gid < GROUP_COUNT) {
			if (claim0[gid] === epoch) return 1;
			claim0[gid] = epoch;
			return 0;
		}
		const key = ctx * 2097152 + gid + 1;
		let idx = Math.imul(key, 0x9e3779b1) >>> claimShift;
		for (;;) {
			if (claimEpochs[idx] !== epoch) break;
			if (claimKeys[idx] === key) return 1;
			idx = idx + 1 & CLAIM_TABLE - 1;
		}
		claimKeys[idx] = key;
		claimEpochs[idx] = epoch;
		return 0;
	};
	const resolveAt = (input, bs, endPos, nodeAt, ckptAt) => {
		if (endPos - bs >= 2 && input.charCodeAt(bs) === 91 && input.charCodeAt(endPos - 1) === 93) {
			let colon = -1;
			for (let p = bs + 1; p < endPos - 1; p++) if (input.charCodeAt(p) === 58) {
				colon = p;
				break;
			}
			if (colon === -1 || colon === bs + 1) return EXTERNAL;
			return internSpan(dynByHash, input, bs + 1, colon, 0, newDynId);
		}
		if (nodeAt >= 0 && nodeGroup[nodeAt] >= 0) return nodeGroup[nodeAt];
		for (let k = ckptAt - 1; k >= 0; k--) {
			const tailStart = ckptTail[k];
			if (tailStart > endPos) continue;
			const nodeId = ckptNode[k];
			const tlen = endPos - tailStart;
			if (nodeHasLit[nodeId] === 1 && tlen > 0 && tlen <= litMaxLen) {
				const c0 = input.charCodeAt(tailStart);
				if (litNoArb === false || c0 !== 91 && c0 !== 40) {
					const g = litProbe(nodeId, input, tailStart, endPos);
					if (g >= 0) return g;
				}
			}
			const vl = nodeVlist[nodeId];
			if (vl < 0) continue;
			const pat = vlistRef[vl];
			const vs = vlistPat[pat];
			const ve = vlistPat[pat + 1];
			if (vs === ve) continue;
			analyzeArb(input, tailStart, endPos);
			const g0 = vgStart[vl] - vs;
			for (let v = vs; v < ve; v++) if (runValidator(vlistOps[v], input, tailStart, endPos)) return vlistGroup[g0 + v];
		}
		return EXTERNAL;
	};
	const mergeClassList = (input) => {
		const n = input.length;
		let tokenCount = 0;
		let totalTokenChars = 0;
		let sawNonSpaceWS = false;
		if (nextCtxId > MAX_CTX || ctxByHash.size > MAX_CTX) {
			ctxByHash = /* @__PURE__ */ new Map();
			ctxByCanon = /* @__PURE__ */ new Map();
			nextCtxId = 2;
			memoReset();
		}
		if (nextDynId > MAX_DYN) {
			dynByHash = /* @__PURE__ */ new Map();
			nextDynId = GROUP_COUNT;
			memoReset();
		}
		let i = 0;
		while (i < n) {
			let c = input.charCodeAt(i);
			if (c === 32 || c >= 9 && c <= 13 || c >= 160 && isUniWS(c)) {
				if (c !== 32) sawNonSpaceWS = true;
				i++;
				continue;
			}
			const ts = i;
			let th = 0;
			while (i < n) {
				c = input.charCodeAt(i);
				if (c <= 32) {
					if (c === 32) break;
					if (c >= 9 && c <= 13) {
						sawNonSpaceWS = true;
						break;
					}
				} else if (c >= 160 && isUniWS(c)) {
					sawNonSpaceWS = true;
					break;
				}
				th = Math.imul(th ^ c, 16777619);
				i++;
			}
			const te = i;
			const len = te - ts;
			if (tokenCount === cap) growTokens();
			const t = tokenCount++;
			tokStart[t] = ts;
			tokEnd[t] = te;
			totalTokenChars += len;
			th ^= Math.imul(len, 0x9e3779b1);
			const h = th ^ th >>> 15 | 0;
			const way0 = h & 8190;
			{
				let hitAt = -1;
				if (memoHash[way0] === h && memoStr[way0] !== null && memoStr[way0].length === len) hitAt = way0;
				else if (memoHash[way0 | 1] === h && memoStr[way0 | 1] !== null && memoStr[way0 | 1].length === len) hitAt = way0 | 1;
				if (hitAt >= 0) {
					const s = memoStr[hitAt];
					let ok = true;
					for (let k = 0; k < len; k++) if (s.charCodeAt(k) !== input.charCodeAt(ts + k)) {
						ok = false;
						break;
					}
					if (ok) {
						tokGid[t] = memoGid[hitAt];
						tokCtx[t] = memoCtx[hitAt];
						tokFlags[t] = memoFlags[hitAt];
						continue;
					}
				}
			}
			let pts = ts;
			if (FPL !== 0) {
				if (te - ts <= FPL || !input.startsWith(FULL_PREFIX, ts)) {
					tokGid[t] = EXTERNAL;
					memoPut(way0, input, ts, te, h, EXTERNAL, 0, 0);
					continue;
				}
				pts = ts + FPL;
			}
			let depthB = 0, depthP = 0;
			let lastColon = -1, lastSlash = -1;
			for (let p = pts; p < te; p++) {
				const pc = input.charCodeAt(p);
				if (depthB === 0 && depthP === 0) {
					if (pc === 58) {
						lastColon = p;
						continue;
					}
					if (pc === 47) {
						lastSlash = p;
						continue;
					}
				}
				if (pc === 91) depthB++;
				else if (pc === 93) depthB--;
				else if (pc === 40) depthP++;
				else if (pc === 41) depthP--;
			}
			const modStart = lastColon >= pts ? lastColon + 1 : pts;
			let bs = modStart;
			let be = te;
			let important = false;
			let prefixShift = 0;
			if (be > bs && input.charCodeAt(be - 1) === 33) {
				important = true;
				be--;
			} else if (be > bs && input.charCodeAt(bs) === 33) {
				important = true;
				bs++;
				prefixShift = 1;
			}
			let postfixEnd = -1;
			if (lastSlash > modStart) {
				postfixEnd = lastSlash + prefixShift;
				if (postfixEnd >= be) postfixEnd = -1;
			}
			let feedStart = bs;
			if (be - bs > 1 && input.charCodeAt(bs) === 45) feedStart = bs + 1;
			let node = 0;
			let lp = 0;
			let le = 0;
			let pending = -1;
			let ckptTop = 0;
			if (nodeVlist[0] >= 0 || nodeHasLit[0] === 1) {
				ckptNode[0] = 0;
				ckptTail[0] = feedStart;
				ckptTop = 1;
			}
			let slashNode = DEAD;
			let slashCkpt = 0;
			for (let p = feedStart; p < be; p++) {
				if (p === postfixEnd) {
					slashNode = lp < le ? DEAD : node;
					slashCkpt = ckptTop;
				}
				if (node !== DEAD) {
					const cc = input.charCodeAt(p);
					let arrived = -1;
					if (lp < le) {
						if (labelText.charCodeAt(lp) === cc) {
							lp++;
							if (lp === le) arrived = node = pending;
						} else node = DEAD;
					} else {
						const es = edgeStart[node];
						const ee = edgeStart[node + 1];
						let next = DEAD;
						for (let e = es; e < ee; e++) {
							const ls = labelStart[e];
							if (labelText.charCodeAt(ls) === cc) {
								if (labelStart[e + 1] - ls === 1) arrived = next = edgeTarget[e];
								else {
									lp = ls + 1;
									le = labelStart[e + 1];
									pending = edgeTarget[e];
									next = node;
								}
								break;
							}
						}
						node = next;
					}
					if (arrived >= 0 && (nodeVlist[arrived] >= 0 || nodeHasLit[arrived] === 1) && p + 1 < be && input.charCodeAt(p + 1) === 45) {
						if (ckptTop === ckptCap) {
							ckptCap *= 2;
							const nv = new Int32Array(ckptCap);
							nv.set(ckptNode);
							ckptNode = nv;
							const nt = new Int32Array(ckptCap);
							nt.set(ckptTail);
							ckptTail = nt;
						}
						ckptNode[ckptTop] = arrived;
						ckptTail[ckptTop] = p + 2;
						ckptTop++;
					}
				}
			}
			if (postfixEnd === be) {
				slashNode = lp < le ? DEAD : node;
				slashCkpt = ckptTop;
			}
			const endNode = lp < le ? DEAD : node;
			let gid;
			let hasPostfix = false;
			if (postfixEnd >= 0) {
				hasPostfix = true;
				gid = resolveAt(input, bs, postfixEnd, slashNode, slashCkpt);
				if (gid !== EXTERNAL && gid < GROUP_COUNT && postfixLookupSet[gid]) {
					const gidFull = resolveAt(input, bs, be, endNode, ckptTop);
					if (gidFull !== EXTERNAL && gidFull !== gid) {
						gid = gidFull;
						hasPostfix = false;
					}
				} else if (gid === EXTERNAL) {
					gid = resolveAt(input, bs, be, endNode, ckptTop);
					hasPostfix = false;
				}
			} else gid = resolveAt(input, bs, be, endNode, ckptTop);
			let ctxId = 0;
			let flags = 0;
			if (gid === EXTERNAL) tokGid[t] = EXTERNAL;
			else {
				flags = hasPostfix ? 1 : 0;
				ctxId = pts >= lastColon ? important ? 1 : 0 : internSpan(ctxByHash, input, pts, lastColon, important ? 1 : 0, (k) => canonicalizeContext(k, important));
				tokGid[t] = gid;
				tokFlags[t] = flags;
				tokCtx[t] = ctxId;
			}
			memoPut(way0, input, ts, te, h, gid, ctxId, flags);
		}
		if (tokenCount === 0) return "";
		if (tokenCount === 1) return tokStart[0] === 0 && tokEnd[0] === n ? input : input.slice(tokStart[0], tokEnd[0]);
		if (tokenCount * CLAIM_PER_TOKEN > CLAIM_TABLE) {
			while (tokenCount * CLAIM_PER_TOKEN > CLAIM_TABLE) {
				CLAIM_TABLE <<= 1;
				claimShift--;
			}
			claimKeys = new Float64Array(CLAIM_TABLE);
			claimEpochs = new Int32Array(CLAIM_TABLE);
		}
		if (nextCtxId >= ID_LIMIT || nextDynId >= ID_LIMIT) throw new Error("cn: too many distinct classes in one merge");
		epoch = epoch + 1 | 0;
		if (epoch === 0) {
			claim0.fill(0);
			claimEpochs.fill(0);
			epoch = 1;
		}
		let didDrop = false;
		for (let t = tokenCount - 1; t >= 0; t--) {
			const gid = tokGid[t];
			if (gid === EXTERNAL) {
				keep[t] = 1;
				continue;
			}
			const ctxId = tokCtx[t];
			if (claimTest(ctxId, gid) === 1) {
				keep[t] = 0;
				didDrop = true;
				continue;
			}
			keep[t] = 1;
			if (gid < GROUP_COUNT) {
				const r = adjRow[gid];
				if (r >= 0) for (let k = adjStart[r]; k < adjStart[r + 1]; k++) claimTest(ctxId, adjTgt[k]);
				if (tokFlags[t] & 1) {
					for (let k = 0; k < patGid.length; k++) if (patGid[k] === gid) claimTest(ctxId, patTgt[k]);
				}
			}
		}
		if (!didDrop && !sawNonSpaceWS && n === totalTokenChars + tokenCount - 1) return input;
		let out = "";
		let t = 0;
		while (t < tokenCount) {
			if (!keep[t]) {
				t++;
				continue;
			}
			const runStart = tokStart[t];
			let runEnd = tokEnd[t];
			let u = t + 1;
			while (u < tokenCount && keep[u] && tokStart[u] === runEnd + 1 && input.charCodeAt(runEnd) === 32) {
				runEnd = tokEnd[u];
				u++;
			}
			if (out.length > 0) out += " ";
			out += input.slice(runStart, runEnd);
			t = u;
		}
		return out;
	};
	const DOOR_SIZE = 16384;
	const door = new Int32Array(DOOR_SIZE * 2);
	let doorBase = 0;
	let doorEpoch = 1;
	let cache = Object.create(null);
	let prevCache = Object.create(null);
	let cacheMap = /* @__PURE__ */ new Map();
	let prevCacheMap = /* @__PURE__ */ new Map();
	let cacheCount = 0;
	let doorMarks = 0;
	const rotateDoor = () => {
		doorBase ^= DOOR_SIZE;
		doorEpoch = doorEpoch + 1 | 0;
		doorMarks = 0;
	};
	const mergeCached = (input) => {
		let merged = cache[input];
		if (merged !== void 0) return merged;
		const hash = spanHash(input, 0, input.length);
		const slot = (hash & 16383) + doorBase;
		const wasSeen = door[slot] === (hash ^ doorEpoch) || door[slot ^ DOOR_SIZE] === (hash ^ doorEpoch - 1);
		if (wasSeen) {
			merged = prevCache[input];
			if (merged !== void 0) {
				cache[input] = merged;
				return merged;
			}
		}
		merged = mergeClassList(input);
		if (wasSeen) {
			cache[input] = merged;
			if (++cacheCount > cacheSize) {
				cacheCount = 0;
				prevCache = cache;
				cache = Object.create(null);
				rotateDoor();
			}
		} else {
			door[slot] = hash ^ doorEpoch;
			if (++doorMarks > DOOR_SIZE) rotateDoor();
		}
		return merged;
	};
	const mergeCachedMap = (input) => {
		let merged = cacheMap.get(input);
		if (merged !== void 0) return merged;
		const hash = spanHash(input, 0, input.length);
		const slot = (hash & 16383) + doorBase;
		const wasSeen = door[slot] === (hash ^ doorEpoch) || door[slot ^ DOOR_SIZE] === (hash ^ doorEpoch - 1);
		if (wasSeen) {
			merged = prevCacheMap.get(input);
			if (merged !== void 0) {
				cacheMap.set(input, merged);
				return merged;
			}
		}
		merged = mergeClassList(input);
		if (wasSeen) {
			cacheMap.set(input, merged);
			if (++cacheCount > cacheSize) {
				cacheCount = 0;
				prevCacheMap = cacheMap;
				cacheMap = /* @__PURE__ */ new Map();
				rotateDoor();
			}
		} else {
			door[slot] = hash ^ doorEpoch;
			if (++doorMarks > DOOR_SIZE) rotateDoor();
		}
		return merged;
	};
	const seenBefore = (input) => {
		const hash = spanHash(input, 0, input.length);
		const slot = (hash & 16383) + doorBase;
		if (door[slot] === (hash ^ doorEpoch) || door[slot ^ DOOR_SIZE] === (hash ^ doorEpoch - 1)) return true;
		door[slot] = hash ^ doorEpoch;
		if (++doorMarks > DOOR_SIZE) rotateDoor();
		return false;
	};
	const mergeString = cacheSize === 0 ? mergeClassList : IS_JSC ? (input) => {
		const merged = cacheMap.get(input);
		return merged !== void 0 ? merged : mergeCachedMap(input);
	} : mergeCached;
	const merge = function() {
		return arguments.length === 1 && typeof arguments[0] === "string" ? mergeString(arguments[0]) : mergeString(twJoin.apply(null, arguments));
	};
	return {
		merge,
		mergeString,
		seenBefore: cacheSize === 0 ? () => false : seenBefore,
		mergeUncached: mergeClassList
	};
};
const resolveValue = (v, clsxMode) => {
	if (!v) return "";
	if (typeof v === "string") return v;
	let out = "";
	if (typeof v.length === "number" && (clsxMode ? Array.isArray(v) : true)) {
		const arr = v;
		for (let i = 0; i < arr.length; i++) {
			const item = arr[i];
			if (!item) continue;
			const r = typeof item === "string" ? item : resolveValue(item, clsxMode);
			if (r) {
				if (out) out += " ";
				out += r;
			}
		}
		return out;
	}
	if (clsxMode) {
		if (typeof v === "number") return "" + v;
		if (typeof v === "object") {
			for (const k in v) if (v[k]) {
				if (out) out += " ";
				out += k;
			}
		}
	}
	return out;
};
const joinArgs = (args, clsxMode) => {
	let s = "";
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		if (!a) continue;
		const r = typeof a === "string" ? a : resolveValue(a, clsxMode);
		if (r) {
			if (s) s += " ";
			s += r;
		}
	}
	return s;
};
/** join-only, `twJoin`-compatible (strings + nested arrays, falsy skipped) */
const twJoin = function() {
	return joinArgs(arguments, false);
};
const BUCKET_CAP = 256;
const BUCKET_MISS_CAP = 16;
const BUCKET_SKIP = 1024;
const CHURN_SIZE = 4096;
const wrapClsx = (mergeString, fresh) => {
	const seenBefore = fresh === void 0 ? () => true : fresh.seenBefore;
	const mergeUncached = fresh === void 0 ? mergeString : fresh.mergeUncached;
	let argCache = /* @__PURE__ */ new Map();
	let prevArgCache = /* @__PURE__ */ new Map();
	let argCount = 0;
	let lastHit = null;
	let churnKey = null;
	let churnOwn = [];
	let churnVal = [];
	let churnTick = 0;
	const churnLookup = (key, own, join) => {
		if (churnKey === null) {
			churnKey = new Array(CHURN_SIZE).fill("");
			churnOwn = new Array(CHURN_SIZE).fill("");
			churnVal = new Array(CHURN_SIZE).fill("");
		}
		const way0 = spanHash(key, 0, key.length) & 4094;
		if (churnKey[way0] === key && churnOwn[way0] === own) return churnVal[way0];
		if (churnKey[way0 | 1] === key && churnOwn[way0 | 1] === own) return churnVal[way0 | 1];
		const merged = mergeString(join ? own + " " + key : key);
		const slot = churnKey[way0] === "" ? way0 : way0 | (churnKey[way0 | 1] === "" ? 1 : churnTick++ & 1);
		churnKey[slot] = key;
		churnOwn[slot] = own;
		churnVal[slot] = merged;
		return merged;
	};
	const match3 = (e, v0, v1, v2) => {
		let k = 0;
		if (v0) {
			if (v0 !== e.a0) return false;
			k = 1;
		}
		if (v1) {
			if (v1 !== (k === 0 ? e.a0 : e.a1)) return false;
			k++;
		}
		if (v2) {
			if (v2 !== (k === 0 ? e.a0 : k === 1 ? e.a1 : e.a2)) return false;
			k++;
		}
		return k === e.t;
	};
	const matchN = (e, vals) => {
		const ea = e.a;
		let k = 0;
		for (let i = 0; i < vals.length; i++) {
			const v = vals[i];
			if (!v) continue;
			if (v !== ea[k]) return false;
			k++;
		}
		return k === e.t;
	};
	const resolveArgs = (vals, probed) => {
		const nArgs = vals.length;
		const pred = lastHit === null ? null : lastHit.n;
		if (!probed) {
			if (pred !== null && matchN(pred, vals)) {
				lastHit = pred;
				return pred.r;
			}
			if (lastHit !== null && lastHit !== pred && matchN(lastHit, vals)) return lastHit.r;
		}
		let first = "";
		let firstIdx = -1;
		let truthy = 0;
		let hasResolvedValue = false;
		for (let i = 0; i < nArgs; i++) {
			let v = vals[i];
			if (!v) continue;
			if (typeof v !== "string") {
				v = vals[i] = resolveValue(v, true);
				if (!v) continue;
				hasResolvedValue = true;
			}
			if (firstIdx < 0) {
				first = v;
				firstIdx = i;
			}
			truthy++;
		}
		if (truthy === 0) return "";
		if (truthy === 1) return mergeString(first);
		if (hasResolvedValue) {
			if (pred !== null && matchN(pred, vals)) {
				lastHit = pred;
				return pred.r;
			}
			if (lastHit !== null && lastHit !== pred && matchN(lastHit, vals)) return lastHit.r;
		}
		let bucket = argCache.get(first);
		if (bucket === void 0) {
			bucket = prevArgCache.get(first);
			if (bucket !== void 0) argCache.set(first, bucket);
		}
		let hit = null;
		if (bucket !== void 0) {
			if (bucket.skip > 0) {
				bucket.skip--;
				lastHit = null;
				let joined = first;
				for (let i = firstIdx + 1; i < nArgs; i++) {
					const v = vals[i];
					if (v) joined += " " + v;
				}
				return churnLookup(joined, "", false);
			}
			const entries = bucket.e;
			outer: for (let b = 0; b < entries.length; b++) {
				const e = entries[b];
				if (e.t !== truthy) continue;
				const ea = e.a;
				let k = 1;
				for (let i = firstIdx + 1; i < nArgs; i++) {
					const v = vals[i];
					if (v && v !== ea[k++]) continue outer;
				}
				hit = e;
				break;
			}
			if (hit !== null) bucket.miss = 0;
		}
		if (hit === null) {
			let joined = first;
			const a = [first];
			for (let i = firstIdx + 1; i < nArgs; i++) {
				const v = vals[i];
				if (!v) continue;
				joined += " " + v;
				a.push(v);
			}
			if (!seenBefore(joined)) return mergeUncached(joined);
			hit = {
				r: mergeString(joined),
				t: a.length,
				a0: a[0],
				a1: a[1],
				a2: a[2] ?? "",
				a,
				n: null
			};
			if (bucket === void 0) argCache.set(first, bucket = {
				e: [],
				miss: 0,
				skip: 0,
				at: 0
			});
			else if (++bucket.miss > BUCKET_MISS_CAP) {
				bucket.miss = BUCKET_MISS_CAP;
				bucket.skip = BUCKET_SKIP;
				bucket.e.length = 0;
				bucket.at = 0;
			}
			const entries = bucket.e;
			if (entries.length < BUCKET_CAP) entries.push(hit);
			else {
				entries[bucket.at] = hit;
				bucket.at = bucket.at + 1 & 255;
			}
			if (++argCount > 1e3) {
				argCount = 0;
				prevArgCache = argCache;
				argCache = /* @__PURE__ */ new Map();
			}
		}
		if (lastHit !== null && lastHit !== hit) lastHit.n = hit;
		lastHit = hit;
		return hit.r;
	};
	const mergeSingleValue = (value) => Array.isArray(value) ? resolveArgs(value.slice(), false) : mergeString(resolveValue(value, true));
	return function(v0, v1, v2) {
		const nArgs = arguments.length;
		if ((nArgs | 1) === 3) {
			const lh = lastHit;
			if (lh !== null) {
				const pred = lh.n;
				if (pred !== null && match3(pred, v0, v1, v2)) {
					lastHit = pred;
					return pred.r;
				}
				if (lh !== pred && match3(lh, v0, v1, v2)) return lh.r;
			}
			if (nArgs === 2 && typeof v1 === "string" && v1 !== "") {
				const bucket = argCache.get(v0);
				if (bucket !== void 0 && bucket.skip > 0) {
					bucket.skip--;
					lastHit = null;
					return churnLookup(v1, v0, true);
				}
			}
			return resolveArgs([
				v0,
				v1,
				v2
			], true);
		}
		if (nArgs === 1) return typeof v0 === "string" ? mergeString(v0) : mergeSingleValue(v0);
		const lh = lastHit;
		if (lh !== null) {
			const pred = lh.n;
			if (pred !== null) {
				const pa = pred.a;
				let k = 0;
				let ok = true;
				for (let i = 0; i < nArgs; i++) {
					const v = arguments[i];
					if (!v) continue;
					if (v !== pa[k]) {
						ok = false;
						break;
					}
					k++;
				}
				if (ok && k === pred.t) {
					lastHit = pred;
					return pred.r;
				}
			}
			if (lh !== pred) {
				const la = lh.a;
				let k = 0;
				let ok = true;
				for (let i = 0; i < nArgs; i++) {
					const v = arguments[i];
					if (!v) continue;
					if (v !== la[k]) {
						ok = false;
						break;
					}
					k++;
				}
				if (ok && k === lh.t) return lh.r;
			}
		}
		const vals = [];
		for (let i = 0; i < nArgs; i++) vals.push(arguments[i]);
		return resolveArgs(vals, true);
	};
};
// node_modules/cn/dist/index.js
const instance = /* @__PURE__ */ createEngine(tables_generated_default);
/**
* Merge Tailwind CSS classes with clsx-style arguments (strings, arrays,
* objects, conditionals). Drop-in replacement for `twMerge(clsx(...))`.
*/
const cn = /* @__PURE__ */ wrapClsx(instance.mergeString, instance);
instance.merge;
// node_modules/@radix-ui/react-compose-refs/dist/index.mjs
var __defProp$41 = Object.defineProperty;
var __name$41 = (target, value) => __defProp$41(target, "name", {
	value,
	configurable: true
});
function setRef$1(ref, value) {
	if (typeof ref === "function") return ref(value);
	else if (ref !== null && ref !== void 0) ref.current = value;
}
__name$41(setRef$1, "setRef");
function composeRefs(...refs) {
	return (node) => {
		let hasCleanup = false;
		const cleanups = refs.map((ref) => {
			const cleanup = setRef$1(ref, node);
			if (!hasCleanup && typeof cleanup == "function") hasCleanup = true;
			return cleanup;
		});
		if (hasCleanup) return () => {
			for (let i = 0; i < cleanups.length; i++) {
				const cleanup = cleanups[i];
				if (typeof cleanup == "function") cleanup();
				else setRef$1(refs[i], null);
			}
		};
	};
}
__name$41(composeRefs, "composeRefs");
function useComposedRefs(...refs) {
	return React.useCallback(composeRefs(...refs), refs);
}
__name$41(useComposedRefs, "useComposedRefs");
// node_modules/@radix-ui/utils/dist/aria.mjs
var __defProp$40 = Object.defineProperty;
var __name$40 = (target, value) => __defProp$40(target, "name", {
	value,
	configurable: true
});
function concatAriaDescribedby(...values) {
	const ids = /* @__PURE__ */ new Set();
	for (const value of values) {
		if (typeof value !== "string") continue;
		for (const id of value.trim().split(/\s+/)) if (id) ids.add(id);
	}
	return ids.size > 0 ? Array.from(ids).join(" ") : void 0;
}
__name$40(concatAriaDescribedby, "concatAriaDescribedby");
// node_modules/@radix-ui/utils/dist/type-checking.mjs
var __defProp$39 = Object.defineProperty;
var __name$39 = (target, value) => __defProp$39(target, "name", {
	value,
	configurable: true
});
function isFunction$3(value) {
	return !(!value || "[object Function]" !== {}.toString.call(value));
}
__name$39(isFunction$3, "isFunction");
function isPromiseLike(value) {
	return typeof value === "object" && value !== null && "then" in value;
}
__name$39(isPromiseLike, "isPromiseLike");
// node_modules/@radix-ui/utils/dist/react.mjs
var __defProp$38 = Object.defineProperty;
var __name$38 = (target, value) => __defProp$38(target, "name", {
	value,
	configurable: true
});
var use$1 = React[" use ".trim().toString()];
var REACT_LAZY_TYPE = Symbol.for("react.lazy");
function isLazyComponent(element) {
	return element != null && typeof element === "object" && "$$typeof" in element && element.$$typeof === REACT_LAZY_TYPE && "_payload" in element && isPromiseLike(element._payload);
}
__name$38(isLazyComponent, "isLazyComponent");
function whenMouse(handler) {
	return (event) => event.pointerType === "mouse" ? handler(event) : void 0;
}
__name$38(whenMouse, "whenMouse");
function useUnwrappedLazy(value) {
	let unwrapped = value;
	while (isLazyComponent(unwrapped) && typeof use$1 === "function") unwrapped = use$1(unwrapped._payload);
	return unwrapped;
}
__name$38(useUnwrappedLazy, "useUnwrappedLazy");
// node_modules/@radix-ui/react-slot/dist/index.mjs
var __defProp$37 = Object.defineProperty;
var __name$37 = (target, value) => __defProp$37(target, "name", {
	value,
	configurable: true
});
var use = React[" use ".trim().toString()];
// @__NO_SIDE_EFFECTS__
function createSlot(ownerName) {
	const Slot2 = React.forwardRef((props, forwardedRef) => {
		let { children, ...slotProps } = props;
		let slottableElement = null;
		let hasSlottable = false;
		const newChildren = [];
		children = useUnwrappedLazy(children);
		React.Children.forEach(children, (maybeSlottable) => {
			if (isSlottable(maybeSlottable)) {
				hasSlottable = true;
				const slottable = maybeSlottable;
				let child = "child" in slottable.props ? slottable.props.child : slottable.props.children;
				while (isLazyComponent(child) && typeof use === "function") child = use(child._payload);
				slottableElement = getSlottableElementFromSlottable(slottable, child);
				newChildren.push(slottableElement?.props?.children);
			} else newChildren.push(maybeSlottable);
		});
		if (slottableElement) slottableElement = React.cloneElement(slottableElement, void 0, newChildren);
		else if (!hasSlottable && React.Children.count(children) === 1 && React.isValidElement(children)) slottableElement = children;
		const slottableElementRef = slottableElement ? getElementRef$1(slottableElement) : void 0;
		const composedRef = useComposedRefs(forwardedRef, slottableElementRef);
		if (!slottableElement) {
			if (children || children === 0) throw new Error(hasSlottable ? createSlottableError(ownerName) : createSlotError(ownerName));
			return children;
		}
		const mergedProps = mergeProps(slotProps, slottableElement.props ?? {});
		if (slottableElement.type !== React.Fragment) mergedProps.ref = forwardedRef ? composedRef : slottableElementRef;
		return React.cloneElement(slottableElement, mergedProps);
	});
	Slot2.displayName = `${ownerName}.Slot`;
	return Slot2;
}
__name$37(createSlot, "createSlot");
var Slot$4 = /* @__PURE__ */ createSlot("Slot");
var SLOTTABLE_IDENTIFIER = Symbol.for("radix.slottable");
// @__NO_SIDE_EFFECTS__
function createSlottable(ownerName) {
	const Slottable2 = /* @__PURE__ */ __name$37((props) => "child" in props ? props.children(props.child) : props.children, "Slottable");
	Slottable2.displayName = `${ownerName}.Slottable`;
	Slottable2.__radixId = SLOTTABLE_IDENTIFIER;
	return Slottable2;
}
__name$37(createSlottable, "createSlottable");
var getSlottableElementFromSlottable = /* @__PURE__ */ __name$37((slottable, child) => {
	if ("child" in slottable.props) {
		if (!React.isValidElement(child)) return null;
		return React.cloneElement(child, void 0, slottable.props.children(child.props.children));
	}
	return React.isValidElement(child) ? child : null;
}, "getSlottableElementFromSlottable");
function mergeProps(slotProps, childProps) {
	const overrideProps = { ...childProps };
	for (const propName in childProps) {
		const slotPropValue = slotProps[propName];
		const childPropValue = childProps[propName];
		if (/^on[A-Z]/.test(propName)) {
			if (slotPropValue && childPropValue) overrideProps[propName] = (...args) => {
				const result = childPropValue(...args);
				slotPropValue(...args);
				return result;
			};
			else if (slotPropValue) overrideProps[propName] = slotPropValue;
		} else if (propName === "style") overrideProps[propName] = {
			...slotPropValue,
			...childPropValue
		};
		else if (propName === "className") overrideProps[propName] = [slotPropValue, childPropValue].filter(Boolean).join(" ");
		else if (propName === "aria-describedby") overrideProps[propName] = concatAriaDescribedby(childPropValue, slotPropValue);
	}
	return {
		...slotProps,
		...overrideProps
	};
}
__name$37(mergeProps, "mergeProps");
function getElementRef$1(element) {
	let getter = Object.getOwnPropertyDescriptor(element.props, "ref")?.get;
	let mayWarn = getter && "isReactWarning" in getter && getter.isReactWarning;
	if (mayWarn) return element.ref;
	getter = Object.getOwnPropertyDescriptor(element, "ref")?.get;
	mayWarn = getter && "isReactWarning" in getter && getter.isReactWarning;
	if (mayWarn) return element.props.ref;
	return element.props.ref || element.ref;
}
__name$37(getElementRef$1, "getElementRef");
function isSlottable(child) {
	return React.isValidElement(child) && typeof child.type === "function" && "__radixId" in child.type && child.type.__radixId === SLOTTABLE_IDENTIFIER;
}
__name$37(isSlottable, "isSlottable");
var createSlotError = /* @__PURE__ */ __name$37((ownerName) => {
	return `${ownerName} failed to slot onto its children. Expected a single React element child or \`Slottable\`.`;
}, "createSlotError");
var createSlottableError = /* @__PURE__ */ __name$37((ownerName) => {
	return `${ownerName} failed to slot onto its \`Slottable\`. Expected \`Slottable\` to receive a single React element child.`;
}, "createSlottableError");
// node_modules/@radix-ui/react-primitive/dist/index.mjs
var __defProp$36 = Object.defineProperty;
var __name$36 = (target, value) => __defProp$36(target, "name", {
	value,
	configurable: true
});
var Primitive = [
	"a",
	"button",
	"div",
	"form",
	"h2",
	"h3",
	"img",
	"input",
	"label",
	"li",
	"nav",
	"ol",
	"p",
	"select",
	"span",
	"svg",
	"ul"
].reduce((primitive, node) => {
	const Slot = /* @__PURE__ */ createSlot(`Primitive.${node}`);
	const Node = React.forwardRef((props, forwardedRef) => {
		const { asChild, ...primitiveProps } = props;
		const Comp = asChild ? Slot : node;
		if (typeof window !== "undefined") window[Symbol.for("radix-ui")] = true;
		return /* @__PURE__ */ jsx(Comp, {
			...primitiveProps,
			ref: forwardedRef
		});
	});
	Node.displayName = `Primitive.${node}`;
	return {
		...primitive,
		[node]: Node
	};
}, {});
function dispatchDiscreteCustomEvent(target, event) {
	if (target) ReactDOM.flushSync(() => target.dispatchEvent(event));
}
__name$36(dispatchDiscreteCustomEvent, "dispatchDiscreteCustomEvent");
// node_modules/@radix-ui/react-visually-hidden/dist/index.mjs
var __defProp$35 = Object.defineProperty;
var __name$35 = (target, value) => __defProp$35(target, "name", {
	value,
	configurable: true
});
var VISUALLY_HIDDEN_STYLES = Object.freeze({
	position: "absolute",
	border: 0,
	width: 1,
	height: 1,
	padding: 0,
	margin: -1,
	overflow: "hidden",
	clip: "rect(0, 0, 0, 0)",
	whiteSpace: "nowrap",
	wordWrap: "normal"
});
var VisuallyHidden = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$35(function VisuallyHidden2(props, forwardedRef) {
	return /* @__PURE__ */ jsx(Primitive.span, {
		...props,
		ref: forwardedRef,
		style: {
			...VISUALLY_HIDDEN_STYLES,
			...props.style
		}
	});
}, "VisuallyHidden"));
// node_modules/@radix-ui/react-context/dist/index.mjs
var __defProp$34 = Object.defineProperty;
var __name$34 = (target, value) => __defProp$34(target, "name", {
	value,
	configurable: true
});
// @__NO_SIDE_EFFECTS__
function createContext2(rootComponentName, defaultContext) {
	const Context = React.createContext(defaultContext);
	Context.displayName = rootComponentName + "Context";
	const Provider = /* @__PURE__ */ __name$34((props) => {
		const { children, ...context } = props;
		const value = React.useMemo(() => context, Object.values(context));
		return /* @__PURE__ */ jsx(Context.Provider, {
			value,
			children
		});
	}, "Provider");
	Provider.displayName = rootComponentName + "Provider";
	function useContext2(consumerName, options = {}) {
		const { optional = false } = options;
		const context = React.useContext(Context);
		if (context) return context;
		if (defaultContext !== void 0) return defaultContext;
		if (optional) return void 0;
		throw new Error(`\`${consumerName}\` must be used within \`${rootComponentName}\``);
	}
	__name$34(useContext2, "useContext");
	return [Provider, useContext2];
}
__name$34(createContext2, "createContext");
// @__NO_SIDE_EFFECTS__
function createContextScope(scopeName, createContextScopeDeps = []) {
	let defaultContexts = [];
	function createContext3(rootComponentName, defaultContext) {
		const BaseContext = React.createContext(defaultContext);
		BaseContext.displayName = rootComponentName + "Context";
		const index = defaultContexts.length;
		defaultContexts = [...defaultContexts, defaultContext];
		const Provider = /* @__PURE__ */ __name$34((props) => {
			const { scope, children, ...context } = props;
			const Context = scope?.[scopeName]?.[index] || BaseContext;
			const value = React.useMemo(() => context, Object.values(context));
			return /* @__PURE__ */ jsx(Context.Provider, {
				value,
				children
			});
		}, "Provider");
		Provider.displayName = rootComponentName + "Provider";
		function useContext2(consumerName, scope, options = {}) {
			const { optional = false } = options;
			const Context = scope?.[scopeName]?.[index] || BaseContext;
			const context = React.useContext(Context);
			if (context) return context;
			if (defaultContext !== void 0) return defaultContext;
			if (optional) return void 0;
			throw new Error(`\`${consumerName}\` must be used within \`${rootComponentName}\``);
		}
		__name$34(useContext2, "useContext");
		return [Provider, useContext2];
	}
	__name$34(createContext3, "createContext");
	const createScope = /* @__PURE__ */ __name$34(() => {
		const scopeContexts = defaultContexts.map((defaultContext) => {
			return React.createContext(defaultContext);
		});
		return /* @__PURE__ */ __name$34(function useScope(scope) {
			const contexts = scope?.[scopeName] || scopeContexts;
			return React.useMemo(() => ({ [`__scope${scopeName}`]: {
				...scope,
				[scopeName]: contexts
			} }), [scope, contexts]);
		}, "useScope");
	}, "createScope");
	createScope.scopeName = scopeName;
	return [createContext3, composeContextScopes(createScope, ...createContextScopeDeps)];
}
__name$34(createContextScope, "createContextScope");
function composeContextScopes(...scopes) {
	const baseScope = scopes[0];
	if (scopes.length === 1) return baseScope;
	const createScope = /* @__PURE__ */ __name$34(() => {
		const scopeHooks = scopes.map((createScope2) => ({
			useScope: createScope2(),
			scopeName: createScope2.scopeName
		}));
		return /* @__PURE__ */ __name$34(function useComposedScopes(overrideScopes) {
			const nextScopes = scopeHooks.reduce((nextScopes2, { useScope, scopeName }) => {
				const currentScope = useScope(overrideScopes)[`__scope${scopeName}`];
				return {
					...nextScopes2,
					...currentScope
				};
			}, {});
			return React.useMemo(() => ({ [`__scope${baseScope.scopeName}`]: nextScopes }), [nextScopes]);
		}, "useComposedScopes");
	}, "createScope");
	createScope.scopeName = baseScope.scopeName;
	return createScope;
}
__name$34(composeContextScopes, "composeContextScopes");
// node_modules/@radix-ui/utils/dist/can-use-dom.mjs
var canUseDOM = !!(typeof window !== "undefined" && window.document && window.document.createElement);
// node_modules/@radix-ui/react-use-layout-effect/dist/index.mjs
var useLayoutEffect2$1 = canUseDOM ? React.useLayoutEffect : () => {};
// node_modules/@radix-ui/react-collection/dist/index.mjs
var __defProp$33 = Object.defineProperty;
var __name$33 = (target, value) => __defProp$33(target, "name", {
	value,
	configurable: true
});
// @__NO_SIDE_EFFECTS__
function createCollection(name) {
	const PROVIDER_NAME = name + "CollectionProvider";
	const [createCollectionContext, createCollectionScope] = /* @__PURE__ */ createContextScope(PROVIDER_NAME);
	const [CollectionProviderImpl, useCollectionContext] = createCollectionContext(PROVIDER_NAME, {
		collectionRef: { current: null },
		itemMap: /* @__PURE__ */ new Map()
	});
	const CollectionProvider = /* @__PURE__ */ __name$33((props) => {
		const { scope, children } = props;
		const ref = React.useRef(null);
		const itemMap = React.useRef(/* @__PURE__ */ new Map()).current;
		return /* @__PURE__ */ jsx(CollectionProviderImpl, {
			scope,
			itemMap,
			collectionRef: ref,
			children
		});
	}, "CollectionProvider");
	CollectionProvider.displayName = PROVIDER_NAME;
	const COLLECTION_SLOT_NAME = name + "CollectionSlot";
	const CollectionSlotImpl = /* @__PURE__ */ createSlot(COLLECTION_SLOT_NAME);
	const CollectionSlot = React.forwardRef((props, forwardedRef) => {
		const { scope, children } = props;
		const composedRefs = useComposedRefs(forwardedRef, useCollectionContext(COLLECTION_SLOT_NAME, scope).collectionRef);
		return /* @__PURE__ */ jsx(CollectionSlotImpl, {
			ref: composedRefs,
			children
		});
	});
	CollectionSlot.displayName = COLLECTION_SLOT_NAME;
	const ITEM_SLOT_NAME = name + "CollectionItemSlot";
	const ITEM_DATA_ATTR = "data-radix-collection-item";
	const CollectionItemSlotImpl = /* @__PURE__ */ createSlot(ITEM_SLOT_NAME);
	const CollectionItemSlot = React.forwardRef((props, forwardedRef) => {
		const { scope, children, ...itemData } = props;
		const ref = React.useRef(null);
		const composedRefs = useComposedRefs(forwardedRef, ref);
		const context = useCollectionContext(ITEM_SLOT_NAME, scope);
		React.useEffect(() => {
			context.itemMap.set(ref, {
				ref,
				...itemData
			});
			return () => void context.itemMap.delete(ref);
		});
		return /* @__PURE__ */ jsx(CollectionItemSlotImpl, {
			[ITEM_DATA_ATTR]: "",
			ref: composedRefs,
			children
		});
	});
	CollectionItemSlot.displayName = ITEM_SLOT_NAME;
	function useCollection(scope) {
		const context = useCollectionContext(name + "CollectionConsumer", scope);
		return React.useCallback(() => {
			const collectionNode = context.collectionRef.current;
			if (!collectionNode) return [];
			const orderedNodes = Array.from(collectionNode.querySelectorAll(`[${ITEM_DATA_ATTR}]`));
			return Array.from(context.itemMap.values()).sort((a, b) => orderedNodes.indexOf(a.ref.current) - orderedNodes.indexOf(b.ref.current));
		}, [context.collectionRef, context.itemMap]);
	}
	__name$33(useCollection, "useCollection");
	return [
		{
			Provider: CollectionProvider,
			Slot: CollectionSlot,
			ItemSlot: CollectionItemSlot
		},
		useCollection,
		createCollectionScope
	];
}
__name$33(createCollection, "createCollection");
var OrderedDict = class _OrderedDict extends Map {
	static {
		__name$33(this, "OrderedDict");
	}
	#keyCache = null;
	constructor(entries) {
		super();
		for (const [key, value] of entries ?? []) this.set(key, value);
	}
	get #keys() {
		return this.#keyCache ??= [...super.keys()];
	}
	set(key, value) {
		if (this.#keyCache && !this.has(key)) this.#keyCache.push(key);
		super.set(key, value);
		return this;
	}
	/**
	* Sets a key-value pair so that it ends up at the given index.
	* - Existing keys are moved
	* - Negative indices count from the end of the resulting dictionary, so
	*   inserting at -1 makes the item the last one, -2 the second to last, etc.
	* - Out-of-range indices are clamped
	*/
	insert(index, key, value) {
		const has = this.has(key);
		const finalSize = has ? this.size : this.size + 1;
		const relativeIndex = toSafeInteger(index);
		const targetIndex = relativeIndex >= 0 ? Math.min(relativeIndex, finalSize - 1) : Math.max(finalSize + relativeIndex, 0);
		if (has ? this.#keys.indexOf(key) === targetIndex : targetIndex === this.size) {
			this.set(key, value);
			return this;
		}
		const keys = this.#keys.filter((existingKey) => existingKey !== key);
		keys.splice(targetIndex, 0, key);
		const entries = keys.map((entryKey) => [entryKey, entryKey === key ? value : this.get(entryKey)]);
		this.clear();
		for (const [entryKey, entryValue] of entries) this.set(entryKey, entryValue);
		return this;
	}
	with(index, key, value) {
		const copy = new _OrderedDict(this);
		copy.insert(index, key, value);
		return copy;
	}
	before(key) {
		const index = this.#keys.indexOf(key) - 1;
		if (index < 0) return;
		return this.entryAt(index);
	}
	/**
	* Sets a new key-value pair at the position before the given key.
	*/
	setBefore(key, newKey, value) {
		const index = this.#keys.indexOf(key);
		if (index === -1) return this;
		const currentIndex = this.#keys.indexOf(newKey);
		const targetIndex = currentIndex !== -1 && currentIndex < index ? index - 1 : index;
		return this.insert(targetIndex, newKey, value);
	}
	after(key) {
		let index = this.#keys.indexOf(key);
		index = index === -1 || index === this.size - 1 ? -1 : index + 1;
		if (index === -1) return;
		return this.entryAt(index);
	}
	/**
	* Sets a new key-value pair at the position after the given key.
	*/
	setAfter(key, newKey, value) {
		const index = this.#keys.indexOf(key);
		if (index === -1) return this;
		const currentIndex = this.#keys.indexOf(newKey);
		const targetIndex = currentIndex !== -1 && currentIndex <= index ? index : index + 1;
		return this.insert(targetIndex, newKey, value);
	}
	first() {
		return this.entryAt(0);
	}
	last() {
		return this.entryAt(-1);
	}
	clear() {
		this.#keyCache = null;
		return super.clear();
	}
	delete(key) {
		const deleted = super.delete(key);
		if (deleted) this.#keyCache = null;
		return deleted;
	}
	deleteAt(index) {
		const key = this.keyAt(index);
		if (key !== void 0) return this.delete(key);
		return false;
	}
	at(index) {
		const key = at(this.#keys, index);
		if (key !== void 0) return this.get(key);
	}
	entryAt(index) {
		const key = at(this.#keys, index);
		if (key !== void 0) return [key, this.get(key)];
	}
	indexOf(key) {
		return this.#keys.indexOf(key);
	}
	keyAt(index) {
		return at(this.#keys, index);
	}
	from(key, offset) {
		const index = this.indexOf(key);
		if (index === -1) return;
		let dest = index + offset;
		if (dest < 0) dest = 0;
		if (dest >= this.size) dest = this.size - 1;
		return this.at(dest);
	}
	keyFrom(key, offset) {
		const index = this.indexOf(key);
		if (index === -1) return;
		let dest = index + offset;
		if (dest < 0) dest = 0;
		if (dest >= this.size) dest = this.size - 1;
		return this.keyAt(dest);
	}
	find(predicate, thisArg) {
		let index = 0;
		for (const entry of this) {
			if (Reflect.apply(predicate, thisArg, [
				entry,
				index,
				this
			])) return entry;
			index++;
		}
	}
	findIndex(predicate, thisArg) {
		let index = 0;
		for (const entry of this) {
			if (Reflect.apply(predicate, thisArg, [
				entry,
				index,
				this
			])) return index;
			index++;
		}
		return -1;
	}
	filter(predicate, thisArg) {
		const entries = [];
		let index = 0;
		for (const entry of this) {
			if (Reflect.apply(predicate, thisArg, [
				entry,
				index,
				this
			])) entries.push(entry);
			index++;
		}
		return new _OrderedDict(entries);
	}
	map(callbackfn, thisArg) {
		const entries = [];
		let index = 0;
		for (const entry of this) {
			entries.push([entry[0], Reflect.apply(callbackfn, thisArg, [
				entry,
				index,
				this
			])]);
			index++;
		}
		return new _OrderedDict(entries);
	}
	reduce(...args) {
		const [callbackfn, initialValue] = args;
		const hasInitialValue = args.length > 1;
		if (!hasInitialValue && this.size === 0) throw new TypeError("Reduce of empty OrderedDict with no initial value");
		let index = 0;
		let accumulator = initialValue;
		for (const entry of this) {
			if (index === 0 && !hasInitialValue) accumulator = entry;
			else accumulator = Reflect.apply(callbackfn, this, [
				accumulator,
				entry,
				index,
				this
			]);
			index++;
		}
		return accumulator;
	}
	reduceRight(...args) {
		const [callbackfn, initialValue] = args;
		const hasInitialValue = args.length > 1;
		if (!hasInitialValue && this.size === 0) throw new TypeError("Reduce of empty OrderedDict with no initial value");
		let accumulator = initialValue;
		for (let index = this.size - 1; index >= 0; index--) {
			const entry = this.entryAt(index);
			if (index === this.size - 1 && !hasInitialValue) accumulator = entry;
			else accumulator = Reflect.apply(callbackfn, this, [
				accumulator,
				entry,
				index,
				this
			]);
		}
		return accumulator;
	}
	/**
	* Sorts the dictionary in place. This method mutates the dictionary and
	* returns a reference to the same object
	*
	* @param compareFn Function used to determine the order of the elements. It
	* is expected to return a negative value if the first argument is less than
	* the second argument, zero if they're equal, and a positive value otherwise.
	*/
	sort(compareFn) {
		if (typeof compareFn !== "function") throw new TypeError(`OrderedDict.sort requires a compare function`);
		const entries = [...this.entries()].sort(compareFn);
		this.clear();
		for (const [key, value] of entries) this.set(key, value);
		return this;
	}
	/**
	* Returns a copy of the dictionary with its elements sorted.
	*
	* @param compareFn Function used to determine the order of the elements. It
	* is expected to return a negative value if the first argument is less than
	* the second argument, zero if they're equal, and a positive value otherwise.
	*/
	toSorted(compareFn) {
		if (typeof compareFn !== "function") throw new TypeError(`OrderedDict.toSorted requires a compare function`);
		const entries = [...this.entries()].sort(compareFn);
		return new _OrderedDict(entries);
	}
	toReversed() {
		const reversed = new _OrderedDict();
		for (let index = this.size - 1; index >= 0; index--) {
			const key = this.keyAt(index);
			const element = this.get(key);
			reversed.set(key, element);
		}
		return reversed;
	}
	toSpliced(...args) {
		const entries = [...this.entries()];
		entries.splice(...args);
		return new _OrderedDict(entries);
	}
	slice(start, end) {
		const result = new _OrderedDict();
		for (const key of this.#keys.slice(start, end)) result.set(key, this.get(key));
		return result;
	}
	every(predicate, thisArg) {
		let index = 0;
		for (const entry of this) {
			if (!Reflect.apply(predicate, thisArg, [
				entry,
				index,
				this
			])) return false;
			index++;
		}
		return true;
	}
	some(predicate, thisArg) {
		let index = 0;
		for (const entry of this) {
			if (Reflect.apply(predicate, thisArg, [
				entry,
				index,
				this
			])) return true;
			index++;
		}
		return false;
	}
};
function at(array, index) {
	if ("at" in Array.prototype) return Array.prototype.at.call(array, index);
	const actualIndex = toSafeIndex(array, index);
	return actualIndex === -1 ? void 0 : array[actualIndex];
}
__name$33(at, "at");
function toSafeIndex(array, index) {
	const length = array.length;
	const relativeIndex = toSafeInteger(index);
	const actualIndex = relativeIndex >= 0 ? relativeIndex : length + relativeIndex;
	return actualIndex < 0 || actualIndex >= length ? -1 : actualIndex;
}
__name$33(toSafeIndex, "toSafeIndex");
function toSafeInteger(number) {
	return number !== number || number === 0 ? 0 : Math.trunc(number);
}
__name$33(toSafeInteger, "toSafeInteger");
// @__NO_SIDE_EFFECTS__
function createCollection2(name) {
	const PROVIDER_NAME = name + "CollectionProvider";
	const [createCollectionContext, createCollectionScope] = /* @__PURE__ */ createContextScope(PROVIDER_NAME);
	const [CollectionStableContextProvider, useStableCollectionContext] = createCollectionContext(PROVIDER_NAME);
	CollectionStableContextProvider.displayName = name + "CollectionStableContextProvider";
	const [CollectionStatefulContextProvider, useStatefulCollectionContext] = createCollectionContext(PROVIDER_NAME);
	CollectionStatefulContextProvider.displayName = name + "CollectionStatefulContextProvider";
	const CollectionProvider = /* @__PURE__ */ __name$33(({ state, ...props }) => {
		return state ? /* @__PURE__ */ jsx(CollectionProviderImpl, {
			...props,
			state
		}) : /* @__PURE__ */ jsx(CollectionInit, { ...props });
	}, "CollectionProvider");
	CollectionProvider.displayName = PROVIDER_NAME;
	const CollectionInit = /* @__PURE__ */ __name$33((props) => {
		const state = useInitCollection();
		return /* @__PURE__ */ jsx(CollectionProviderImpl, {
			...props,
			state
		});
	}, "CollectionInit");
	CollectionInit.displayName = name + "CollectionInit";
	const CollectionProviderImpl = /* @__PURE__ */ __name$33((props) => {
		const { scope, children, state } = props;
		const ref = React.useRef(null);
		const [collectionElement, setCollectionElement] = React.useState(null);
		const composeRefs = useComposedRefs(ref, setCollectionElement);
		const [collection, setCollection] = state;
		const registryRef = React.useRef(new OrderedDict());
		const getCollection = React.useCallback(() => {
			const registry = registryRef.current;
			if (!isInDocumentOrder(registry)) registry.sort(sortByDocumentPosition);
			return registry;
		}, []);
		React.useEffect(() => {
			if (!collectionElement) return;
			const observer = getChildListObserver(() => {
				setCollection(toDocumentOrder);
			});
			observer.observe(collectionElement, {
				childList: true,
				subtree: true
			});
			return () => {
				observer.disconnect();
			};
		}, [collectionElement, setCollection]);
		return /* @__PURE__ */ jsx(CollectionStableContextProvider, {
			scope,
			collectionElementRef: composeRefs,
			collectionElementRefObject: ref,
			getCollection,
			setCollection,
			registryRef,
			children: /* @__PURE__ */ jsx(CollectionStatefulContextProvider, {
				scope,
				collectionElement,
				collection,
				children
			})
		});
	}, "CollectionProviderImpl");
	CollectionProviderImpl.displayName = name + "CollectionProviderImpl";
	const COLLECTION_SLOT_NAME = name + "CollectionSlot";
	const CollectionSlotImpl = /* @__PURE__ */ createSlot(COLLECTION_SLOT_NAME);
	const CollectionSlot = React.forwardRef((props, forwardedRef) => {
		const { scope, children } = props;
		const context = useStableCollectionContext(COLLECTION_SLOT_NAME, scope);
		const { collection } = useStatefulCollectionContext(COLLECTION_SLOT_NAME, scope);
		const { setCollection } = context;
		const composedRefs = useComposedRefs(forwardedRef, context.collectionElementRef);
		useLayoutEffect2$1(() => {
			if (!isInDocumentOrder(collection)) setCollection(toDocumentOrder);
		});
		return /* @__PURE__ */ jsx(CollectionSlotImpl, {
			ref: composedRefs,
			children
		});
	});
	CollectionSlot.displayName = COLLECTION_SLOT_NAME;
	const ITEM_SLOT_NAME = name + "CollectionItemSlot";
	const ITEM_DATA_ATTR = "data-radix-collection-item";
	const CollectionItemSlotImpl = /* @__PURE__ */ createSlot(ITEM_SLOT_NAME);
	const CollectionItemSlot = React.forwardRef((props, forwardedRef) => {
		const { scope, children, ...itemData } = props;
		const ref = React.useRef(null);
		const { setCollection, registryRef } = useStableCollectionContext(ITEM_SLOT_NAME, scope);
		const itemDataRef = React.useRef(itemData);
		if (!shallowEqual(itemDataRef.current, itemData)) itemDataRef.current = itemData;
		const memoizedItemData = itemDataRef.current;
		const composedRefs = useComposedRefs(forwardedRef, React.useCallback((node) => {
			const registry = registryRef.current;
			if (node) registry.set(node, {
				...itemDataRef.current,
				element: node
			});
			else if (ref.current) registry.delete(ref.current);
		}, [registryRef]), ref);
		useLayoutEffect2$1(() => {
			const node = ref.current;
			const registry = registryRef.current;
			if (node && registry.has(node)) registry.set(node, {
				...memoizedItemData,
				element: node
			});
		}, [memoizedItemData, registryRef]);
		const registeredRef = React.useRef(null);
		React.useEffect(() => {
			const element = ref.current;
			const registered = registeredRef.current;
			if ((registered?.element ?? null) === element && (!element || registered?.itemData === memoizedItemData)) return;
			registeredRef.current = element ? {
				element,
				itemData: memoizedItemData
			} : null;
			setCollection((map) => {
				const next = new OrderedDict(map);
				if (registered && registered.element !== element) next.delete(registered.element);
				if (element) next.set(element, {
					...memoizedItemData,
					element
				});
				return next.sort(sortByDocumentPosition);
			});
		});
		React.useEffect(() => {
			return () => {
				const registered = registeredRef.current;
				registeredRef.current = null;
				if (!registered) return;
				setCollection((map) => {
					if (!map.has(registered.element)) return map;
					const next = new OrderedDict(map);
					next.delete(registered.element);
					return next;
				});
			};
		}, [setCollection]);
		return /* @__PURE__ */ jsx(CollectionItemSlotImpl, {
			[ITEM_DATA_ATTR]: "",
			ref: composedRefs,
			children
		});
	});
	CollectionItemSlot.displayName = ITEM_SLOT_NAME;
	function useInitCollection() {
		return React.useState(new OrderedDict());
	}
	__name$33(useInitCollection, "useInitCollection");
	function useCollection(scope) {
		const { collection } = useStatefulCollectionContext(name + "CollectionConsumer", scope);
		return collection;
	}
	__name$33(useCollection, "useCollection");
	function useGetCollection(scope) {
		const { getCollection } = useStableCollectionContext(name + "CollectionConsumer", scope);
		return getCollection;
	}
	__name$33(useGetCollection, "useGetCollection");
	return [{
		Provider: CollectionProvider,
		Slot: CollectionSlot,
		ItemSlot: CollectionItemSlot
	}, {
		createCollectionScope,
		useCollection,
		useGetCollection,
		useInitCollection
	}];
}
__name$33(createCollection2, "createCollection");
function shallowEqual(a, b) {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object") return false;
	if (a == null || b == null) return false;
	const keysA = Object.keys(a);
	const keysB = Object.keys(b);
	if (keysA.length !== keysB.length) return false;
	for (const key of keysA) {
		if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
		if (a[key] !== b[key]) return false;
	}
	return true;
}
__name$33(shallowEqual, "shallowEqual");
function isElementPreceding(a, b) {
	return !!(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_PRECEDING);
}
__name$33(isElementPreceding, "isElementPreceding");
function isInDocumentOrder(dict) {
	let previous;
	for (const element of dict.keys()) {
		if (previous) {
			const position = previous.compareDocumentPosition(element);
			if (!(position & Node.DOCUMENT_POSITION_DISCONNECTED) && position & Node.DOCUMENT_POSITION_PRECEDING) return false;
		}
		previous = element;
	}
	return true;
}
__name$33(isInDocumentOrder, "isInDocumentOrder");
function sortByDocumentPosition(a, b) {
	return !a[1].element || !b[1].element ? 0 : isElementPreceding(a[1].element, b[1].element) ? -1 : 1;
}
__name$33(sortByDocumentPosition, "sortByDocumentPosition");
function toDocumentOrder(map) {
	const sorted = map.toSorted(sortByDocumentPosition);
	return sorted.some(([key], index) => map.keyAt(index) !== key) ? sorted : map;
}
__name$33(toDocumentOrder, "toDocumentOrder");
function getChildListObserver(callback) {
	return new MutationObserver((mutationsList) => {
		for (const mutation of mutationsList) if (mutation.type === "childList") {
			callback();
			return;
		}
	});
}
__name$33(getChildListObserver, "getChildListObserver");
// node_modules/@radix-ui/utils/dist/dom.mjs
var __defProp$32 = Object.defineProperty;
var __name$32 = (target, value) => __defProp$32(target, "name", {
	value,
	configurable: true
});
function composeEventHandlers(originalEventHandler, ourEventHandler, { checkForDefaultPrevented = true } = {}) {
	return /* @__PURE__ */ __name$32(function handleEvent(event) {
		originalEventHandler?.(event);
		if (checkForDefaultPrevented === false || !event || !event.defaultPrevented) return ourEventHandler?.(event);
	}, "handleEvent");
}
__name$32(composeEventHandlers, "composeEventHandlers");
function isDocument(node) {
	return node.nodeType === Node.DOCUMENT_NODE;
}
__name$32(isDocument, "isDocument");
function getOwnerWindow(element) {
	if (!canUseDOM) throw new Error("Cannot access window outside of the DOM");
	return getOwnerDocument(element).defaultView ?? window;
}
__name$32(getOwnerWindow, "getOwnerWindow");
function getOwnerDocument(element) {
	if (!canUseDOM) throw new Error("Cannot access document outside of the DOM");
	if (element && isDocument(element)) return element;
	return element?.ownerDocument ?? document;
}
__name$32(getOwnerDocument, "getOwnerDocument");
function getActiveElement(node, activeDescendant = false) {
	const { activeElement } = getOwnerDocument(node);
	if (!activeElement?.nodeName) return null;
	if (isFrame(activeElement) && activeElement.contentDocument) return getActiveElement(activeElement.contentDocument.body, activeDescendant);
	if (activeDescendant) {
		const id = activeElement.getAttribute("aria-activedescendant");
		if (id) {
			const element = getOwnerDocument(activeElement).getElementById(id);
			if (element) return element;
		}
	}
	return activeElement;
}
__name$32(getActiveElement, "getActiveElement");
function isDocumentOrShadowRoot(node) {
	return node.nodeType === Node.DOCUMENT_NODE || node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && "activeElement" in node;
}
__name$32(isDocumentOrShadowRoot, "isDocumentOrShadowRoot");
function getRootActiveElement(node) {
	const ownerDocument = getOwnerDocument(node);
	const rootNode = node.getRootNode();
	if (isDocumentOrShadowRoot(rootNode)) return rootNode.activeElement ?? ownerDocument.activeElement;
	return ownerDocument.activeElement;
}
__name$32(getRootActiveElement, "getRootActiveElement");
function isFrame(element) {
	return element.tagName === "IFRAME";
}
__name$32(isFrame, "isFrame");
function getTabbableCandidates$1(container, { acceptNode, position } = {}) {
	const nodes = [];
	const document2 = getOwnerDocument(container);
	const isUntabbableRadio = createUntabbableRadioCheck();
	const walker = document2.createTreeWalker(container, NodeFilter.SHOW_ELEMENT, { acceptNode: /* @__PURE__ */ __name$32((node) => {
		if (node === position) return NodeFilter.FILTER_ACCEPT;
		return acceptNode ? acceptNode(node) : isTabbableCandidate(node) && !isUntabbableRadio(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
	}, "acceptNode") });
	while (walker.nextNode()) nodes.push(walker.currentNode);
	return nodes;
}
__name$32(getTabbableCandidates$1, "getTabbableCandidates");
function getNextTabbableCandidates(candidates, element) {
	const nextCandidates = candidates.slice(candidates.findIndex((candidate) => candidate === element) + 1);
	if (!element || !isRadioInputElement(element)) return nextCandidates;
	return nextCandidates.filter((candidate) => !isRadioInputElement(candidate) || candidate.checked || !isInSameRadioGroup(candidate, element));
}
__name$32(getNextTabbableCandidates, "getNextTabbableCandidates");
function createUntabbableRadioCheck() {
	const skippedRadios = /* @__PURE__ */ new Set();
	const visitedRadios = /* @__PURE__ */ new Set();
	return /* @__PURE__ */ __name$32(function isUntabbableRadio(element) {
		if (isRadioInputElement(element) && !visitedRadios.has(element)) {
			const radioGroup = getRadioGroup(element);
			const checkedRadio = radioGroup.find((radio) => radio.checked && isTabbableCandidate(radio) && isVisible(radio) && !radio.closest("[inert]"));
			for (const radio of radioGroup) {
				visitedRadios.add(radio);
				if (checkedRadio && radio !== checkedRadio) skippedRadios.add(radio);
			}
		}
		return skippedRadios.has(element);
	}, "isUntabbableRadio");
}
__name$32(createUntabbableRadioCheck, "createUntabbableRadioCheck");
function isInSameRadioGroup(element, otherElement) {
	if (!isRadioInputElement(element) || !isRadioInputElement(otherElement)) return false;
	if (element === otherElement) return true;
	return element.name !== "" && element.name === otherElement.name && element.form === otherElement.form && element.getRootNode() === otherElement.getRootNode();
}
__name$32(isInSameRadioGroup, "isInSameRadioGroup");
function getRadioGroup(radio) {
	if (!radio.name) return [radio];
	const rootNode = radio.getRootNode();
	return Array.from(rootNode.querySelectorAll("input[type=\"radio\"]")).filter((otherRadio) => isInSameRadioGroup(otherRadio, radio));
}
__name$32(getRadioGroup, "getRadioGroup");
function isNode$1(target) {
	return target != null && typeof target.nodeType === "number";
}
__name$32(isNode$1, "isNode");
function isShadowRoot$1(node) {
	return node.nodeType === Node.DOCUMENT_FRAGMENT_NODE && "host" in node;
}
__name$32(isShadowRoot$1, "isShadowRoot");
function isDOMElement(node) {
	return node.nodeType === Node.ELEMENT_NODE;
}
__name$32(isDOMElement, "isDOMElement");
function isHTMLElement$1(element) {
	return "offsetParent" in element;
}
__name$32(isHTMLElement$1, "isHTMLElement");
function isSVGElement(element) {
	return "ownerSVGElement" in element;
}
__name$32(isSVGElement, "isSVGElement");
function isHTMLOrSVGElement(element) {
	return "offsetParent" in element || "ownerSVGElement" in element;
}
__name$32(isHTMLOrSVGElement, "isHTMLOrSVGElement");
function isFormElement(element) {
	return element?.tagName === "FORM";
}
__name$32(isFormElement, "isFormElement");
function addFormResetListener(form, onReset) {
	const ownerWindow = getOwnerWindow(form);
	let pendingReset = null;
	const handleReset = /* @__PURE__ */ __name$32((event) => {
		pendingReset?.settle();
		const eventPath = event.composedPath();
		const lastTarget = eventPath[eventPath.length - 1];
		const discard = /* @__PURE__ */ __name$32(() => {
			pendingReset = null;
			lastTarget?.removeEventListener("reset", handlePathEnd);
			ownerWindow.clearTimeout(timerId);
		}, "discard");
		const settle = /* @__PURE__ */ __name$32(() => {
			discard();
			if (!event.defaultPrevented) onReset(event);
		}, "settle");
		const handlePathEnd = /* @__PURE__ */ __name$32((endEvent) => {
			if (endEvent === event) settle();
		}, "handlePathEnd");
		lastTarget?.addEventListener("reset", handlePathEnd);
		const timerId = ownerWindow.setTimeout(settle);
		pendingReset = {
			settle,
			discard
		};
	}, "handleReset");
	form.addEventListener("reset", handleReset);
	return () => {
		form.removeEventListener("reset", handleReset);
		pendingReset?.discard();
	};
}
__name$32(addFormResetListener, "addFormResetListener");
function isInputElement(element) {
	return element.tagName === "INPUT";
}
__name$32(isInputElement, "isInputElement");
function isRadioInputElement(element) {
	return element.tagName === "INPUT" && element.type === "radio";
}
__name$32(isRadioInputElement, "isRadioInputElement");
function isFieldsetDisabled(element) {
	return getFieldsets(element).some((fieldset) => fieldset.disabled);
}
__name$32(isFieldsetDisabled, "isFieldsetDisabled");
function getFieldsets(element) {
	const fieldsets = [];
	let fieldset = element?.closest("fieldset");
	while (fieldset) {
		if (!Array.from(fieldset.children).find((child) => child.tagName === "LEGEND")?.contains(element)) fieldsets.push(fieldset);
		fieldset = fieldset.parentElement?.closest("fieldset");
	}
	return fieldsets;
}
__name$32(getFieldsets, "getFieldsets");
function isTabbableCandidate(element) {
	const isHiddenInput = isInputElement(element) && element.type === "hidden";
	if (element.disabled || element.matches(":disabled") || element.hidden || isHiddenInput) return false;
	return element.tabIndex >= 0;
}
__name$32(isTabbableCandidate, "isTabbableCandidate");
function getTabbableEdges(container) {
	const candidates = getTabbableCandidates$1(container);
	return [findVisible(candidates, container), findVisible(candidates.reverse(), container)];
}
__name$32(getTabbableEdges, "getTabbableEdges");
function findVisible(elements, container) {
	const canUseCheckVisibility = typeof container.checkVisibility === "function" && container.checkVisibility({ checkVisibilityCSS: true });
	for (const element of elements) if (!(canUseCheckVisibility ? !element.checkVisibility({ checkVisibilityCSS: true }) : isHidden(element, { upTo: container }))) return element;
}
__name$32(findVisible, "findVisible");
function isVisible(element) {
	return element.checkVisibility?.({ checkVisibilityCSS: true }) ?? !isHidden(element, {});
}
__name$32(isVisible, "isVisible");
function isHidden(node, { upTo }) {
	const ownerWindow = getOwnerWindow(node);
	if (ownerWindow.getComputedStyle(node).visibility === "hidden") return true;
	while (node) {
		if (upTo !== void 0 && node === upTo) return false;
		if (ownerWindow.getComputedStyle(node).display === "none") return true;
		node = node.parentElement;
	}
	return false;
}
__name$32(isHidden, "isHidden");
function getRadixDataAttributes(component, part) {
	return { [`data-radix-${component + "-" + part}`]: "" };
}
__name$32(getRadixDataAttributes, "getRadixDataAttributes");
function queryRadixElement(component, part, element) {
	if (!element) return null;
	return element.querySelector(`[data-radix-${component}-${part}]`);
}
__name$32(queryRadixElement, "queryRadixElement");
function closestRadixElement(component, part, element) {
	if (!element) return null;
	return element.closest(`[data-radix-${component}-${part}]`);
}
__name$32(closestRadixElement, "closestRadixElement");
// node_modules/@radix-ui/react-use-effect-event/dist/index.mjs
var __defProp$31 = Object.defineProperty;
var __name$31 = (target, value) => __defProp$31(target, "name", {
	value,
	configurable: true
});
var useReactEffectEvent = React[" useEffectEvent ".trim().toString()];
var useReactInsertionEffect$1 = React[" useInsertionEffect ".trim().toString()];
function useEffectEvent(callback) {
	if (typeof useReactEffectEvent === "function") return useReactEffectEvent(callback);
	const ref = React.useRef(() => {
		throw new Error("Cannot call an event handler while rendering.");
	});
	if (typeof useReactInsertionEffect$1 === "function") useReactInsertionEffect$1(() => {
		ref.current = callback;
	});
	else useLayoutEffect2$1(() => {
		ref.current = callback;
	});
	return React.useMemo(() => ((...args) => ref.current?.(...args)), []);
}
__name$31(useEffectEvent, "useEffectEvent");
// node_modules/@radix-ui/react-use-controllable-state/dist/index.mjs
var __defProp$30 = Object.defineProperty;
var __name$30 = (target, value) => __defProp$30(target, "name", {
	value,
	configurable: true
});
var useInsertionEffect$1 = React[" useInsertionEffect ".trim().toString()] || useLayoutEffect2$1;
function useControllableState({ prop, defaultProp, onChange = /* @__PURE__ */ __name$30(() => {}, "onChange"), caller }) {
	const [uncontrolledProp, setUncontrolledProp, onChangeRef] = useUncontrolledState({
		defaultProp,
		onChange
	});
	const isControlled = prop !== void 0;
	return [isControlled ? prop : uncontrolledProp, React.useCallback((nextValue) => {
		if (isControlled) {
			const value2 = isFunction$2(nextValue) ? nextValue(prop) : nextValue;
			if (value2 !== prop) onChangeRef.current?.(value2);
		} else setUncontrolledProp(nextValue);
	}, [
		isControlled,
		prop,
		setUncontrolledProp,
		onChangeRef
	])];
}
__name$30(useControllableState, "useControllableState");
function useUncontrolledState({ defaultProp, onChange }) {
	const [value, setValue] = React.useState(defaultProp);
	const prevValueRef = React.useRef(value);
	const onChangeRef = React.useRef(onChange);
	useInsertionEffect$1(() => {
		onChangeRef.current = onChange;
	}, [onChange]);
	React.useEffect(() => {
		if (prevValueRef.current !== value) {
			onChangeRef.current?.(value);
			prevValueRef.current = value;
		}
	}, [value, prevValueRef]);
	return [
		value,
		setValue,
		onChangeRef
	];
}
__name$30(useUncontrolledState, "useUncontrolledState");
function isFunction$2(value) {
	return typeof value === "function";
}
__name$30(isFunction$2, "isFunction");
var SYNC_STATE = Symbol("RADIX:SYNC_STATE");
function useControllableStateReducer(reducer, userArgs, initialArg, init) {
	const { prop: controlledState, defaultProp, onChange: onChangeProp, caller } = userArgs;
	const isControlled = controlledState !== void 0;
	const onChange = useEffectEvent(onChangeProp);
	const args = [{
		...initialArg,
		state: defaultProp
	}];
	if (init) args.push(init);
	const [internalState, dispatch] = React.useReducer((state2, action) => {
		if (action.type === SYNC_STATE) return {
			...state2,
			state: action.state
		};
		const next = reducer(state2, action);
		if (isControlled && !Object.is(next.state, state2.state)) onChange(next.state);
		return next;
	}, ...args);
	const uncontrolledState = internalState.state;
	const prevValueRef = React.useRef(uncontrolledState);
	React.useEffect(() => {
		if (prevValueRef.current !== uncontrolledState) {
			prevValueRef.current = uncontrolledState;
			if (!isControlled) onChange(uncontrolledState);
		}
	}, [
		uncontrolledState,
		prevValueRef,
		isControlled
	]);
	const state = React.useMemo(() => {
		if (controlledState !== void 0) return {
			...internalState,
			state: controlledState
		};
		return internalState;
	}, [internalState, controlledState]);
	React.useEffect(() => {
		if (isControlled && !Object.is(controlledState, internalState.state)) dispatch({
			type: SYNC_STATE,
			state: controlledState
		});
	}, [
		controlledState,
		internalState.state,
		isControlled
	]);
	return [state, dispatch];
}
__name$30(useControllableStateReducer, "useControllableStateReducer");
// node_modules/@radix-ui/react-presence/dist/index.mjs
var __defProp$29 = Object.defineProperty;
var __name$29 = (target, value) => __defProp$29(target, "name", {
	value,
	configurable: true
});
function useStateMachine(initialState, machine) {
	const [state, setState] = React.useState(initialState);
	const stateRef = React.useRef(state);
	return [state, React.useCallback((event) => {
		const nextState = machine[stateRef.current][event];
		if (nextState !== void 0) {
			stateRef.current = nextState;
			setState(nextState);
		}
	}, [machine])];
}
__name$29(useStateMachine, "useStateMachine");
var Presence = /* @__PURE__ */ __name$29((props) => {
	const { present, children } = props;
	const presence = usePresence(present);
	const child = typeof children === "function" ? children({ present: presence.isPresent }) : React.Children.only(children);
	const ref = useStableComposedRefs(presence.ref, getElementRef(child));
	return typeof children === "function" || presence.isPresent ? React.cloneElement(child, { ref }) : null;
}, "Presence");
var PRESENCE_MACHINE = {
	mounted: {
		UNMOUNT: "unmounted",
		ANIMATION_OUT: "unmountSuspended"
	},
	unmountSuspended: {
		MOUNT: "mounted",
		ANIMATION_END: "unmounted"
	},
	unmounted: { MOUNT: "mounted" }
};
function usePresence(present) {
	const mountedRef = React.useRef(false);
	const animationCleanupRef = React.useRef(void 0);
	const stylesRef = React.useRef(null);
	const prevPresentRef = React.useRef(present);
	const prevAnimationNameRef = React.useRef("none");
	const mountAnimationNameRef = React.useRef(void 0);
	const [state, send] = useStateMachine(present ? "mounted" : "unmounted", PRESENCE_MACHINE);
	useLayoutEffect2$1(() => {
		mountedRef.current = true;
		if (!animationCleanupRef.current) send("ANIMATION_END");
		return () => {
			mountedRef.current = false;
		};
	}, [send]);
	React.useEffect(() => {
		if (state === "mounted") {
			prevAnimationNameRef.current = mountAnimationNameRef.current ?? getAnimationName(stylesRef.current);
			mountAnimationNameRef.current = void 0;
		} else prevAnimationNameRef.current = "none";
	}, [state]);
	useLayoutEffect2$1(() => {
		const styles = stylesRef.current;
		const wasPresent = prevPresentRef.current;
		if (wasPresent !== present) {
			const prevAnimationName = prevAnimationNameRef.current;
			const currentAnimationName = getAnimationName(styles);
			if (present) {
				mountAnimationNameRef.current = currentAnimationName;
				send("MOUNT");
			} else if (currentAnimationName === "none" || styles?.display === "none") send("UNMOUNT");
			else if (wasPresent && prevAnimationName !== currentAnimationName) send("ANIMATION_OUT");
			else send("UNMOUNT");
			prevPresentRef.current = present;
		}
	}, [present, send]);
	const subscribeToAnimation = React.useCallback((node) => {
		let timeoutId;
		let restoreFillMode;
		const ownerWindow = getOwnerWindow(node);
		const handleAnimationEnd = /* @__PURE__ */ __name$29((event) => {
			const isCurrentAnimation = getAnimationName(stylesRef.current).includes(CSS.escape(event.animationName));
			if (event.target === node && isCurrentAnimation) {
				send("ANIMATION_END");
				if (!prevPresentRef.current) {
					if (!restoreFillMode) {
						const originalFillMode = node.style.animationFillMode;
						restoreFillMode = /* @__PURE__ */ __name$29(() => {
							if (node.style.animationFillMode === "forwards") node.style.animationFillMode = originalFillMode;
						}, "restoreFillMode");
					}
					node.style.animationFillMode = "forwards";
					ownerWindow.clearTimeout(timeoutId);
					timeoutId = ownerWindow.setTimeout(() => {
						restoreFillMode?.();
						restoreFillMode = void 0;
					});
				}
			}
		}, "handleAnimationEnd");
		const handleAnimationStart = /* @__PURE__ */ __name$29((event) => {
			if (event.target === node) prevAnimationNameRef.current = getAnimationName(stylesRef.current);
		}, "handleAnimationStart");
		node.addEventListener("animationstart", handleAnimationStart);
		node.addEventListener("animationcancel", handleAnimationEnd);
		node.addEventListener("animationend", handleAnimationEnd);
		return () => {
			ownerWindow.clearTimeout(timeoutId);
			restoreFillMode?.();
			node.removeEventListener("animationstart", handleAnimationStart);
			node.removeEventListener("animationcancel", handleAnimationEnd);
			node.removeEventListener("animationend", handleAnimationEnd);
		};
	}, [send]);
	return {
		isPresent: ["mounted", "unmountSuspended"].includes(state),
		ref: React.useCallback((node) => {
			animationCleanupRef.current?.();
			animationCleanupRef.current = void 0;
			if (node) {
				const styles = getOwnerWindow(node).getComputedStyle(node);
				stylesRef.current = styles;
				mountAnimationNameRef.current = getAnimationName(styles);
				animationCleanupRef.current = subscribeToAnimation(node);
			} else {
				stylesRef.current = null;
				queueMicrotask(() => {
					if (mountedRef.current && !animationCleanupRef.current) send("ANIMATION_END");
				});
			}
		}, [send, subscribeToAnimation])
	};
}
__name$29(usePresence, "usePresence");
function setRef(ref, value) {
	if (typeof ref === "function") return ref(value);
	else if (ref !== null && ref !== void 0) ref.current = value;
}
__name$29(setRef, "setRef");
function useStableComposedRefs(...refs) {
	const refsRef = React.useRef(refs);
	refsRef.current = refs;
	const attachedRefsRef = React.useRef([]);
	return React.useCallback((node) => {
		if (node === null) {
			const attachedRefs = attachedRefsRef.current;
			attachedRefsRef.current = [];
			for (const ref of attachedRefs) setRef(ref, null);
			return;
		}
		const currentRefs = refsRef.current;
		attachedRefsRef.current = currentRefs;
		let hasCleanup = false;
		const cleanups = currentRefs.map((ref) => {
			const cleanup = setRef(ref, node);
			if (!hasCleanup && typeof cleanup === "function") hasCleanup = true;
			return cleanup;
		});
		if (hasCleanup) return () => {
			attachedRefsRef.current = [];
			for (let i = 0; i < cleanups.length; i++) {
				const cleanup = cleanups[i];
				if (typeof cleanup === "function") cleanup();
				else setRef(currentRefs[i], null);
			}
		};
	}, []);
}
__name$29(useStableComposedRefs, "useStableComposedRefs");
function getAnimationName(styles) {
	return styles?.animationName || "none";
}
__name$29(getAnimationName, "getAnimationName");
function getElementRef(element) {
	let getter = Object.getOwnPropertyDescriptor(element.props, "ref")?.get;
	let mayWarn = getter && "isReactWarning" in getter && getter.isReactWarning;
	if (mayWarn) return element.ref;
	getter = Object.getOwnPropertyDescriptor(element, "ref")?.get;
	mayWarn = getter && "isReactWarning" in getter && getter.isReactWarning;
	if (mayWarn) return element.props.ref;
	return element.props.ref || element.ref;
}
__name$29(getElementRef, "getElementRef");
// node_modules/@radix-ui/react-id/dist/index.mjs
var __defProp$28 = Object.defineProperty;
var __name$28 = (target, value) => __defProp$28(target, "name", {
	value,
	configurable: true
});
var useReactId = React[" useId ".trim().toString()];
var count = 0;
function useIdModern(deterministicId) {
	const id = useReactId();
	return deterministicId || `radix-${id}`;
}
__name$28(useIdModern, "useIdModern");
function useIdLegacy(deterministicId) {
	const [id, setId] = React.useState(void 0);
	useLayoutEffect2$1(() => {
		if (!deterministicId) setId((reactId) => reactId ?? String(count++));
	}, [deterministicId]);
	return deterministicId || (id ? `radix-${id}` : "");
}
__name$28(useIdLegacy, "useIdLegacy");
var useId = typeof useReactId === "function" ? useIdModern : useIdLegacy;
// node_modules/@radix-ui/react-collapsible/dist/index.mjs
var __defProp$27 = Object.defineProperty;
var __name$27 = (target, value) => __defProp$27(target, "name", {
	value,
	configurable: true
});
var COLLAPSIBLE_NAME = "Collapsible";
var [createCollapsibleContext, createCollapsibleScope] = /* @__PURE__ */ createContextScope(COLLAPSIBLE_NAME);
var [CollapsibleProvider, useCollapsibleContext] = createCollapsibleContext(COLLAPSIBLE_NAME);
var Collapsible$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$27(function Collapsible2(props, forwardedRef) {
	const { __scopeCollapsible, open: openProp, defaultOpen, disabled, onOpenChange, ...collapsibleProps } = props;
	const [open, setOpen] = useControllableState({
		prop: openProp,
		defaultProp: defaultOpen ?? false,
		onChange: onOpenChange,
		caller: COLLAPSIBLE_NAME
	});
	return /* @__PURE__ */ jsx(CollapsibleProvider, {
		scope: __scopeCollapsible,
		disabled,
		contentId: useId(),
		open,
		onOpenToggle: React.useCallback(() => setOpen((prevOpen) => !prevOpen), [setOpen]),
		children: /* @__PURE__ */ jsx(Primitive.div, {
			"data-state": getState$3(open),
			"data-disabled": disabled ? "" : void 0,
			...collapsibleProps,
			ref: forwardedRef
		})
	});
}, "Collapsible"));
var TRIGGER_NAME$4 = "CollapsibleTrigger";
var CollapsibleTrigger$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$27(function CollapsibleTrigger2(props, forwardedRef) {
	const { __scopeCollapsible, ...triggerProps } = props;
	const context = useCollapsibleContext(TRIGGER_NAME$4, __scopeCollapsible);
	return /* @__PURE__ */ jsx(Primitive.button, {
		type: "button",
		"aria-controls": context.open ? context.contentId : void 0,
		"aria-expanded": context.open || false,
		"data-state": getState$3(context.open),
		"data-disabled": context.disabled ? "" : void 0,
		disabled: context.disabled,
		...triggerProps,
		ref: forwardedRef,
		onClick: composeEventHandlers(props.onClick, context.onOpenToggle)
	});
}, "CollapsibleTrigger"));
var CONTENT_NAME$7 = "CollapsibleContent";
var contentDimensions = {
	"--radix-collapsible-content-height": "var(--radix-collapsible-measured-height)",
	"--radix-collapsible-content-width": "var(--radix-collapsible-measured-width)"
};
var CollapsibleContent$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$27(function CollapsibleContent2(props, forwardedRef) {
	const { forceMount, ...contentProps } = props;
	const context = useCollapsibleContext(CONTENT_NAME$7, props.__scopeCollapsible);
	return /* @__PURE__ */ jsx(Presence, {
		present: forceMount || context.open,
		children: ({ present }) => /* @__PURE__ */ jsx(CollapsibleContentImpl, {
			...contentProps,
			ref: forwardedRef,
			present
		})
	});
}, "CollapsibleContent"));
var CollapsibleContentImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$27(function CollapsibleContentImpl2(props, forwardedRef) {
	const { __scopeCollapsible, present, children, ...contentProps } = props;
	const context = useCollapsibleContext(CONTENT_NAME$7, __scopeCollapsible);
	const [isPresent, setIsPresent] = React.useState(present);
	const ref = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	const heightRef = React.useRef(void 0);
	const height = heightRef.current;
	const widthRef = React.useRef(void 0);
	const width = widthRef.current;
	const isOpen = context.open || isPresent;
	const isMountAnimationPreventedRef = React.useRef(isOpen);
	const originalStylesRef = React.useRef(void 0);
	const hasExitPlayedRef = React.useRef(false);
	React.useEffect(() => {
		const rAF = requestAnimationFrame(() => isMountAnimationPreventedRef.current = false);
		return () => {
			cancelAnimationFrame(rAF);
			isMountAnimationPreventedRef.current = true;
		};
	}, []);
	useLayoutEffect2$1(() => {
		const node = ref.current;
		if (node) {
			hasExitPlayedRef.current = !present && heightRef.current !== void 0 && getRunningAnimations(node).every((animation) => animation.currentTime);
			originalStylesRef.current = originalStylesRef.current || {
				transitionDuration: node.style.transitionDuration,
				animationName: node.style.animationName
			};
			node.style.transitionDuration = "0s";
			node.style.animationName = "none";
			const { style } = node;
			const defaults = heightRef.current === void 0 ? Object.entries(contentDimensions).filter(([property, value]) => style.getPropertyValue(property) === value) : [];
			for (const [property] of defaults) style.removeProperty(property);
			const rect = node.getBoundingClientRect();
			heightRef.current = rect.height;
			widthRef.current = rect.width;
			style.setProperty("--radix-collapsible-measured-height", `${rect.height}px`);
			style.setProperty("--radix-collapsible-measured-width", `${rect.width}px`);
			for (const [property, value] of defaults) style.setProperty(property, value);
			if (!isMountAnimationPreventedRef.current) {
				node.style.transitionDuration = originalStylesRef.current.transitionDuration;
				node.style.animationName = originalStylesRef.current.animationName;
			}
		}
	}, [context.open, present]);
	useLayoutEffect2$1(() => {
		if (ref.current && isPresent !== present) setIsPresent(present);
	}, [isPresent, present]);
	useLayoutEffect2$1(() => {
		if (!isOpen && hasExitPlayedRef.current) {
			for (const animation of getRunningAnimations(ref.current)) if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
		}
	}, [isOpen]);
	return /* @__PURE__ */ jsx(Primitive.div, {
		"data-state": getState$3(context.open),
		"data-disabled": context.disabled ? "" : void 0,
		id: context.contentId,
		hidden: !isOpen,
		...contentProps,
		ref: composedRefs,
		style: {
			...contentDimensions,
			[`--radix-collapsible-measured-height`]: height !== void 0 ? `${height}px` : void 0,
			[`--radix-collapsible-measured-width`]: width !== void 0 ? `${width}px` : void 0,
			...props.style
		},
		children: isOpen && children
	});
}, "CollapsibleContentImpl"));
function getState$3(open) {
	return open ? "open" : "closed";
}
__name$27(getState$3, "getState");
function getRunningAnimations(node) {
	return (node?.getAnimations?.() ?? []).filter((animation) => "animationName" in animation && animation.playState === "running");
}
__name$27(getRunningAnimations, "getRunningAnimations");
// node_modules/@radix-ui/react-direction/dist/index.mjs
var __defProp$26 = Object.defineProperty;
var __name$26 = (target, value) => __defProp$26(target, "name", {
	value,
	configurable: true
});
var Direction$2 = {
	LTR: "ltr",
	RTL: "rtl"
};
var DirectionContext = React.createContext(void 0);
function useDirection(localDir) {
	const globalDir = React.useContext(DirectionContext);
	return localDir || globalDir || Direction$2.LTR;
}
__name$26(useDirection, "useDirection");
// node_modules/@radix-ui/react-use-callback-ref/dist/index.mjs
var __defProp$25 = Object.defineProperty;
var __name$25 = (target, value) => __defProp$25(target, "name", {
	value,
	configurable: true
});
var useReactInsertionEffect = React[" useInsertionEffect ".trim().toString()];
function useCallbackRef$1(callback) {
	const callbackRef = React.useRef(callback);
	if (typeof useReactInsertionEffect === "function") useReactInsertionEffect(() => {
		callbackRef.current = callback;
	});
	else useLayoutEffect2$1(() => {
		callbackRef.current = callback;
	});
	return React.useMemo(() => ((...args) => callbackRef.current?.(...args)), []);
}
__name$25(useCallbackRef$1, "useCallbackRef");
// node_modules/@radix-ui/react-dismissable-layer/dist/index.mjs
var __defProp$24 = Object.defineProperty;
var __name$24 = (target, value) => __defProp$24(target, "name", {
	value,
	configurable: true
});
var [createDismissableLayerProviderContext, createDismissableLayerScope] = /* @__PURE__ */ createContextScope("DismissableLayer");
var [DismissableLayerProviderContextProvider, useDismissableLayerProviderContext] = createDismissableLayerProviderContext("DismissableLayerProvider", { onInertElementsAdded: /* @__PURE__ */ __name$24(() => void 0, "onInertElementsAdded") });
var CONTEXT_UPDATE = "dismissableLayer.update";
var POINTER_DOWN_OUTSIDE = "dismissableLayer.pointerDownOutside";
var FOCUS_OUTSIDE = "dismissableLayer.focusOutside";
var originalBodyPointerEvents;
var DismissableLayerContext = React.createContext({
	layers: /* @__PURE__ */ new Set(),
	layersWithOutsidePointerEventsDisabled: /* @__PURE__ */ new Set(),
	branches: /* @__PURE__ */ new Set(),
	inertCallbacks: /* @__PURE__ */ new Map(),
	dismissableSurfaces: /* @__PURE__ */ new Set(),
	parentLayerRefs: /* @__PURE__ */ new WeakMap()
});
var ParentLayerContext = React.createContext(null);
var bodyPointerEventsObserver = null;
var DismissableLayer = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$24(function DismissableLayer2(props, forwardedRef) {
	const { disableOutsidePointerEvents = false, deferPointerDownOutside = false, onEscapeKeyDown, onPointerDownOutside, onFocusOutside, onInteractOutside, onDismiss, __scopeDismissableLayer, ...layerProps } = props;
	const context = React.useContext(DismissableLayerContext);
	const parentLayerRef = React.useContext(ParentLayerContext);
	const [node, setNode] = React.useState(null);
	const nodeRef = React.useRef(null);
	const ownerDocument = canUseDOM ? getOwnerDocument(node) : void 0;
	const [, force] = React.useState({});
	const composedRefs = useComposedRefs(forwardedRef, setNode, nodeRef);
	const layers = Array.from(context.layers);
	const highestLayerWithOutsidePointerEventsDisabledIndex = Math.max(-1, ...Array.from(context.layersWithOutsidePointerEventsDisabled, (layer) => layers.indexOf(layer)));
	const index = node ? layers.indexOf(node) : -1;
	const isBodyPointerEventsDisabled = context.layersWithOutsidePointerEventsDisabled.size > 0 || disableOutsidePointerEvents;
	const isPointerEventsEnabled = index >= highestLayerWithOutsidePointerEventsDisabledIndex;
	const isDeferredPointerDownOutsideRef = React.useRef(false);
	const pointerDownOutside = usePointerDownOutside((event) => {
		onPointerDownOutside?.(event);
		onInteractOutside?.(event);
		if (!event.defaultPrevented) onDismiss?.();
	}, {
		ownerDocument,
		deferPointerDownOutside,
		isDeferredPointerDownOutsideRef,
		dismissableSurfaces: context.dismissableSurfaces,
		shouldHandlePointerDownOutside: React.useCallback((event) => {
			if (!isNode$1(event.composedPath()[0] ?? event.target)) return false;
			const isPointerDownOnBranch = [...context.branches].some((branch) => isEventWithinElement(event, branch));
			return isPointerEventsEnabled && !isPointerDownOnBranch;
		}, [context.branches, isPointerEventsEnabled])
	});
	const isMountingRef = React.useRef(true);
	React.useEffect(() => {
		isMountingRef.current = true;
		const timerId = window.setTimeout(() => {
			isMountingRef.current = false;
		}, 0);
		return () => window.clearTimeout(timerId);
	}, []);
	const focusOutside = useFocusOutside((event) => {
		if (isDeferredPointerDownOutsideRef.current) return;
		const target = event.target;
		if ([...context.branches].some((branch) => branch.contains(target))) return;
		if (isMountingRef.current && isInsideAncestorLayer(context.parentLayerRefs, parentLayerRef, target)) return;
		onFocusOutside?.(event);
		onInteractOutside?.(event);
		if (!event.defaultPrevented) onDismiss?.();
	}, ownerDocument);
	const handleKeyDown = useCallbackRef$1((event) => {
		if (event.key !== "Escape") return;
		if (event.isComposing || event.keyCode === 229) return;
		const activeLayers = Array.from(context.layers);
		if (!(node != null && activeLayers[activeLayers.length - 1] === node)) return;
		onEscapeKeyDown?.(event);
		if (!event.defaultPrevented && onDismiss) {
			event.preventDefault();
			onDismiss();
		}
	});
	React.useEffect(() => {
		if (!node || !ownerDocument) return;
		ownerDocument.addEventListener("keydown", handleKeyDown, { capture: true });
		return () => ownerDocument.removeEventListener("keydown", handleKeyDown, { capture: true });
	}, [
		ownerDocument,
		node,
		handleKeyDown
	]);
	const { onInertElementsAdded } = useDismissableLayerProviderContext("DismissableLayer", __scopeDismissableLayer);
	React.useEffect(() => {
		if (!node || !ownerDocument) return;
		if (disableOutsidePointerEvents) {
			if (context.layersWithOutsidePointerEventsDisabled.size === 0) {
				originalBodyPointerEvents = ownerDocument.body.style.pointerEvents;
				ownerDocument.body.style.pointerEvents = "none";
				bodyPointerEventsObserver = observeBodyPointerEvents(ownerDocument, context);
			}
			context.layersWithOutsidePointerEventsDisabled.add(node);
			context.inertCallbacks.set(node, onInertElementsAdded);
		}
		addLayer(context, node, parentLayerRef);
		dispatchUpdate();
		return () => {
			if (disableOutsidePointerEvents) {
				context.layersWithOutsidePointerEventsDisabled.delete(node);
				context.inertCallbacks.delete(node);
				if (context.layersWithOutsidePointerEventsDisabled.size === 0) {
					ownerDocument.body.style.pointerEvents = originalBodyPointerEvents;
					bodyPointerEventsObserver?.disconnect();
					bodyPointerEventsObserver = null;
				}
			}
		};
	}, [
		node,
		ownerDocument,
		disableOutsidePointerEvents,
		context,
		parentLayerRef,
		onInertElementsAdded
	]);
	React.useEffect(() => {
		return () => {
			if (!node) return;
			context.layers.delete(node);
			context.layersWithOutsidePointerEventsDisabled.delete(node);
			context.parentLayerRefs.delete(node);
			context.inertCallbacks.delete(node);
			dispatchUpdate();
		};
	}, [node, context]);
	React.useEffect(() => {
		const handleUpdate = /* @__PURE__ */ __name$24(() => force({}), "handleUpdate");
		document.addEventListener(CONTEXT_UPDATE, handleUpdate);
		return () => {
			document.removeEventListener(CONTEXT_UPDATE, handleUpdate);
		};
	}, []);
	return /* @__PURE__ */ jsx(ParentLayerContext.Provider, {
		value: nodeRef,
		children: /* @__PURE__ */ jsx(Primitive.div, {
			...layerProps,
			ref: composedRefs,
			style: {
				pointerEvents: isBodyPointerEventsDisabled ? isPointerEventsEnabled ? "auto" : "none" : void 0,
				...props.style
			},
			onFocusCapture: composeEventHandlers(props.onFocusCapture, focusOutside.onFocusCapture),
			onBlurCapture: composeEventHandlers(props.onBlurCapture, focusOutside.onBlurCapture),
			onPointerDownCapture: composeEventHandlers(props.onPointerDownCapture, pointerDownOutside.onPointerDownCapture)
		})
	});
}, "DismissableLayer"));
function addLayer(context, layer, parentLayerRef) {
	if (parentLayerRef) context.parentLayerRefs.set(layer, parentLayerRef);
	if (context.layers.has(layer)) return;
	const layers = [...context.layers];
	const firstNestedLayerIndex = layers.findIndex((otherLayer) => isNestedLayer(context.parentLayerRefs, otherLayer, layer));
	if (firstNestedLayerIndex === -1) {
		context.layers.add(layer);
		return;
	}
	layers.splice(firstNestedLayerIndex, 0, layer);
	context.layers.clear();
	for (const orderedLayer of layers) context.layers.add(orderedLayer);
}
__name$24(addLayer, "addLayer");
function isInsideAncestorLayer(parentLayerRefs, parentLayerRef, target) {
	let ancestorLayer = parentLayerRef?.current;
	while (ancestorLayer) {
		if (ancestorLayer.contains(target)) return true;
		ancestorLayer = parentLayerRefs.get(ancestorLayer)?.current;
	}
	return false;
}
__name$24(isInsideAncestorLayer, "isInsideAncestorLayer");
function isNestedLayer(parentLayerRefs, layer, ancestorLayer) {
	let parentLayer = parentLayerRefs.get(layer)?.current;
	while (parentLayer) {
		if (parentLayer === ancestorLayer) return true;
		parentLayer = parentLayerRefs.get(parentLayer)?.current;
	}
	return false;
}
__name$24(isNestedLayer, "isNestedLayer");
var DismissableLayerBranch = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$24(function DismissableLayerBranch2(props, forwardedRef) {
	const context = React.useContext(DismissableLayerContext);
	const ref = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	React.useEffect(() => {
		const node = ref.current;
		if (node) {
			context.branches.add(node);
			return () => {
				context.branches.delete(node);
			};
		}
	}, [context.branches]);
	return /* @__PURE__ */ jsx(Primitive.div, {
		...props,
		ref: composedRefs
	});
}, "DismissableLayerBranch"));
var NOOP_CLICK_LISTENER_FOR_IOS_SAFARI_TAPS = /* @__PURE__ */ __name$24(() => {}, "NOOP_CLICK_LISTENER_FOR_IOS_SAFARI_TAPS");
function useDismissableLayerSurface() {
	const context = React.useContext(DismissableLayerContext);
	const [node, setNode] = React.useState(null);
	React.useEffect(() => {
		if (!node) return;
		context.dismissableSurfaces.add(node);
		node.addEventListener("click", NOOP_CLICK_LISTENER_FOR_IOS_SAFARI_TAPS);
		return () => {
			context.dismissableSurfaces.delete(node);
			node.removeEventListener("click", NOOP_CLICK_LISTENER_FOR_IOS_SAFARI_TAPS);
		};
	}, [node, context.dismissableSurfaces]);
	return setNode;
}
__name$24(useDismissableLayerSurface, "useDismissableLayerSurface");
var IS_TRUE = /* @__PURE__ */ __name$24(() => true, "IS_TRUE");
function usePointerDownOutside(onPointerDownOutside, args) {
	const { ownerDocument: ownerDocumentProp, deferPointerDownOutside = false, isDeferredPointerDownOutsideRef, dismissableSurfaces, shouldHandlePointerDownOutside = IS_TRUE } = args;
	const handlePointerDownOutside = useCallbackRef$1(onPointerDownOutside);
	const isPointerInsideReactTreeRef = React.useRef(false);
	const isPointerDownOutsideRef = React.useRef(false);
	const interceptedOutsideInteractionEventsRef = React.useRef(/* @__PURE__ */ new Map());
	const handleClickRef = React.useRef((_event) => {});
	React.useEffect(() => {
		const ownerDocument = ownerDocumentProp ?? getOwnerDocument(null);
		let isListening = true;
		let outsidePointerId = null;
		const timers = /* @__PURE__ */ new Set();
		function resetOutsideInteraction() {
			outsidePointerId = null;
			isPointerDownOutsideRef.current = false;
			isDeferredPointerDownOutsideRef.current = false;
			interceptedOutsideInteractionEventsRef.current.clear();
		}
		__name$24(resetOutsideInteraction, "resetOutsideInteraction");
		function isOutsideInteractionIntercepted() {
			return Array.from(interceptedOutsideInteractionEventsRef.current.values()).some(Boolean);
		}
		__name$24(isOutsideInteractionIntercepted, "isOutsideInteractionIntercepted");
		function handleInteractionCapture(event) {
			if (!isPointerDownOutsideRef.current) return;
			if (![...dismissableSurfaces].some((surface) => isEventWithinElement(event, surface))) interceptedOutsideInteractionEventsRef.current.set(event.type, true);
			if (event.type === "click") {
				const timerId2 = window.setTimeout(() => {
					timers.delete(timerId2);
					if (isPointerDownOutsideRef.current) handleClickRef.current(event);
				}, 0);
				timers.add(timerId2);
			}
		}
		__name$24(handleInteractionCapture, "handleInteractionCapture");
		function handleInteractionBubble(event) {
			if (isPointerDownOutsideRef.current) interceptedOutsideInteractionEventsRef.current.set(event.type, false);
		}
		__name$24(handleInteractionBubble, "handleInteractionBubble");
		const handlePointerDown = /* @__PURE__ */ __name$24((event) => {
			if ((event.composedPath()[0] ?? event.target) && !isPointerInsideReactTreeRef.current) {
				let handleAndDispatchPointerDownOutsideEvent2 = function() {
					ownerDocument.removeEventListener("click", handleClickRef.current);
					const wasOutsideInteractionIntercepted = deferPointerDownOutside && isOutsideInteractionIntercepted();
					resetOutsideInteraction();
					if (!wasOutsideInteractionIntercepted) handleAndDispatchCustomEvent(POINTER_DOWN_OUTSIDE, handlePointerDownOutside, eventDetail, { discrete: true });
				};
				__name$24(handleAndDispatchPointerDownOutsideEvent2, "handleAndDispatchPointerDownOutsideEvent");
				if (!shouldHandlePointerDownOutside(event)) {
					ownerDocument.removeEventListener("click", handleClickRef.current);
					resetOutsideInteraction();
					isPointerInsideReactTreeRef.current = false;
					return;
				}
				const eventDetail = { originalEvent: event };
				const shouldDefer = event.pointerType === "touch" || event.button === 0 && (deferPointerDownOutside || event.pointerType === "pen");
				outsidePointerId = event.pointerId;
				isPointerDownOutsideRef.current = true;
				isDeferredPointerDownOutsideRef.current = shouldDefer;
				interceptedOutsideInteractionEventsRef.current.clear();
				if (!shouldDefer) handleAndDispatchPointerDownOutsideEvent2();
				else {
					ownerDocument.removeEventListener("click", handleClickRef.current);
					handleClickRef.current = (event2) => {
						if (event2.isTrusted) {
							handleAndDispatchPointerDownOutsideEvent2();
							return;
						}
						queueMicrotask(() => {
							if (isListening && isPointerDownOutsideRef.current) handleAndDispatchPointerDownOutsideEvent2();
						});
					};
					ownerDocument.addEventListener("click", handleClickRef.current, { once: true });
				}
			} else {
				ownerDocument.removeEventListener("click", handleClickRef.current);
				resetOutsideInteraction();
			}
			isPointerInsideReactTreeRef.current = false;
		}, "handlePointerDown");
		const handlePointerCancel = /* @__PURE__ */ __name$24((event) => {
			if (!isPointerDownOutsideRef.current || event.pointerId !== outsidePointerId) return;
			ownerDocument.removeEventListener("click", handleClickRef.current);
			resetOutsideInteraction();
		}, "handlePointerCancel");
		ownerDocument.addEventListener("pointercancel", handlePointerCancel, true);
		const outsideInteractionEvents = [
			"pointerup",
			"mousedown",
			"mouseup",
			"touchstart",
			"touchend",
			"click"
		];
		for (const eventName of outsideInteractionEvents) {
			ownerDocument.addEventListener(eventName, handleInteractionCapture, true);
			ownerDocument.addEventListener(eventName, handleInteractionBubble);
		}
		const timerId = window.setTimeout(() => {
			timers.delete(timerId);
			ownerDocument.addEventListener("pointerdown", handlePointerDown);
		}, 0);
		timers.add(timerId);
		return () => {
			isListening = false;
			resetOutsideInteraction();
			for (const timerId2 of timers) window.clearTimeout(timerId2);
			ownerDocument.removeEventListener("pointerdown", handlePointerDown);
			ownerDocument.removeEventListener("pointercancel", handlePointerCancel, true);
			ownerDocument.removeEventListener("click", handleClickRef.current);
			for (const eventName of outsideInteractionEvents) {
				ownerDocument.removeEventListener(eventName, handleInteractionCapture, true);
				ownerDocument.removeEventListener(eventName, handleInteractionBubble);
			}
		};
	}, [
		ownerDocumentProp,
		handlePointerDownOutside,
		deferPointerDownOutside,
		isDeferredPointerDownOutsideRef,
		dismissableSurfaces,
		shouldHandlePointerDownOutside
	]);
	return { onPointerDownCapture: /* @__PURE__ */ __name$24(() => isPointerInsideReactTreeRef.current = true, "onPointerDownCapture") };
}
__name$24(usePointerDownOutside, "usePointerDownOutside");
function useFocusOutside(onFocusOutside, ownerDocumentProp) {
	const handleFocusOutside = useCallbackRef$1(onFocusOutside);
	const isFocusInsideReactTreeRef = React.useRef(false);
	const lastFocusedBeforeWindowBlurRef = React.useRef(null);
	React.useEffect(() => {
		const ownerDocument = ownerDocumentProp ?? getOwnerDocument(null);
		const ownerWindow = getOwnerWindow(ownerDocument);
		let clearLastFocusedTimer;
		const handleFocus = /* @__PURE__ */ __name$24((event) => {
			if (event.target && !isFocusInsideReactTreeRef.current && event.target !== lastFocusedBeforeWindowBlurRef.current) handleAndDispatchCustomEvent(FOCUS_OUTSIDE, handleFocusOutside, { originalEvent: event }, { discrete: false });
		}, "handleFocus");
		ownerDocument.addEventListener("focusin", handleFocus);
		const handleWindowBlur = /* @__PURE__ */ __name$24(() => {
			if (clearLastFocusedTimer !== void 0) {
				ownerWindow.clearTimeout(clearLastFocusedTimer);
				clearLastFocusedTimer = void 0;
			}
			lastFocusedBeforeWindowBlurRef.current = ownerDocument.activeElement;
		}, "handleWindowBlur");
		const handleWindowFocus = /* @__PURE__ */ __name$24(() => {
			if (clearLastFocusedTimer !== void 0) ownerWindow.clearTimeout(clearLastFocusedTimer);
			clearLastFocusedTimer = ownerWindow.setTimeout(() => {
				lastFocusedBeforeWindowBlurRef.current = null;
				clearLastFocusedTimer = void 0;
			}, 0);
		}, "handleWindowFocus");
		ownerWindow.addEventListener("blur", handleWindowBlur);
		ownerWindow.addEventListener("focus", handleWindowFocus);
		return () => {
			ownerDocument.removeEventListener("focusin", handleFocus);
			ownerWindow.removeEventListener("blur", handleWindowBlur);
			ownerWindow.removeEventListener("focus", handleWindowFocus);
			if (clearLastFocusedTimer !== void 0) ownerWindow.clearTimeout(clearLastFocusedTimer);
			lastFocusedBeforeWindowBlurRef.current = null;
		};
	}, [ownerDocumentProp, handleFocusOutside]);
	return {
		onFocusCapture: /* @__PURE__ */ __name$24(() => isFocusInsideReactTreeRef.current = true, "onFocusCapture"),
		onBlurCapture: /* @__PURE__ */ __name$24(() => isFocusInsideReactTreeRef.current = false, "onBlurCapture")
	};
}
__name$24(useFocusOutside, "useFocusOutside");
function isEventWithinElement(event, element) {
	const path = event.composedPath();
	if (path.length > 0) return path.includes(element);
	return isNode$1(event.target) && element.contains(event.target);
}
__name$24(isEventWithinElement, "isEventWithinElement");
function dispatchUpdate() {
	const event = new CustomEvent(CONTEXT_UPDATE);
	document.dispatchEvent(event);
}
__name$24(dispatchUpdate, "dispatchUpdate");
function handleAndDispatchCustomEvent(name, handler, detail, { discrete }) {
	const target = detail.originalEvent.target;
	const event = new CustomEvent(name, {
		bubbles: false,
		cancelable: true,
		detail
	});
	if (handler) target.addEventListener(name, handler, { once: true });
	if (discrete) dispatchDiscreteCustomEvent(target, event);
	else target.dispatchEvent(event);
}
__name$24(handleAndDispatchCustomEvent, "handleAndDispatchCustomEvent");
function observeBodyPointerEvents(ownerDocument, context) {
	const body = ownerDocument.body;
	const observer = new MutationObserver((mutations) => {
		const addedNodes = /* @__PURE__ */ new Set();
		for (const mutation of mutations) for (const addedNode of mutation.addedNodes) if (isAnyElement(addedNode) && isStylableElement(addedNode) && (addedNode.style.pointerEvents === "" || addedNode.style.pointerEvents === "inherit")) addedNodes.add(addedNode);
		if (addedNodes.size === 0) return;
		const disabledLayers = [...context.layers].filter((layer) => context.layersWithOutsidePointerEventsDisabled.has(layer));
		const topLayer = disabledLayers[disabledLayers.length - 1];
		(topLayer ? context.inertCallbacks.get(topLayer) : void 0)?.(addedNodes);
	});
	observer.observe(body, { childList: true });
	return observer;
}
__name$24(observeBodyPointerEvents, "observeBodyPointerEvents");
function isAnyElement(node) {
	const view = node.ownerDocument?.defaultView;
	return view ? node instanceof view.Element : node instanceof Element;
}
__name$24(isAnyElement, "isAnyElement");
function isStylableElement(node) {
	return "style" in node && node.style != null && typeof node.style === "object";
}
__name$24(isStylableElement, "isStylableElement");
// node_modules/@radix-ui/utils/dist/array.mjs
var __defProp$23 = Object.defineProperty;
var __name$23 = (target, value) => __defProp$23(target, "name", {
	value,
	configurable: true
});
function arrayRemove(array, item) {
	const copy = [...array];
	const index = copy.indexOf(item);
	if (index !== -1) copy.splice(index, 1);
	return copy;
}
__name$23(arrayRemove, "arrayRemove");
function arrayInsert(array, item, index) {
	return [
		...array.slice(0, index),
		item,
		...array.slice(index)
	];
}
__name$23(arrayInsert, "arrayInsert");
function wrapArray(array, index) {
	if (!Number.isInteger(index) || index < 0) return [...array];
	return array.map((_, r) => array[(index + r) % array.length]);
}
__name$23(wrapArray, "wrapArray");
// node_modules/@radix-ui/react-focus-scope/dist/index.mjs
var __defProp$22 = Object.defineProperty;
var __name$22 = (target, value) => __defProp$22(target, "name", {
	value,
	configurable: true
});
var AUTOFOCUS_ON_MOUNT = "focusScope.autoFocusOnMount";
var AUTOFOCUS_ON_UNMOUNT = "focusScope.autoFocusOnUnmount";
var EVENT_OPTIONS$1 = {
	bubbles: false,
	cancelable: true
};
var ParentFocusScopeContext = React.createContext(null);
ParentFocusScopeContext.displayName = "ParentFocusScopeContext";
var TabBoundaryContext = React.createContext(null);
TabBoundaryContext.displayName = "FocusScopeTabBoundaryContext";
var FocusScope = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$22(function FocusScope2(props, forwardedRef) {
	const { loop = false, trapped = false, branches, onMountAutoFocus: onMountAutoFocusProp, onUnmountAutoFocus: onUnmountAutoFocusProp, ...scopeProps } = props;
	const [container, setContainer] = React.useState(null);
	const onMountAutoFocus = useCallbackRef$1(onMountAutoFocusProp);
	const onUnmountAutoFocus = useCallbackRef$1(onUnmountAutoFocusProp);
	const lastFocusedElementRef = React.useRef(null);
	const unmountTimerRef = React.useRef(void 0);
	const composedRefs = useComposedRefs(forwardedRef, setContainer);
	const branchesRef = React.useRef(branches);
	React.useEffect(() => {
		branchesRef.current = branches;
	});
	const isTargetInScope = React.useCallback((target) => {
		if (!target) return false;
		if (container?.contains(target)) return true;
		const branches2 = branchesRef.current;
		if (!branches2) return false;
		return branches2.some((branch) => branch.contains(target));
	}, [container]);
	const focusScope = React.useRef({
		paused: false,
		pause() {
			this.paused = true;
		},
		resume() {
			this.paused = false;
		}
	}).current;
	const parentTabBoundary = React.useContext(TabBoundaryContext);
	const parentMountState = React.useContext(ParentFocusScopeContext);
	const mountState = React.useRef({
		isMounted: false,
		pendingNestedMounts: /* @__PURE__ */ new Set()
	}).current;
	React.useEffect(() => {
		if (!trapped || !container) return;
		let isRestoringFocus = false;
		function restoreFocus() {
			if (isRestoringFocus) return;
			isRestoringFocus = true;
			try {
				focus(lastFocusedElementRef.current, { select: true });
			} finally {
				isRestoringFocus = false;
			}
		}
		__name$22(restoreFocus, "restoreFocus");
		const eventsHandledInRoot = /* @__PURE__ */ new WeakSet();
		function handleFocusIn(event) {
			eventsHandledInRoot.add(event);
			if (focusScope.paused || !container) return;
			const target = event.target;
			if (isTargetInScope(target)) lastFocusedElementRef.current = target;
			else restoreFocus();
		}
		__name$22(handleFocusIn, "handleFocusIn");
		function handleFocusOut(event) {
			if (focusScope.paused || !container) return;
			const relatedTarget = event.relatedTarget;
			if (relatedTarget === null) return;
			if (!isTargetInScope(relatedTarget)) restoreFocus();
		}
		__name$22(handleFocusOut, "handleFocusOut");
		function handleMutations(mutations) {
			if (!container) return;
			if (getRootActiveElement(container) !== getOwnerDocument(container).body) return;
			if (isTargetInScope(lastFocusedElementRef.current)) return;
			for (const mutation of mutations) if (mutation.removedNodes.length > 0) {
				focus(container);
				return;
			}
		}
		__name$22(handleMutations, "handleMutations");
		function handleDocumentFocusIn(event) {
			if (!eventsHandledInRoot.has(event)) handleFocusIn(event);
		}
		__name$22(handleDocumentFocusIn, "handleDocumentFocusIn");
		const rootNode = getRootNode(container);
		const ownerDocument = getOwnerDocument(container);
		rootNode.addEventListener("focusin", handleFocusIn);
		rootNode.addEventListener("focusout", handleFocusOut);
		if (rootNode !== ownerDocument) ownerDocument.addEventListener("focusin", handleDocumentFocusIn);
		const mutationObserver = new MutationObserver(handleMutations);
		mutationObserver.observe(container, {
			childList: true,
			subtree: true
		});
		return () => {
			rootNode.removeEventListener("focusin", handleFocusIn);
			rootNode.removeEventListener("focusout", handleFocusOut);
			ownerDocument.removeEventListener("focusin", handleDocumentFocusIn);
			mutationObserver.disconnect();
		};
	}, [
		trapped,
		container,
		focusScope.paused,
		isTargetInScope
	]);
	React.useEffect(() => {
		let unmount;
		function mount(parentMount) {
			const focusedElementBeforeMount = parentMount ? parentMount.focusedElementBeforeMount : getRootActiveElement(container ?? getOwnerDocument(container));
			if (container) unmount = mountFocusScope(container, focusedElementBeforeMount, Boolean(parentMount));
			mountState.isMounted = true;
			for (const mountNestedScope of mountState.pendingNestedMounts) mountNestedScope({ focusedElementBeforeMount });
			mountState.pendingNestedMounts.clear();
		}
		__name$22(mount, "mount");
		function mountFocusScope(container2, focusedElementBeforeMount, isMountingWithParent) {
			window.clearTimeout(unmountTimerRef.current);
			unmountTimerRef.current = void 0;
			focusScopesStack.add(focusScope);
			const focusedElement = getRootActiveElement(container2);
			const hasFocusedCandidate = container2.contains(focusedElementBeforeMount);
			const previouslyFocusedElement = container2.contains(focusedElement) ? focusedElementBeforeMount : focusedElement;
			if (!hasFocusedCandidate) {
				const mountEvent = new CustomEvent(AUTOFOCUS_ON_MOUNT, EVENT_OPTIONS$1);
				container2.addEventListener(AUTOFOCUS_ON_MOUNT, onMountAutoFocus);
				container2.dispatchEvent(mountEvent);
				if (!mountEvent.defaultPrevented) {
					focusFirst$2(removeLinks(getTabbableCandidates$1(container2)), { select: true });
					if (getRootActiveElement(container2) === focusedElement && !container2.contains(focusedElement)) focus(container2);
				}
			}
			const ownerDocument = getOwnerDocument(container2);
			const rootNode = getRootNode(container2);
			let stopWaitingForFocus;
			if (isMountingWithParent && !isTargetInScope(getRootActiveElement(container2))) {
				focusScopesStack.remove(focusScope);
				focusScope.pause();
				const activate = /* @__PURE__ */ __name$22(() => {
					stopWaitingForFocus?.();
					focusScope.resume();
					focusScopesStack.add(focusScope);
				}, "activate");
				const handleFocusOut = /* @__PURE__ */ __name$22((event) => {
					if (isTargetInScope(event.relatedTarget)) activate();
				}, "handleFocusOut");
				const handleFocusIn = /* @__PURE__ */ __name$22((event) => {
					if (isTargetInScope(event.target)) activate();
				}, "handleFocusIn");
				rootNode.addEventListener("focusout", handleFocusOut, { capture: true });
				rootNode.addEventListener("focusin", handleFocusIn, { capture: true });
				stopWaitingForFocus = /* @__PURE__ */ __name$22(() => {
					rootNode.removeEventListener("focusout", handleFocusOut, { capture: true });
					rootNode.removeEventListener("focusin", handleFocusIn, { capture: true });
					stopWaitingForFocus = void 0;
				}, "stopWaitingForFocus");
			}
			return () => {
				stopWaitingForFocus?.();
				container2.removeEventListener(AUTOFOCUS_ON_MOUNT, onMountAutoFocus);
				const UnmountEvent = CustomEvent;
				unmountTimerRef.current = window.setTimeout(() => {
					unmountTimerRef.current = void 0;
					const unmountEvent = new UnmountEvent(AUTOFOCUS_ON_UNMOUNT, EVENT_OPTIONS$1);
					container2.addEventListener(AUTOFOCUS_ON_UNMOUNT, onUnmountAutoFocus);
					container2.dispatchEvent(unmountEvent);
					if (!unmountEvent.defaultPrevented) focus(previouslyFocusedElement ?? ownerDocument.body, { select: true });
					container2.removeEventListener(AUTOFOCUS_ON_UNMOUNT, onUnmountAutoFocus);
					focusScopesStack.remove(focusScope);
				}, 0);
			};
		}
		__name$22(mountFocusScope, "mountFocusScope");
		if (parentMountState && !parentMountState.isMounted) parentMountState.pendingNestedMounts.add(mount);
		else mount();
		return () => {
			parentMountState?.pendingNestedMounts.delete(mount);
			mountState.isMounted = false;
			unmount?.();
		};
	}, [
		container,
		onMountAutoFocus,
		onUnmountAutoFocus,
		focusScope,
		mountState,
		parentMountState,
		isTargetInScope
	]);
	const handleKeyDown = React.useCallback((event) => {
		if (!loop && !trapped) return;
		if (focusScope.paused) return;
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		const isTabKey = event.key === "Tab" && !event.altKey && !event.ctrlKey && !event.metaKey;
		const container2 = event.currentTarget;
		const focusedElement = getRootActiveElement(container2);
		if (isTabKey && focusedElement) {
			const [first, last] = getTabbableEdges(container2);
			if (!(first && last)) {
				if (focusedElement === container2) event.preventDefault();
			} else {
				const edge = event.shiftKey ? first : last;
				const oppositeEdge = event.shiftKey ? last : first;
				let isAtEdge = focusedElement === edge;
				if (!isAtEdge && container2.contains(focusedElement) && (isRadioInputElement(focusedElement) || isRadioInputElement(edge))) {
					const candidates = getTabbableCandidates$1(container2, { position: focusedElement });
					const nextCandidates = getNextTabbableCandidates(event.shiftKey ? candidates.reverse() : candidates, focusedElement).filter(isVisible);
					const [nextCandidate] = nextCandidates;
					if (!nextCandidate) isAtEdge = isRadioInputElement(focusedElement);
					else if (isRestOfRadioGroup(nextCandidates, candidates)) {
						event.preventDefault();
						focus(nextCandidate, { preventScroll: false });
					}
				}
				if (isAtEdge) {
					event.preventDefault();
					if (loop) focus(oppositeEdge, {
						select: true,
						preventScroll: false
					});
				}
			}
		}
	}, [
		loop,
		trapped,
		focusScope.paused
	]);
	return /* @__PURE__ */ jsx(ParentFocusScopeContext.Provider, {
		value: mountState,
		children: /* @__PURE__ */ jsx(TabBoundaryContext.Provider, {
			value: loop || trapped ? container : parentTabBoundary,
			children: /* @__PURE__ */ jsx(Primitive.div, {
				tabIndex: -1,
				...scopeProps,
				ref: composedRefs,
				onKeyDown: handleKeyDown
			})
		})
	});
}, "FocusScope"));
function useFocusScopeTabBoundary() {
	return React.useContext(TabBoundaryContext);
}
__name$22(useFocusScopeTabBoundary, "useFocusScopeTabBoundary");
var FocusScopeBranchContext = React.createContext(null);
function FocusScopeBranchProvider({ registry, children }) {
	if (!registry) return children;
	return /* @__PURE__ */ jsx(FocusScopeBranchContext.Provider, {
		value: registry,
		children
	});
}
__name$22(FocusScopeBranchProvider, "FocusScopeBranchProvider");
function useFocusScopeBranchRegistry() {
	const [nodes, setNodes] = React.useState([]);
	return {
		nodes,
		registry: React.useMemo(() => ({
			add: /* @__PURE__ */ __name$22((node) => setNodes((prev) => prev.includes(node) ? prev : [...prev, node]), "add"),
			remove: /* @__PURE__ */ __name$22((node) => setNodes((prev) => prev.filter((current) => current !== node)), "remove")
		}), [])
	};
}
__name$22(useFocusScopeBranchRegistry, "useFocusScopeBranchRegistry");
function useFocusScopeBranch(node) {
	const registry = React.useContext(FocusScopeBranchContext);
	React.useEffect(() => {
		if (!node || !registry) return;
		registry.add(node);
		return () => registry.remove(node);
	}, [node, registry]);
}
__name$22(useFocusScopeBranch, "useFocusScopeBranch");
function focusFirst$2(candidates, { select = false } = {}) {
	const [firstCandidate] = candidates;
	if (!firstCandidate) return;
	const previouslyFocusedElement = getRootActiveElement(firstCandidate);
	for (const candidate of candidates) {
		focus(candidate, { select });
		if (getRootActiveElement(candidate) !== previouslyFocusedElement) return;
	}
}
__name$22(focusFirst$2, "focusFirst");
function isRestOfRadioGroup(nextCandidates, candidates) {
	const [nextCandidate] = nextCandidates;
	if (!nextCandidate) return false;
	const radioGroup = candidates.filter((candidate) => isInSameRadioGroup(candidate, nextCandidate));
	return radioGroup.length > nextCandidates.length && nextCandidates.every((candidate) => radioGroup.includes(candidate));
}
__name$22(isRestOfRadioGroup, "isRestOfRadioGroup");
function getRootNode(node) {
	const rootNode = node.getRootNode();
	if (rootNode.nodeType === rootNode.DOCUMENT_FRAGMENT_NODE && "host" in rootNode) return rootNode;
	return getOwnerDocument(node);
}
__name$22(getRootNode, "getRootNode");
function isSelectableInput(element) {
	return element.tagName === "INPUT" && typeof element.select === "function";
}
__name$22(isSelectableInput, "isSelectableInput");
function focus(element, { select = false, preventScroll = true } = {}) {
	if (element && element.focus) {
		const previouslyFocusedElement = getRootActiveElement(element);
		element.focus({ preventScroll });
		if (element !== previouslyFocusedElement && isSelectableInput(element) && select) element.select();
	}
}
__name$22(focus, "focus");
var focusScopesStack = createFocusScopesStack();
function createFocusScopesStack() {
	let stack = [];
	return {
		add(focusScope) {
			if (stack.includes(focusScope)) return;
			stack[0]?.pause();
			stack.unshift(focusScope);
			focusScope.resume();
		},
		remove(focusScope) {
			stack = arrayRemove(stack, focusScope);
			stack[0]?.resume();
		}
	};
}
__name$22(createFocusScopesStack, "createFocusScopesStack");
function removeLinks(items) {
	return items.filter((item) => item.tagName !== "A");
}
__name$22(removeLinks, "removeLinks");
// node_modules/@radix-ui/react-portal/dist/index.mjs
var __defProp$21 = Object.defineProperty;
var __name$21 = (target, value) => __defProp$21(target, "name", {
	value,
	configurable: true
});
var PortalContext = React.createContext(null);
var Portal = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$21(function Portal2(props, forwardedRef) {
	const { container: containerProp, ...portalProps } = props;
	const contextContainer = React.useContext(PortalContext);
	const registry = React.useContext(PortalRegistryContext);
	const unregisterRef = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, React.useCallback((element) => {
		unregisterRef.current?.();
		unregisterRef.current = element && registry ? registry.register(element) : null;
	}, [registry]));
	if (!useIsHydrated$1()) return null;
	const container = containerProp || contextContainer || (canUseDOM ? getOwnerDocument(null).body : null);
	return container ? ReactDOM.createPortal(/* @__PURE__ */ jsx(Primitive.div, {
		...portalProps,
		ref: composedRefs
	}), container) : null;
}, "Portal"));
var PortalRegistryContext = React.createContext(null);
function PortalRegistryProvider({ registry, children }) {
	return /* @__PURE__ */ jsx(PortalRegistryContext.Provider, {
		value: registry,
		children
	});
}
__name$21(PortalRegistryProvider, "PortalRegistryProvider");
function usePortalRegistry() {
	const parentRegistry = React.useContext(PortalRegistryContext);
	const [registry] = React.useState(() => {
		const elements = /* @__PURE__ */ new Set();
		const subscriptions = /* @__PURE__ */ new Set();
		return {
			elements,
			register(element) {
				elements.add(element);
				for (const subscription of subscriptions) notifySubscription(subscription, element);
				const unregisterFromParent = parentRegistry?.register(element);
				return () => {
					elements.delete(element);
					for (const { cleanups } of subscriptions) {
						cleanups.get(element)?.();
						cleanups.delete(element);
					}
					unregisterFromParent?.();
				};
			},
			subscribe(listener) {
				const subscription = {
					listener,
					cleanups: /* @__PURE__ */ new Map()
				};
				subscriptions.add(subscription);
				for (const element of elements) notifySubscription(subscription, element);
				return () => {
					subscriptions.delete(subscription);
				};
			}
		};
	});
	return registry;
}
__name$21(usePortalRegistry, "usePortalRegistry");
function notifySubscription(subscription, element) {
	const cleanup = subscription.listener(element);
	if (cleanup) subscription.cleanups.set(element, cleanup);
}
__name$21(notifySubscription, "notifySubscription");
var useSyncExternalStore$1 = React[" useSyncExternalStore ".trim().toString()];
function subscribe$1() {
	return () => {};
}
__name$21(subscribe$1, "subscribe");
function useIsHydratedModern$1() {
	return useSyncExternalStore$1(subscribe$1, () => true, () => false);
}
__name$21(useIsHydratedModern$1, "useIsHydratedModern");
function useIsHydratedLegacy() {
	const [isHydrated, setIsHydrated] = React.useState(false);
	useLayoutEffect2$1(() => setIsHydrated(true), []);
	return isHydrated;
}
__name$21(useIsHydratedLegacy, "useIsHydratedLegacy");
var useIsHydrated$1 = typeof useSyncExternalStore$1 === "function" ? useIsHydratedModern$1 : useIsHydratedLegacy;
// node_modules/@radix-ui/react-focus-guards/dist/index.mjs
var __defProp$20 = Object.defineProperty;
var __name$20 = (target, value) => __defProp$20(target, "name", {
	value,
	configurable: true
});
var guardsByDocument = /* @__PURE__ */ new WeakMap();
function FocusGuards(props) {
	useFocusGuards();
	return props.children;
}
__name$20(FocusGuards, "FocusGuards");
function useFocusGuards(ownerDocument) {
	React.useEffect(() => {
		if (ownerDocument === null) return;
		const doc = getOwnerDocument(ownerDocument);
		if (!doc.body) return;
		let entry = guardsByDocument.get(doc);
		if (!entry) {
			entry = {
				count: 0,
				start: createFocusGuard(doc),
				end: createFocusGuard(doc)
			};
			guardsByDocument.set(doc, entry);
		}
		const { start, end } = entry;
		if (doc.body.firstElementChild !== start) doc.body.insertAdjacentElement("afterbegin", start);
		if (doc.body.lastElementChild !== end) doc.body.insertAdjacentElement("beforeend", end);
		entry.count++;
		return () => {
			if (entry.count === 1) {
				entry.start.remove();
				entry.end.remove();
				guardsByDocument.delete(doc);
			}
			entry.count = Math.max(0, entry.count - 1);
		};
	}, [ownerDocument]);
}
__name$20(useFocusGuards, "useFocusGuards");
function createFocusGuard(ownerDocument) {
	const element = ownerDocument.createElement("span");
	element.setAttribute("data-radix-focus-guard", "");
	element.tabIndex = 0;
	element.style.outline = "none";
	element.style.opacity = "0";
	element.style.position = "fixed";
	element.style.pointerEvents = "none";
	return element;
}
__name$20(createFocusGuard, "createFocusGuard");
// node_modules/tslib/tslib.es6.mjs
var __assign = function() {
	__assign = Object.assign || function __assign(t) {
		for (var s, i = 1, n = arguments.length; i < n; i++) {
			s = arguments[i];
			for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p)) t[p] = s[p];
		}
		return t;
	};
	return __assign.apply(this, arguments);
};
function __rest(s, e) {
	var t = {};
	for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p) && e.indexOf(p) < 0) t[p] = s[p];
	if (s != null && typeof Object.getOwnPropertySymbols === "function") {
		for (var i = 0, p = Object.getOwnPropertySymbols(s); i < p.length; i++) if (e.indexOf(p[i]) < 0 && Object.prototype.propertyIsEnumerable.call(s, p[i])) t[p[i]] = s[p[i]];
	}
	return t;
}
function __spreadArray(to, from, pack) {
	if (pack || arguments.length === 2) {
		for (var i = 0, l = from.length, ar; i < l; i++) if (ar || !(i in from)) {
			if (!ar) ar = Array.prototype.slice.call(from, 0, i);
			ar[i] = from[i];
		}
	}
	return to.concat(ar || Array.prototype.slice.call(from));
}
// node_modules/react-remove-scroll-bar/dist/es2015/constants.js
var zeroRightClassName = "right-scroll-bar-position";
var fullWidthClassName = "width-before-scroll-bar";
var noScrollbarsClassName = "with-scroll-bars-hidden";
/**
* Name of a CSS variable containing the amount of "hidden" scrollbar
* ! might be undefined ! use will fallback!
*/
var removedBarSizeVariable = "--removed-body-scroll-bar-size";
// node_modules/use-callback-ref/dist/es2015/assignRef.js
/**
* Assigns a value for a given ref, no matter of the ref format
* @param {RefObject} ref - a callback function or ref object
* @param value - a new value
*
* @see https://github.com/theKashey/use-callback-ref#assignref
* @example
* const refObject = useRef();
* const refFn = (ref) => {....}
*
* assignRef(refObject, "refValue");
* assignRef(refFn, "refValue");
*/
function assignRef(ref, value) {
	if (typeof ref === "function") ref(value);
	else if (ref) ref.current = value;
	return ref;
}
// node_modules/use-callback-ref/dist/es2015/useRef.js
/**
* creates a MutableRef with ref change callback
* @param initialValue - initial ref value
* @param {Function} callback - a callback to run when value changes
*
* @example
* const ref = useCallbackRef(0, (newValue, oldValue) => console.log(oldValue, '->', newValue);
* ref.current = 1;
* // prints 0 -> 1
*
* @see https://reactjs.org/docs/hooks-reference.html#useref
* @see https://github.com/theKashey/use-callback-ref#usecallbackref---to-replace-reactuseref
* @returns {MutableRefObject}
*/
function useCallbackRef(initialValue, callback) {
	var ref = useState(function() {
		return {
			value: initialValue,
			callback,
			facade: {
				get current() {
					return ref.value;
				},
				set current(value) {
					var last = ref.value;
					if (last !== value) {
						ref.value = value;
						ref.callback(value, last);
					}
				}
			}
		};
	})[0];
	ref.callback = callback;
	return ref.facade;
}
// node_modules/use-callback-ref/dist/es2015/useMergeRef.js
var useIsomorphicLayoutEffect = typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect;
var currentValues = /* @__PURE__ */ new WeakMap();
/**
* Merges two or more refs together providing a single interface to set their value
* @param {RefObject|Ref} refs
* @returns {MutableRefObject} - a new ref, which translates all changes to {refs}
*
* @see {@link mergeRefs} a version without buit-in memoization
* @see https://github.com/theKashey/use-callback-ref#usemergerefs
* @example
* const Component = React.forwardRef((props, ref) => {
*   const ownRef = useRef();
*   const domRef = useMergeRefs([ref, ownRef]); // 👈 merge together
*   return <div ref={domRef}>...</div>
* }
*/
function useMergeRefs(refs, defaultValue) {
	var callbackRef = useCallbackRef(defaultValue || null, function(newValue) {
		return refs.forEach(function(ref) {
			return assignRef(ref, newValue);
		});
	});
	useIsomorphicLayoutEffect(function() {
		var oldValue = currentValues.get(callbackRef);
		if (oldValue) {
			var prevRefs_1 = new Set(oldValue);
			var nextRefs_1 = new Set(refs);
			var current_1 = callbackRef.current;
			prevRefs_1.forEach(function(ref) {
				if (!nextRefs_1.has(ref)) assignRef(ref, null);
			});
			nextRefs_1.forEach(function(ref) {
				if (!prevRefs_1.has(ref)) assignRef(ref, current_1);
			});
		}
		currentValues.set(callbackRef, refs);
	}, [refs]);
	return callbackRef;
}
// node_modules/use-sidecar/dist/es2015/medium.js
function ItoI(a) {
	return a;
}
function innerCreateMedium(defaults, middleware) {
	if (middleware === void 0) middleware = ItoI;
	var buffer = [];
	var assigned = false;
	return {
		read: function() {
			if (assigned) throw new Error("Sidecar: could not `read` from an `assigned` medium. `read` could be used only with `useMedium`.");
			if (buffer.length) return buffer[buffer.length - 1];
			return defaults;
		},
		useMedium: function(data) {
			var item = middleware(data, assigned);
			buffer.push(item);
			return function() {
				buffer = buffer.filter(function(x) {
					return x !== item;
				});
			};
		},
		assignSyncMedium: function(cb) {
			assigned = true;
			while (buffer.length) {
				var cbs = buffer;
				buffer = [];
				cbs.forEach(cb);
			}
			buffer = {
				push: function(x) {
					return cb(x);
				},
				filter: function() {
					return buffer;
				}
			};
		},
		assignMedium: function(cb) {
			assigned = true;
			var pendingQueue = [];
			if (buffer.length) {
				var cbs = buffer;
				buffer = [];
				cbs.forEach(cb);
				pendingQueue = buffer;
			}
			var executeQueue = function() {
				var cbs = pendingQueue;
				pendingQueue = [];
				cbs.forEach(cb);
			};
			var cycle = function() {
				return Promise.resolve().then(executeQueue);
			};
			cycle();
			buffer = {
				push: function(x) {
					pendingQueue.push(x);
					cycle();
				},
				filter: function(filter) {
					pendingQueue = pendingQueue.filter(filter);
					return buffer;
				}
			};
		}
	};
}
function createSidecarMedium(options) {
	if (options === void 0) options = {};
	var medium = innerCreateMedium(null);
	medium.options = __assign({
		async: true,
		ssr: false
	}, options);
	return medium;
}
// node_modules/use-sidecar/dist/es2015/exports.js
var SideCar = function(_a) {
	var sideCar = _a.sideCar, rest = __rest(_a, ["sideCar"]);
	if (!sideCar) throw new Error("Sidecar: please provide `sideCar` property to import the right car");
	var Target = sideCar.read();
	if (!Target) throw new Error("Sidecar medium not found");
	return React.createElement(Target, __assign({}, rest));
};
SideCar.isSideCarExport = true;
function exportSidecar(medium, exported) {
	medium.useMedium(exported);
	return SideCar;
}
// node_modules/react-remove-scroll/dist/es2015/medium.js
var effectCar = createSidecarMedium();
// node_modules/react-remove-scroll/dist/es2015/UI.js
var nothing = function() {};
/**
* Removes scrollbar from the page and contain the scroll within the Lock
*/
var RemoveScroll = React.forwardRef(function(props, parentRef) {
	var ref = React.useRef(null);
	var _a = React.useState({
		onScrollCapture: nothing,
		onWheelCapture: nothing,
		onTouchMoveCapture: nothing
	}), callbacks = _a[0], setCallbacks = _a[1];
	var forwardProps = props.forwardProps, children = props.children, className = props.className, removeScrollBar = props.removeScrollBar, enabled = props.enabled, shards = props.shards, sideCar = props.sideCar, noRelative = props.noRelative, noIsolation = props.noIsolation, inert = props.inert, allowPinchZoom = props.allowPinchZoom, _b = props.as, Container = _b === void 0 ? "div" : _b, gapMode = props.gapMode, rest = __rest(props, [
		"forwardProps",
		"children",
		"className",
		"removeScrollBar",
		"enabled",
		"shards",
		"sideCar",
		"noRelative",
		"noIsolation",
		"inert",
		"allowPinchZoom",
		"as",
		"gapMode"
	]);
	var SideCar = sideCar;
	var containerRef = useMergeRefs([ref, parentRef]);
	var containerProps = __assign(__assign({}, rest), callbacks);
	return React.createElement(React.Fragment, null, enabled && React.createElement(SideCar, {
		sideCar: effectCar,
		removeScrollBar,
		shards,
		noRelative,
		noIsolation,
		inert,
		setCallbacks,
		allowPinchZoom: !!allowPinchZoom,
		lockRef: ref,
		gapMode
	}), forwardProps ? React.cloneElement(React.Children.only(children), __assign(__assign({}, containerProps), { ref: containerRef })) : React.createElement(Container, __assign({}, containerProps, {
		className,
		ref: containerRef
	}), children));
});
RemoveScroll.defaultProps = {
	enabled: true,
	removeScrollBar: true,
	inert: false
};
RemoveScroll.classNames = {
	fullWidth: fullWidthClassName,
	zeroRight: zeroRightClassName
};
var getNonce = function() {
	if (typeof __webpack_nonce__ !== "undefined") return __webpack_nonce__;
};
// node_modules/react-style-singleton/dist/es2015/singleton.js
function makeStyleTag() {
	if (!document) return null;
	var tag = document.createElement("style");
	tag.type = "text/css";
	var nonce = getNonce();
	if (nonce) tag.setAttribute("nonce", nonce);
	return tag;
}
function injectStyles(tag, css) {
	if (tag.styleSheet) tag.styleSheet.cssText = css;
	else tag.appendChild(document.createTextNode(css));
}
function insertStyleTag(tag) {
	(document.head || document.getElementsByTagName("head")[0]).appendChild(tag);
}
var stylesheetSingleton = function() {
	var counter = 0;
	var stylesheet = null;
	return {
		add: function(style) {
			if (counter == 0) {
				if (stylesheet = makeStyleTag()) {
					injectStyles(stylesheet, style);
					insertStyleTag(stylesheet);
				}
			}
			counter++;
		},
		remove: function() {
			counter--;
			if (!counter && stylesheet) {
				stylesheet.parentNode && stylesheet.parentNode.removeChild(stylesheet);
				stylesheet = null;
			}
		}
	};
};
// node_modules/react-style-singleton/dist/es2015/hook.js
/**
* creates a hook to control style singleton
* @see {@link styleSingleton} for a safer component version
* @example
* ```tsx
* const useStyle = styleHookSingleton();
* ///
* useStyle('body { overflow: hidden}');
*/
var styleHookSingleton = function() {
	var sheet = stylesheetSingleton();
	return function(styles, isDynamic) {
		React.useEffect(function() {
			sheet.add(styles);
			return function() {
				sheet.remove();
			};
		}, [styles && isDynamic]);
	};
};
// node_modules/react-style-singleton/dist/es2015/component.js
/**
* create a Component to add styles on demand
* - styles are added when first instance is mounted
* - styles are removed when the last instance is unmounted
* - changing styles in runtime does nothing unless dynamic is set. But with multiple components that can lead to the undefined behavior
*/
var styleSingleton = function() {
	var useStyle = styleHookSingleton();
	var Sheet = function(_a) {
		useStyle(_a.styles, _a.dynamic);
		return null;
	};
	return Sheet;
};
// node_modules/react-remove-scroll-bar/dist/es2015/utils.js
var zeroGap = {
	left: 0,
	top: 0,
	right: 0,
	gap: 0
};
var parse = function(x) {
	return parseInt(x || "", 10) || 0;
};
var getOffset = function(gapMode) {
	var cs = window.getComputedStyle(document.body);
	var left = cs[gapMode === "padding" ? "paddingLeft" : "marginLeft"];
	var top = cs[gapMode === "padding" ? "paddingTop" : "marginTop"];
	var right = cs[gapMode === "padding" ? "paddingRight" : "marginRight"];
	return [
		parse(left),
		parse(top),
		parse(right)
	];
};
var getGapWidth = function(gapMode) {
	if (gapMode === void 0) gapMode = "margin";
	if (typeof window === "undefined") return zeroGap;
	var offsets = getOffset(gapMode);
	var documentWidth = document.documentElement.clientWidth;
	var windowWidth = window.innerWidth;
	return {
		left: offsets[0],
		top: offsets[1],
		right: offsets[2],
		gap: Math.max(0, windowWidth - documentWidth + offsets[2] - offsets[0])
	};
};
// node_modules/react-remove-scroll-bar/dist/es2015/component.js
var Style = styleSingleton();
var lockAttribute = "data-scroll-locked";
var getStyles = function(_a, allowRelative, gapMode, important) {
	var left = _a.left, top = _a.top, right = _a.right, gap = _a.gap;
	if (gapMode === void 0) gapMode = "margin";
	return "\n  .".concat(noScrollbarsClassName, " {\n   overflow: hidden ").concat(important, ";\n   padding-right: ").concat(gap, "px ").concat(important, ";\n  }\n  body[").concat(lockAttribute, "] {\n    overflow: hidden ").concat(important, ";\n    overscroll-behavior: contain;\n    ").concat([
		allowRelative && "position: relative ".concat(important, ";"),
		gapMode === "margin" && "\n    padding-left: ".concat(left, "px;\n    padding-top: ").concat(top, "px;\n    padding-right: ").concat(right, "px;\n    margin-left:0;\n    margin-top:0;\n    margin-right: ").concat(gap, "px ").concat(important, ";\n    "),
		gapMode === "padding" && "padding-right: ".concat(gap, "px ").concat(important, ";")
	].filter(Boolean).join(""), "\n  }\n  \n  .").concat(zeroRightClassName, " {\n    right: ").concat(gap, "px ").concat(important, ";\n  }\n  \n  .").concat(fullWidthClassName, " {\n    margin-right: ").concat(gap, "px ").concat(important, ";\n  }\n  \n  .").concat(zeroRightClassName, " .").concat(zeroRightClassName, " {\n    right: 0 ").concat(important, ";\n  }\n  \n  .").concat(fullWidthClassName, " .").concat(fullWidthClassName, " {\n    margin-right: 0 ").concat(important, ";\n  }\n  \n  body[").concat(lockAttribute, "] {\n    ").concat(removedBarSizeVariable, ": ").concat(gap, "px;\n  }\n");
};
var getCurrentUseCounter = function() {
	var counter = parseInt(document.body.getAttribute("data-scroll-locked") || "0", 10);
	return isFinite(counter) ? counter : 0;
};
var useLockAttribute = function() {
	React.useEffect(function() {
		document.body.setAttribute(lockAttribute, (getCurrentUseCounter() + 1).toString());
		return function() {
			var newCounter = getCurrentUseCounter() - 1;
			if (newCounter <= 0) document.body.removeAttribute(lockAttribute);
			else document.body.setAttribute(lockAttribute, newCounter.toString());
		};
	}, []);
};
/**
* Removes page scrollbar and blocks page scroll when mounted
*/
var RemoveScrollBar = function(_a) {
	var noRelative = _a.noRelative, noImportant = _a.noImportant, _b = _a.gapMode, gapMode = _b === void 0 ? "margin" : _b;
	useLockAttribute();
	var gap = React.useMemo(function() {
		return getGapWidth(gapMode);
	}, [gapMode]);
	return React.createElement(Style, { styles: getStyles(gap, !noRelative, gapMode, !noImportant ? "!important" : "") });
};
// node_modules/react-remove-scroll/dist/es2015/aggresiveCapture.js
var passiveSupported = false;
if (typeof window !== "undefined") try {
	var options = Object.defineProperty({}, "passive", { get: function() {
		passiveSupported = true;
		return true;
	} });
	window.addEventListener("test", options, options);
	window.removeEventListener("test", options, options);
} catch (err) {
	passiveSupported = false;
}
var nonPassive = passiveSupported ? { passive: false } : false;
// node_modules/react-remove-scroll/dist/es2015/handleScroll.js
var alwaysContainsScroll = function(node) {
	return node.tagName === "TEXTAREA";
};
var elementCanBeScrolled = function(node, overflow) {
	if (!(node instanceof Element)) return false;
	var styles = window.getComputedStyle(node);
	return styles[overflow] !== "hidden" && !(styles.overflowY === styles.overflowX && !alwaysContainsScroll(node) && styles[overflow] === "visible");
};
var elementCouldBeVScrolled = function(node) {
	return elementCanBeScrolled(node, "overflowY");
};
var elementCouldBeHScrolled = function(node) {
	return elementCanBeScrolled(node, "overflowX");
};
var locationCouldBeScrolled = function(axis, node) {
	var ownerDocument = node.ownerDocument;
	var current = node;
	do {
		if (typeof ShadowRoot !== "undefined" && current instanceof ShadowRoot) current = current.host;
		if (elementCouldBeScrolled(axis, current)) {
			var _a = getScrollVariables(axis, current);
			if (_a[1] > _a[2]) return true;
		}
		current = current.parentNode;
	} while (current && current !== ownerDocument.body);
	return false;
};
var getVScrollVariables = function(_a) {
	return [
		_a.scrollTop,
		_a.scrollHeight,
		_a.clientHeight
	];
};
var getHScrollVariables = function(_a) {
	return [
		_a.scrollLeft,
		_a.scrollWidth,
		_a.clientWidth
	];
};
var elementCouldBeScrolled = function(axis, node) {
	return axis === "v" ? elementCouldBeVScrolled(node) : elementCouldBeHScrolled(node);
};
var getScrollVariables = function(axis, node) {
	return axis === "v" ? getVScrollVariables(node) : getHScrollVariables(node);
};
var getDirectionFactor = function(axis, direction) {
	/**
	* If the element's direction is rtl (right-to-left), then scrollLeft is 0 when the scrollbar is at its rightmost position,
	* and then increasingly negative as you scroll towards the end of the content.
	* @see https://developer.mozilla.org/en-US/docs/Web/API/Element/scrollLeft
	*/
	return axis === "h" && direction === "rtl" ? -1 : 1;
};
var handleScroll = function(axis, endTarget, event, sourceDelta, noOverscroll) {
	var directionFactor = getDirectionFactor(axis, window.getComputedStyle(endTarget).direction);
	var delta = directionFactor * sourceDelta;
	var target = event.target;
	var targetInLock = endTarget.contains(target);
	var shouldCancelScroll = false;
	var isDeltaPositive = delta > 0;
	var availableScroll = 0;
	var availableScrollTop = 0;
	do {
		if (!target) break;
		var _a = getScrollVariables(axis, target), position = _a[0];
		var elementScroll = _a[1] - _a[2] - directionFactor * position;
		if (position || elementScroll) {
			if (elementCouldBeScrolled(axis, target)) {
				availableScroll += elementScroll;
				availableScrollTop += position;
			}
		}
		var parent_1 = target.parentNode;
		target = parent_1 && parent_1.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? parent_1.host : parent_1;
	} while (!targetInLock && target !== document.body || targetInLock && (endTarget.contains(target) || endTarget === target));
	if (isDeltaPositive && (noOverscroll && Math.abs(availableScroll) < 1 || !noOverscroll && delta > availableScroll)) shouldCancelScroll = true;
	else if (!isDeltaPositive && (noOverscroll && Math.abs(availableScrollTop) < 1 || !noOverscroll && -delta > availableScrollTop)) shouldCancelScroll = true;
	return shouldCancelScroll;
};
// node_modules/react-remove-scroll/dist/es2015/SideEffect.js
var getTouchXY = function(event) {
	return "changedTouches" in event ? [event.changedTouches[0].clientX, event.changedTouches[0].clientY] : [0, 0];
};
var getDeltaXY = function(event) {
	return [event.deltaX, event.deltaY];
};
var extractRef = function(ref) {
	return ref && "current" in ref ? ref.current : ref;
};
var deltaCompare = function(x, y) {
	return x[0] === y[0] && x[1] === y[1];
};
var generateStyle = function(id) {
	return "\n  .block-interactivity-".concat(id, " {pointer-events: none;}\n  .allow-interactivity-").concat(id, " {pointer-events: all;}\n");
};
var idCounter = 0;
var lockStack = [];
function RemoveScrollSideCar(props) {
	var shouldPreventQueue = React.useRef([]);
	var touchStartRef = React.useRef([0, 0]);
	var activeAxis = React.useRef();
	var id = React.useState(idCounter++)[0];
	var Style = React.useState(styleSingleton)[0];
	var lastProps = React.useRef(props);
	React.useEffect(function() {
		lastProps.current = props;
	}, [props]);
	React.useEffect(function() {
		if (props.inert) {
			document.body.classList.add("block-interactivity-".concat(id));
			var allow_1 = __spreadArray([props.lockRef.current], (props.shards || []).map(extractRef), true).filter(Boolean);
			allow_1.forEach(function(el) {
				return el.classList.add("allow-interactivity-".concat(id));
			});
			return function() {
				document.body.classList.remove("block-interactivity-".concat(id));
				allow_1.forEach(function(el) {
					return el.classList.remove("allow-interactivity-".concat(id));
				});
			};
		}
	}, [
		props.inert,
		props.lockRef.current,
		props.shards
	]);
	var shouldCancelEvent = React.useCallback(function(event, parent) {
		if ("touches" in event && event.touches.length === 2 || event.type === "wheel" && event.ctrlKey) return !lastProps.current.allowPinchZoom;
		var touch = getTouchXY(event);
		var touchStart = touchStartRef.current;
		var deltaX = "deltaX" in event ? event.deltaX : touchStart[0] - touch[0];
		var deltaY = "deltaY" in event ? event.deltaY : touchStart[1] - touch[1];
		var currentAxis;
		var target = event.target;
		var moveDirection = Math.abs(deltaX) > Math.abs(deltaY) ? "h" : "v";
		if ("touches" in event && moveDirection === "h" && target.type === "range") return false;
		var selection = window.getSelection();
		var anchorNode = selection && selection.anchorNode;
		if (anchorNode ? anchorNode === target || anchorNode.contains(target) : false) return false;
		var canBeScrolledInMainDirection = locationCouldBeScrolled(moveDirection, target);
		if (!canBeScrolledInMainDirection) return true;
		if (canBeScrolledInMainDirection) currentAxis = moveDirection;
		else {
			currentAxis = moveDirection === "v" ? "h" : "v";
			canBeScrolledInMainDirection = locationCouldBeScrolled(moveDirection, target);
		}
		if (!canBeScrolledInMainDirection) return false;
		if (!activeAxis.current && "changedTouches" in event && (deltaX || deltaY)) activeAxis.current = currentAxis;
		if (!currentAxis) return true;
		var cancelingAxis = activeAxis.current || currentAxis;
		return handleScroll(cancelingAxis, parent, event, cancelingAxis === "h" ? deltaX : deltaY, true);
	}, []);
	var shouldPrevent = React.useCallback(function(_event) {
		var event = _event;
		if (!lockStack.length || lockStack[lockStack.length - 1] !== Style) return;
		var delta = "deltaY" in event ? getDeltaXY(event) : getTouchXY(event);
		var sourceEvent = shouldPreventQueue.current.filter(function(e) {
			return e.name === event.type && (e.target === event.target || event.target === e.shadowParent) && deltaCompare(e.delta, delta);
		})[0];
		if (sourceEvent && sourceEvent.should) {
			if (event.cancelable) event.preventDefault();
			return;
		}
		if (!sourceEvent) {
			var shardNodes = (lastProps.current.shards || []).map(extractRef).filter(Boolean).filter(function(node) {
				return node.contains(event.target);
			});
			if (shardNodes.length > 0 ? shouldCancelEvent(event, shardNodes[0]) : !lastProps.current.noIsolation) {
				if (event.cancelable) event.preventDefault();
			}
		}
	}, []);
	var shouldCancel = React.useCallback(function(name, delta, target, should) {
		var event = {
			name,
			delta,
			target,
			should,
			shadowParent: getOutermostShadowParent(target)
		};
		shouldPreventQueue.current.push(event);
		setTimeout(function() {
			shouldPreventQueue.current = shouldPreventQueue.current.filter(function(e) {
				return e !== event;
			});
		}, 1);
	}, []);
	var scrollTouchStart = React.useCallback(function(event) {
		touchStartRef.current = getTouchXY(event);
		activeAxis.current = void 0;
	}, []);
	var scrollWheel = React.useCallback(function(event) {
		shouldCancel(event.type, getDeltaXY(event), event.target, shouldCancelEvent(event, props.lockRef.current));
	}, []);
	var scrollTouchMove = React.useCallback(function(event) {
		shouldCancel(event.type, getTouchXY(event), event.target, shouldCancelEvent(event, props.lockRef.current));
	}, []);
	React.useEffect(function() {
		lockStack.push(Style);
		props.setCallbacks({
			onScrollCapture: scrollWheel,
			onWheelCapture: scrollWheel,
			onTouchMoveCapture: scrollTouchMove
		});
		document.addEventListener("wheel", shouldPrevent, nonPassive);
		document.addEventListener("touchmove", shouldPrevent, nonPassive);
		document.addEventListener("touchstart", scrollTouchStart, nonPassive);
		return function() {
			lockStack = lockStack.filter(function(inst) {
				return inst !== Style;
			});
			document.removeEventListener("wheel", shouldPrevent, nonPassive);
			document.removeEventListener("touchmove", shouldPrevent, nonPassive);
			document.removeEventListener("touchstart", scrollTouchStart, nonPassive);
		};
	}, []);
	var removeScrollBar = props.removeScrollBar, inert = props.inert;
	return React.createElement(React.Fragment, null, inert ? React.createElement(Style, { styles: generateStyle(id) }) : null, removeScrollBar ? React.createElement(RemoveScrollBar, {
		noRelative: props.noRelative,
		gapMode: props.gapMode
	}) : null);
}
function getOutermostShadowParent(node) {
	var shadowParent = null;
	while (node !== null) {
		if (node instanceof ShadowRoot) {
			shadowParent = node.host;
			node = node.host;
		}
		node = node.parentNode;
	}
	return shadowParent;
}
// node_modules/react-remove-scroll/dist/es2015/sidecar.js
var sidecar_default = exportSidecar(effectCar, RemoveScrollSideCar);
// node_modules/react-remove-scroll/dist/es2015/Combination.js
var ReactRemoveScroll = React.forwardRef(function(props, ref) {
	return React.createElement(RemoveScroll, __assign({}, props, {
		ref,
		sideCar: sidecar_default
	}));
});
ReactRemoveScroll.classNames = RemoveScroll.classNames;
// node_modules/@radix-ui/utils/dist/aria-hidden.mjs
var __defProp$19 = Object.defineProperty;
var __name$19 = (target, value) => __defProp$19(target, "name", {
	value,
	configurable: true
});
var counterMap = /* @__PURE__ */ new WeakMap();
var uncontrolledNodes = /* @__PURE__ */ new WeakMap();
var lockCount = 0;
var markerMap = /* @__PURE__ */ new Map();
var SKIPPED_ELEMENTS = /* @__PURE__ */ new Set([
	"link",
	"meta",
	"noscript",
	"script",
	"style",
	"template"
]);
var EXCLUDED_SELECTOR = "[aria-live], [data-radix-aria-hidden-exclude]";
var EXCLUDED_ELEMENT_MOUNT_EVENT = "radix-aria-hidden-exclude-mount";
var EXCLUDED_ELEMENT_UNMOUNT_EVENT = "radix-aria-hidden-exclude-unmount";
function notifyExcludedElementMounted(element) {
	dispatchEvent(element, new Event(EXCLUDED_ELEMENT_MOUNT_EVENT, {
		bubbles: true,
		composed: true
	}));
}
__name$19(notifyExcludedElementMounted, "notifyExcludedElementMounted");
function notifyExcludedElementUnmounting(element) {
	dispatchEvent(element, new Event(EXCLUDED_ELEMENT_UNMOUNT_EVENT, {
		bubbles: true,
		composed: true
	}));
}
__name$19(notifyExcludedElementUnmounting, "notifyExcludedElementUnmounting");
var nativeDom;
function getNativeDomMembers() {
	const getNativeGetter = /* @__PURE__ */ __name$19((prototype, name) => Object.getOwnPropertyDescriptor(prototype, name).get, "getNativeGetter");
	return {
		nodeType: getNativeGetter(Node.prototype, "nodeType"),
		parentNode: getNativeGetter(Node.prototype, "parentNode"),
		parentElement: getNativeGetter(Node.prototype, "parentElement"),
		isConnected: getNativeGetter(Node.prototype, "isConnected"),
		contains: Node.prototype.contains,
		localName: getNativeGetter(Element.prototype, "localName"),
		firstElementChild: getNativeGetter(Element.prototype, "firstElementChild"),
		nextElementSibling: getNativeGetter(Element.prototype, "nextElementSibling"),
		getAttribute: Element.prototype.getAttribute,
		setAttribute: Element.prototype.setAttribute,
		removeAttribute: Element.prototype.removeAttribute,
		querySelectorAll: Element.prototype.querySelectorAll,
		getElementsByTagName: Element.prototype.getElementsByTagName,
		addEventListener: EventTarget.prototype.addEventListener,
		removeEventListener: EventTarget.prototype.removeEventListener,
		dispatchEvent: EventTarget.prototype.dispatchEvent
	};
}
__name$19(getNativeDomMembers, "getNativeDomMembers");
function getNativeDom() {
	nativeDom ??= getNativeDomMembers();
	return nativeDom;
}
__name$19(getNativeDom, "getNativeDom");
function isElement$1(node) {
	return getNativeDom().nodeType.call(node) === Node.ELEMENT_NODE;
}
__name$19(isElement$1, "isElement");
function getParentNode$1(node) {
	return getNativeDom().parentNode.call(node);
}
__name$19(getParentNode$1, "getParentNode");
function getParentElement(node) {
	return getNativeDom().parentElement.call(node);
}
__name$19(getParentElement, "getParentElement");
function isConnected(node) {
	return getNativeDom().isConnected.call(node);
}
__name$19(isConnected, "isConnected");
function contains(node, other) {
	return getNativeDom().contains.call(node, other);
}
__name$19(contains, "contains");
function getLocalName(element) {
	return getNativeDom().localName.call(element);
}
__name$19(getLocalName, "getLocalName");
function getFirstElementChild(parent) {
	return isElement$1(parent) ? getNativeDom().firstElementChild.call(parent) : parent.firstElementChild;
}
__name$19(getFirstElementChild, "getFirstElementChild");
function getNextElementSibling(element) {
	return getNativeDom().nextElementSibling.call(element);
}
__name$19(getNextElementSibling, "getNextElementSibling");
function getAttribute(element, name) {
	return getNativeDom().getAttribute.call(element, name);
}
__name$19(getAttribute, "getAttribute");
function setAttribute(element, name, value) {
	getNativeDom().setAttribute.call(element, name, value);
}
__name$19(setAttribute, "setAttribute");
function removeAttribute(element, name) {
	getNativeDom().removeAttribute.call(element, name);
}
__name$19(removeAttribute, "removeAttribute");
function querySelectorAll(parent, selectors) {
	return isElement$1(parent) ? getNativeDom().querySelectorAll.call(parent, selectors) : parent.querySelectorAll(selectors);
}
__name$19(querySelectorAll, "querySelectorAll");
function getRenderingSlots(root) {
	const renderingSlots = [];
	const addIfRendering = /* @__PURE__ */ __name$19((slot) => {
		if ("assignedNodes" in slot && typeof slot.assignedNodes === "function" && slot.assignedNodes().length > 0) renderingSlots.push(slot);
	}, "addIfRendering");
	if (isElement$1(root) && getLocalName(root) === "slot") addIfRendering(root);
	for (let child = getFirstElementChild(root); child !== null; child = getNextElementSibling(child)) {
		if (getLocalName(child) === "slot") addIfRendering(child);
		for (const slot of getNativeDom().getElementsByTagName.call(child, "slot")) addIfRendering(slot);
	}
	return renderingSlots;
}
__name$19(getRenderingSlots, "getRenderingSlots");
function addEventListener(target, type, listener) {
	getNativeDom().addEventListener.call(target, type, listener);
}
__name$19(addEventListener, "addEventListener");
function removeEventListener(target, type, listener) {
	getNativeDom().removeEventListener.call(target, type, listener);
}
__name$19(removeEventListener, "removeEventListener");
function dispatchEvent(target, event) {
	getNativeDom().dispatchEvent.call(target, event);
}
__name$19(dispatchEvent, "dispatchEvent");
function getContainingShadowRoot(node) {
	const parent = getParentNode$1(node);
	if (!parent) return null;
	if (getNativeDom().nodeType.call(parent) === Node.DOCUMENT_FRAGMENT_NODE) return parent.host ? parent : null;
	return getContainingShadowRoot(parent);
}
__name$19(getContainingShadowRoot, "getContainingShadowRoot");
function unwrapHost(node) {
	return getContainingShadowRoot(node)?.host ?? null;
}
__name$19(unwrapHost, "unwrapHost");
function getEventTarget(event) {
	return event.composedPath()[0] ?? event.target;
}
__name$19(getEventTarget, "getEventTarget");
function getComposedParentElement$1(node) {
	const parent = getParentNode$1(node);
	if (parent && getNativeDom().nodeType.call(parent) === Node.DOCUMENT_FRAGMENT_NODE) return parent.host ?? null;
	return getParentElement(node);
}
__name$19(getComposedParentElement$1, "getComposedParentElement");
function getCorrectedTarget(parent, target) {
	let current = target;
	while (current) {
		if (contains(parent, current)) return current;
		current = unwrapHost(current);
	}
	return null;
}
__name$19(getCorrectedTarget, "getCorrectedTarget");
function getShadowRootsBetween(parent, target) {
	const roots = [];
	let current = target;
	while (current && !contains(parent, current)) {
		const shadowRoot = getContainingShadowRoot(current);
		if (!shadowRoot) break;
		roots.push(shadowRoot);
		current = shadowRoot.host;
	}
	return roots;
}
__name$19(getShadowRootsBetween, "getShadowRootsBetween");
function correctTargets(parent, targets) {
	const correctedTargets = /* @__PURE__ */ new Map();
	for (const target of targets) {
		const correctedTarget = getCorrectedTarget(parent, target);
		if (correctedTarget) correctedTargets.set(target, correctedTarget);
	}
	return correctedTargets;
}
__name$19(correctTargets, "correctTargets");
function applyAttributeToOthers(originalTargets, parentNode, markerName, controlAttribute) {
	const targets = correctTargets(parentNode, originalTargets);
	const markerCounter = markerMap.get(markerName) ?? /* @__PURE__ */ new WeakMap();
	markerMap.set(markerName, markerCounter);
	const hiddenNodes = /* @__PURE__ */ new Set();
	const visibleAncestors = /* @__PURE__ */ new WeakSet();
	const keptTargets = new Map(targets);
	for (const target of querySelectorAll(parentNode, EXCLUDED_SELECTOR)) keptTargets.set(target, target);
	const shadowRoots = /* @__PURE__ */ new Set();
	for (const [target, correctedTarget] of targets) {
		if (correctedTarget === target) continue;
		visibleAncestors.add(correctedTarget);
		if (!isInsideKeptElement(correctedTarget)) for (const shadowRoot of getShadowRootsBetween(parentNode, target).reverse()) {
			if (isInsideKeptElement(shadowRoot.host)) break;
			shadowRoots.add(shadowRoot);
			keepExcludedElementsInShadowRoot(shadowRoot, correctedTarget);
		}
	}
	let elementsToKeep = /* @__PURE__ */ new Set();
	let elementsToStop = /* @__PURE__ */ new Set();
	let isReleased = false;
	hideOutsideKeptTargets(parentNode, keptTargets.values());
	for (const shadowRoot of shadowRoots) hideInsideShadowRoot(shadowRoot);
	lockCount++;
	addEventListener(parentNode, EXCLUDED_ELEMENT_MOUNT_EVENT, handleExcludedElementMount);
	addEventListener(parentNode, EXCLUDED_ELEMENT_UNMOUNT_EVENT, handleExcludedElementUnmount);
	return Object.assign(/* @__PURE__ */ __name$19(() => {
		isReleased = true;
		removeEventListener(parentNode, EXCLUDED_ELEMENT_MOUNT_EVENT, handleExcludedElementMount);
		removeEventListener(parentNode, EXCLUDED_ELEMENT_UNMOUNT_EVENT, handleExcludedElementUnmount);
		for (const node of hiddenNodes) unhideNode(node);
		lockCount--;
		if (!lockCount) {
			counterMap = /* @__PURE__ */ new WeakMap();
			uncontrolledNodes = /* @__PURE__ */ new WeakMap();
			markerMap.clear();
		}
	}, "undo"), { keep(element) {
		if (!isReleased) keepAddedElement(element);
		return () => releaseRemovedElement(element);
	} });
	function hideOutsideKeptTargets(root, targetsToKeep) {
		elementsToKeep = /* @__PURE__ */ new Set();
		elementsToStop = new Set(keptTargets.keys());
		for (const target of targetsToKeep) keep(target);
		deep(root);
		elementsToKeep.clear();
		elementsToStop.clear();
	}
	function keepExcludedElementsInShadowRoot(shadowRoot, standIn) {
		visibleAncestors.add(shadowRoot.host);
		for (const element of querySelectorAll(shadowRoot, EXCLUDED_SELECTOR)) if (!keptTargets.has(element)) keptTargets.set(element, standIn);
	}
	function hideInsideShadowRoot(shadowRoot) {
		const targetsInShadowRoot = getRenderingSlots(shadowRoot);
		for (const target of keptTargets.keys()) {
			const corrected = getCorrectedTarget(shadowRoot, target);
			if (corrected) targetsInShadowRoot.push(corrected);
		}
		hideOutsideKeptTargets(shadowRoot, targetsInShadowRoot);
	}
	function containsRenderingSlot(shadowRoot, node) {
		return shadowRoot !== null && contains(shadowRoot, node) && getRenderingSlots(node).length > 0;
	}
	function isInsideKeptElement(node) {
		for (const target of keptTargets.keys()) if (contains(target, node)) return true;
		return false;
	}
	function hideNode(node) {
		const attr = getAttribute(node, controlAttribute);
		const alreadyHidden = controlAttribute === "inert" ? attr !== null : attr !== null && attr !== "false";
		const counterValue = (counterMap.get(node) || 0) + 1;
		const markerValue = (markerCounter.get(node) || 0) + 1;
		counterMap.set(node, counterValue);
		markerCounter.set(node, markerValue);
		hiddenNodes.add(node);
		if (counterValue === 1 && alreadyHidden) uncontrolledNodes.set(node, true);
		if (markerValue === 1) setAttribute(node, markerName, "true");
		if (!alreadyHidden) setAttribute(node, controlAttribute, "true");
	}
	function unhideNode(node) {
		const counterValue = counterMap.get(node) - 1;
		const markerValue = markerCounter.get(node) - 1;
		counterMap.set(node, counterValue);
		markerCounter.set(node, markerValue);
		hiddenNodes.delete(node);
		if (!counterValue) {
			if (!uncontrolledNodes.has(node)) removeAttribute(node, controlAttribute);
			uncontrolledNodes.delete(node);
		}
		if (!markerValue) removeAttribute(node, markerName);
	}
	function containsKeptTarget(node) {
		for (const [target, correctedTarget] of keptTargets) if (contains(node, target) || correctedTarget !== target && (contains(node, correctedTarget) || getCorrectedTarget(node, target) !== null)) return true;
		return false;
	}
	function handleExcludedElementMount(event) {
		keepAddedElement(getEventTarget(event));
	}
	function handleExcludedElementUnmount(event) {
		releaseRemovedElement(getEventTarget(event));
	}
	function keepAddedElement(element) {
		if (keptTargets.has(element)) return;
		const correctedTarget = getCorrectedTarget(parentNode, element);
		if (!correctedTarget) return;
		let hiddenAncestor = null;
		let isInsideVisibleAncestor = false;
		let node = element;
		while (node) {
			if (hiddenNodes.has(node)) {
				hiddenAncestor = node;
				break;
			}
			if (visibleAncestors.has(node)) isInsideVisibleAncestor = true;
			node = getParentElementInside(node);
		}
		if (!hiddenAncestor && !isInsideVisibleAncestor) return;
		keptTargets.set(element, correctedTarget);
		if (correctedTarget !== element) visibleAncestors.add(correctedTarget);
		if (!hiddenAncestor) return;
		unhideNode(hiddenAncestor);
		if (contains(hiddenAncestor, element)) {
			const isInsideShadowRoot = getContainingShadowRoot(hiddenAncestor) !== null;
			hideOutsideKeptTargets(hiddenAncestor, [element, ...isInsideShadowRoot ? getRenderingSlots(hiddenAncestor) : []]);
			return;
		}
		const ancestorTarget = getCorrectedTarget(hiddenAncestor, element);
		const elementShadowRoots = getShadowRootsBetween(hiddenAncestor, element);
		for (const shadowRoot of elementShadowRoots) keepExcludedElementsInShadowRoot(shadowRoot, correctedTarget);
		if (ancestorTarget) {
			const isInsideShadowRoot = getContainingShadowRoot(hiddenAncestor) !== null;
			hideOutsideKeptTargets(hiddenAncestor, [ancestorTarget, ...isInsideShadowRoot ? getRenderingSlots(hiddenAncestor) : []]);
		}
		for (const shadowRoot of elementShadowRoots) hideInsideShadowRoot(shadowRoot);
	}
	function releaseRemovedElement(element) {
		const correctedTarget = keptTargets.get(element);
		if (!correctedTarget) return;
		const ancestors = [];
		let ancestor = getParentElementInside(element);
		while (ancestor) {
			ancestors.push(ancestor);
			ancestor = getParentElementInside(ancestor);
		}
		const elementShadowRoots = correctedTarget === element ? [] : getShadowRootsBetween(parentNode, element);
		queueMicrotask(() => {
			if (isReleased || isConnected(element)) return;
			keptTargets.delete(element);
			for (const [target, correctedTarget2] of keptTargets) if (correctedTarget2 !== target && !isConnected(target)) keptTargets.delete(target);
			let nodeToHide = null;
			for (const ancestor2 of ancestors) {
				if (!isConnected(ancestor2)) continue;
				if (containsKeptTarget(ancestor2) || isInsideKeptElement(ancestor2)) break;
				const ancestorShadowRoot = getContainingShadowRoot(ancestor2);
				if (visibleAncestors.has(ancestor2) && !containsRenderingSlot(ancestorShadowRoot, ancestor2)) nodeToHide = ancestor2;
			}
			if (!nodeToHide) return;
			const hiddenShadowRoots = elementShadowRoots.filter((sr) => getCorrectedTarget(nodeToHide, sr.host) !== null);
			for (const node of hiddenNodes) if (contains(nodeToHide, node) || hiddenShadowRoots.some((sr) => contains(sr, node))) unhideNode(node);
			hideNode(nodeToHide);
		});
	}
	function getParentElementInside(node) {
		return getParentNode$1(node) === parentNode ? null : getComposedParentElement$1(node);
	}
	function keep(el) {
		if (!el || elementsToKeep.has(el)) return;
		elementsToKeep.add(el);
		keep(getParentNode$1(el));
	}
	function deep(parent) {
		if (!parent || elementsToStop.has(parent)) return;
		visibleAncestors.add(parent);
		for (let node = getFirstElementChild(parent); node !== null; node = getNextElementSibling(node)) {
			if (SKIPPED_ELEMENTS.has(getLocalName(node))) continue;
			if (elementsToKeep.has(node)) deep(node);
			else try {
				hideNode(node);
			} catch (e) {}
		}
	}
}
__name$19(applyAttributeToOthers, "applyAttributeToOthers");
function hideOthers(originalTargets, parentNode, markerName = "data-aria-hidden") {
	return applyAttributeToOthers(originalTargets, parentNode, markerName, "aria-hidden");
}
__name$19(hideOthers, "hideOthers");
function inertOthers(originalTargets, parentNode, markerName = "data-inert-ed") {
	return applyAttributeToOthers(originalTargets, parentNode, markerName, "inert");
}
__name$19(inertOthers, "inertOthers");
function supportsInert() {
	return typeof HTMLElement !== "undefined" && HTMLElement.prototype.hasOwnProperty("inert");
}
__name$19(supportsInert, "supportsInert");
function suppressOthers(originalTargets, parentNode, markerName = "data-suppressed") {
	return (supportsInert() ? inertOthers : hideOthers)(originalTargets, parentNode, markerName);
}
__name$19(suppressOthers, "suppressOthers");
// node_modules/@radix-ui/react-dialog/dist/index.mjs
var __defProp$18 = Object.defineProperty;
var __name$18 = (target, value) => __defProp$18(target, "name", {
	value,
	configurable: true
});
var DIALOG_NAME = "Dialog";
var [createDialogContext, createDialogScope] = /* @__PURE__ */ createContextScope(DIALOG_NAME);
var [DialogProvider, useDialogContext] = createDialogContext(DIALOG_NAME);
var Dialog$1 = /* @__PURE__ */ __name$18((props) => {
	const { __scopeDialog, children, open: openProp, defaultOpen, onOpenChange, modal = true } = props;
	const triggerRef = React.useRef(null);
	const contentRef = React.useRef(null);
	const [content, setContent] = React.useState(null);
	const { nodes: branchNodes, registry: branchRegistry } = useFocusScopeBranchRegistry();
	const [open, setOpen] = useControllableState({
		prop: openProp,
		defaultProp: defaultOpen ?? false,
		onChange: onOpenChange,
		caller: DIALOG_NAME
	});
	const defaultTitleId = useId();
	const defaultContentId = useId();
	const [titleId, setTitleId] = React.useState(defaultTitleId);
	const [contentId, setContentId] = React.useState(defaultContentId);
	const [descriptionIds, setDescriptionIds] = React.useState(() => /* @__PURE__ */ new Set());
	const [titleCount, setTitleCount] = React.useState(0);
	return /* @__PURE__ */ jsx(DialogProvider, {
		scope: __scopeDialog,
		triggerRef,
		contentRef,
		content,
		onContentChange: setContent,
		contentId: contentId || defaultContentId,
		setContentId,
		titleId: titleId || defaultTitleId,
		setTitleId,
		descriptionIds,
		setDescriptionIds,
		titlePresent: titleCount > 0,
		descriptionPresent: descriptionIds.size > 0,
		setTitleCount,
		open,
		onOpenChange: setOpen,
		onOpenToggle: React.useCallback(() => setOpen((prevOpen) => !prevOpen), [setOpen]),
		modal,
		branchNodes,
		branchRegistry,
		children
	});
}, "Dialog");
var PORTAL_NAME$3 = "DialogPortal";
var [PortalProvider$4, usePortalContext$4] = createDialogContext(PORTAL_NAME$3, { forceMount: void 0 });
var DialogPortal$1 = /* @__PURE__ */ __name$18((props) => {
	const { __scopeDialog, forceMount, children, container } = props;
	const context = useDialogContext(PORTAL_NAME$3, __scopeDialog);
	return /* @__PURE__ */ jsx(PortalProvider$4, {
		scope: __scopeDialog,
		forceMount,
		children: React.Children.map(children, (child) => /* @__PURE__ */ jsx(Presence, {
			present: forceMount || context.open,
			children: /* @__PURE__ */ jsx(Portal, {
				asChild: true,
				container,
				children: child
			})
		}))
	});
}, "DialogPortal");
var OVERLAY_NAME = "DialogOverlay";
var DialogOverlay$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogOverlay2(props, forwardedRef) {
	const portalContext = usePortalContext$4(OVERLAY_NAME, props.__scopeDialog);
	const { forceMount = portalContext.forceMount, ...overlayProps } = props;
	const context = useDialogContext(OVERLAY_NAME, props.__scopeDialog);
	return context.modal ? /* @__PURE__ */ jsx(Presence, {
		present: forceMount || context.open,
		children: /* @__PURE__ */ jsx(DialogOverlayImpl, {
			...overlayProps,
			ref: forwardedRef
		})
	}) : null;
}, "DialogOverlay"));
var Slot$3 = /* @__PURE__ */ createSlot("DialogOverlay.RemoveScroll");
var activeShadowDialogOverlays = [];
var DialogOverlayImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogOverlayImpl2(props, forwardedRef) {
	const { __scopeDialog, ...overlayProps } = props;
	const context = useDialogContext(OVERLAY_NAME, __scopeDialog);
	const registerDismissableSurface = useDismissableLayerSurface();
	const overlayRef = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, registerDismissableSurface, overlayRef);
	const overlayTokenRef = React.useRef(null);
	React.useEffect(() => {
		if (!context.open) return;
		const overlayToken = Symbol();
		overlayTokenRef.current = overlayToken;
		activeShadowDialogOverlays.push(overlayToken);
		return () => {
			const index = activeShadowDialogOverlays.lastIndexOf(overlayToken);
			if (index !== -1) activeShadowDialogOverlays.splice(index, 1);
			if (overlayTokenRef.current === overlayToken) overlayTokenRef.current = null;
		};
	}, [context.open]);
	React.useEffect(() => {
		const overlay = overlayRef.current;
		const candidateShards = [context.content ?? context.contentRef.current, ...context.branchNodes].filter((node) => node !== null && !overlay?.contains(node));
		const shardsByShadowRoot = /* @__PURE__ */ new Map();
		for (const shard of candidateShards) {
			const rootNode = shard.getRootNode();
			if (isShadowRoot$1(rootNode)) {
				const list = shardsByShadowRoot.get(rootNode) ?? [];
				list.push(shard);
				shardsByShadowRoot.set(rootNode, list);
			}
		}
		if (shardsByShadowRoot.size === 0) return;
		const cleanups = [];
		for (const [shadowRoot, rootShards] of shardsByShadowRoot) {
			let lastTouch = null;
			const findMatchingShard = /* @__PURE__ */ __name$18((event, target) => {
				const path = event.composedPath();
				return rootShards.find((node) => path.includes(node) || node.contains(target));
			}, "findMatchingShard");
			const isTopmostOverlay = /* @__PURE__ */ __name$18(() => overlayTokenRef.current !== null && activeShadowDialogOverlays[activeShadowDialogOverlays.length - 1] === overlayTokenRef.current, "isTopmostOverlay");
			const handleWheel = /* @__PURE__ */ __name$18((event) => {
				if (!isTopmostOverlay()) return;
				const wheelEvent = event;
				const target = wheelEvent.composedPath()[0] ?? wheelEvent.target;
				if (!isNode$1(target)) return;
				const shard = findMatchingShard(wheelEvent, target);
				if (!shard) return;
				if (wheelEvent.ctrlKey || canScrollInDirection(target, shard, wheelEvent.deltaX, wheelEvent.deltaY)) wheelEvent.stopPropagation();
			}, "handleWheel");
			const handleTouchStart = /* @__PURE__ */ __name$18((event) => {
				const touch = event.touches[0];
				lastTouch = touch ? {
					x: touch.clientX,
					y: touch.clientY
				} : null;
			}, "handleTouchStart");
			const handleTouchMove = /* @__PURE__ */ __name$18((event) => {
				if (!isTopmostOverlay()) return;
				const touchEvent = event;
				const target = touchEvent.composedPath()[0] ?? touchEvent.target;
				if (!isNode$1(target)) return;
				const shard = findMatchingShard(touchEvent, target);
				if (!shard) return;
				if (touchEvent.touches.length > 1) {
					touchEvent.stopPropagation();
					return;
				}
				const touch = touchEvent.touches[0];
				if (!touch || !lastTouch) return;
				const deltaX = lastTouch.x - touch.clientX;
				const deltaY = lastTouch.y - touch.clientY;
				lastTouch = {
					x: touch.clientX,
					y: touch.clientY
				};
				if (canScrollInDirection(target, shard, deltaX, deltaY)) touchEvent.stopPropagation();
			}, "handleTouchMove");
			shadowRoot.addEventListener("wheel", handleWheel);
			shadowRoot.addEventListener("touchstart", handleTouchStart);
			shadowRoot.addEventListener("touchmove", handleTouchMove);
			cleanups.push(() => {
				shadowRoot.removeEventListener("wheel", handleWheel);
				shadowRoot.removeEventListener("touchstart", handleTouchStart);
				shadowRoot.removeEventListener("touchmove", handleTouchMove);
			});
		}
		return () => {
			for (const cleanup of cleanups) cleanup();
		};
	}, [
		context.content,
		context.contentRef,
		context.branchNodes,
		context.open
	]);
	return /* @__PURE__ */ jsx(ReactRemoveScroll, {
		as: Slot$3,
		allowPinchZoom: true,
		shards: React.useMemo(() => [context.contentRef, ...context.branchNodes.map((node) => ({ current: node }))], [context.contentRef, context.branchNodes]),
		children: /* @__PURE__ */ jsx(Primitive.div, {
			"data-state": getState$2(context.open),
			...overlayProps,
			ref: composedRefs,
			style: {
				pointerEvents: "auto",
				...overlayProps.style
			}
		})
	});
}, "DialogOverlayImpl"));
var CONTENT_NAME$6 = "DialogContent";
var DialogContent$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogContent2(props, forwardedRef) {
	const portalContext = usePortalContext$4(CONTENT_NAME$6, props.__scopeDialog);
	const { forceMount = portalContext.forceMount, ...contentProps } = props;
	const context = useDialogContext(CONTENT_NAME$6, props.__scopeDialog);
	return /* @__PURE__ */ jsx(Presence, {
		present: forceMount || context.open,
		children: context.modal ? /* @__PURE__ */ jsx(DialogContentModal, {
			...contentProps,
			ref: forwardedRef
		}) : /* @__PURE__ */ jsx(DialogContentNonModal, {
			...contentProps,
			ref: forwardedRef
		})
	});
}, "DialogContent"));
var DialogContentModal = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogContentModal2(props, forwardedRef) {
	const context = useDialogContext(CONTENT_NAME$6, props.__scopeDialog);
	const contentRef = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, context.contentRef, context.onContentChange, contentRef);
	const portalRegistry = usePortalRegistry();
	React.useEffect(() => {
		if (!context.open) return;
		const content = contentRef.current;
		if (content) {
			const ownerDocument = getOwnerDocument(content);
			const portalledElements = [...portalRegistry.elements].filter((element) => getOwnerDocument(element) === ownerDocument);
			const hiddenOthers = hideOthers(/* @__PURE__ */ new Set([content, ...portalledElements]), ownerDocument.body);
			const unsubscribe = portalRegistry.subscribe((element) => {
				if (getOwnerDocument(element) === ownerDocument) return hiddenOthers.keep(element);
			});
			return () => {
				unsubscribe();
				hiddenOthers();
			};
		}
	}, [context.open, portalRegistry]);
	return /* @__PURE__ */ jsx(PortalRegistryProvider, {
		registry: portalRegistry,
		children: /* @__PURE__ */ jsx(DialogContentImpl, {
			...props,
			ref: composedRefs,
			trapFocus: context.open,
			disableOutsidePointerEvents: context.open,
			onCloseAutoFocus: composeEventHandlers(props.onCloseAutoFocus, (event) => {
				event.preventDefault();
				context.triggerRef.current?.focus();
			}),
			onPointerDownOutside: composeEventHandlers(props.onPointerDownOutside, (event) => {
				const originalEvent = event.detail.originalEvent;
				const ctrlLeftClick = originalEvent.button === 0 && originalEvent.ctrlKey === true;
				if (originalEvent.button === 2 || ctrlLeftClick) event.preventDefault();
			}),
			onFocusOutside: composeEventHandlers(props.onFocusOutside, (event) => event.preventDefault())
		})
	});
}, "DialogContentModal"));
var DialogContentNonModal = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogContentNonModal2(props, forwardedRef) {
	const context = useDialogContext(CONTENT_NAME$6, props.__scopeDialog);
	const hasInteractedOutsideRef = React.useRef(false);
	const hasPointerDownOutsideRef = React.useRef(false);
	return /* @__PURE__ */ jsx(DialogContentImpl, {
		...props,
		ref: forwardedRef,
		trapFocus: false,
		disableOutsidePointerEvents: false,
		onCloseAutoFocus: (event) => {
			props.onCloseAutoFocus?.(event);
			if (!event.defaultPrevented) {
				if (!hasInteractedOutsideRef.current) context.triggerRef.current?.focus();
				event.preventDefault();
			}
			hasInteractedOutsideRef.current = false;
			hasPointerDownOutsideRef.current = false;
		},
		onInteractOutside: (event) => {
			props.onInteractOutside?.(event);
			if (!event.defaultPrevented) {
				hasInteractedOutsideRef.current = true;
				if (event.detail.originalEvent.type === "pointerdown") hasPointerDownOutsideRef.current = true;
			}
			const target = event.target;
			if (context.triggerRef.current?.contains(target)) event.preventDefault();
			if (event.detail.originalEvent.type === "focusin" && hasPointerDownOutsideRef.current) event.preventDefault();
		}
	});
}, "DialogContentNonModal"));
var DialogContentImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogContentImpl2(props, forwardedRef) {
	const { __scopeDialog, trapFocus, onOpenAutoFocus, onCloseAutoFocus, "aria-describedby": ariaDescribedby, children, id: idProp, ...contentProps } = props;
	const context = useDialogContext(CONTENT_NAME$6, __scopeDialog);
	const [content, setContent] = React.useState(null);
	const composedRefs = useComposedRefs(forwardedRef, setContent);
	useFocusGuards(content ? getOwnerDocument(content) : null);
	const { setContentId } = context;
	useLayoutEffect2$1(() => {
		setContentId(toValidId(idProp) || void 0);
		return () => setContentId(void 0);
	}, [idProp, setContentId]);
	return /* @__PURE__ */ jsx(FocusScopeBranchProvider, {
		registry: context.branchRegistry,
		children: /* @__PURE__ */ jsx(FocusScope, {
			asChild: true,
			loop: true,
			trapped: trapFocus,
			branches: context.branchNodes,
			onMountAutoFocus: onOpenAutoFocus,
			onUnmountAutoFocus: onCloseAutoFocus,
			children: /* @__PURE__ */ jsx(DismissableLayer, {
				role: "dialog",
				id: context.contentId,
				"aria-labelledby": context.titlePresent ? context.titleId : void 0,
				"aria-describedby": context.descriptionPresent ? concatAriaDescribedby(ariaDescribedby, ...context.descriptionIds) : ariaDescribedby,
				"data-state": getState$2(context.open),
				...contentProps,
				ref: composedRefs,
				deferPointerDownOutside: true,
				onDismiss: () => context.onOpenChange(false),
				children
			})
		})
	});
}, "DialogContentImpl"));
var DialogTitle$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogTitle2(props, forwardedRef) {
	const { __scopeDialog, id: idProp, ...titleProps } = props;
	const context = useDialogContext("DialogTitle", __scopeDialog);
	const { setTitleCount, setTitleId } = context;
	useLayoutEffect2$1(() => {
		setTitleCount((count) => count + 1);
		return () => setTitleCount((count) => count - 1);
	}, [setTitleCount]);
	useLayoutEffect2$1(() => {
		setTitleId(toValidId(idProp) || void 0);
		return () => setTitleId(void 0);
	}, [idProp, setTitleId]);
	return /* @__PURE__ */ jsx(Primitive.h2, {
		id: context.titleId,
		...titleProps,
		ref: forwardedRef
	});
}, "DialogTitle"));
var DialogDescription$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogDescription2(props, forwardedRef) {
	const { __scopeDialog, id: idProp, ...descriptionProps } = props;
	const { setDescriptionIds } = useDialogContext("DialogDescription", __scopeDialog);
	const generatedId = useId();
	const id = toValidId(idProp) || generatedId;
	useLayoutEffect2$1(() => {
		setDescriptionIds((descriptionIds) => {
			if (descriptionIds.has(id)) return descriptionIds;
			const newDescriptionIds = new Set(descriptionIds);
			newDescriptionIds.add(id);
			return newDescriptionIds;
		});
		return () => {
			setDescriptionIds((descriptionIds) => {
				const newDescriptionIds = new Set(descriptionIds);
				newDescriptionIds.delete(id);
				return newDescriptionIds.size === descriptionIds.size ? descriptionIds : newDescriptionIds;
			});
		};
	}, [setDescriptionIds, id]);
	return /* @__PURE__ */ jsx(Primitive.p, {
		id,
		...descriptionProps,
		ref: forwardedRef
	});
}, "DialogDescription"));
var CLOSE_NAME = "DialogClose";
var DialogClose = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$18(function DialogClose2(props, forwardedRef) {
	const { __scopeDialog, ...closeProps } = props;
	const context = useDialogContext(CLOSE_NAME, __scopeDialog);
	return /* @__PURE__ */ jsx(Primitive.button, {
		type: "button",
		...closeProps,
		ref: forwardedRef,
		onClick: composeEventHandlers(props.onClick, () => context.onOpenChange(false))
	});
}, "DialogClose"));
function getState$2(open) {
	return open ? "open" : "closed";
}
__name$18(getState$2, "getState");
function toValidId(value) {
	if (typeof value === "number") return String(value);
	return value;
}
__name$18(toValidId, "toValidId");
function isScrollableOverflow(overflow) {
	return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}
__name$18(isScrollableOverflow, "isScrollableOverflow");
function getComposedParentElement(node) {
	if (node.parentElement) return node.parentElement;
	const parent = node.parentNode;
	return parent && isShadowRoot$1(parent) ? parent.host : null;
}
__name$18(getComposedParentElement, "getComposedParentElement");
function canScrollInDirection(target, boundary, deltaX, deltaY) {
	let current = isDOMElement(target) ? target : getComposedParentElement(target);
	while (current) {
		const styles = getOwnerWindow(current).getComputedStyle(current);
		if (deltaY !== 0 && Math.abs(deltaY) >= Math.abs(deltaX) && current.scrollHeight > current.clientHeight && isScrollableOverflow(styles.overflowY)) {
			if (deltaY > 0 && current.scrollTop + current.clientHeight < current.scrollHeight) return true;
			if (deltaY < 0 && current.scrollTop > 0) return true;
		}
		if (deltaX !== 0 && Math.abs(deltaX) >= Math.abs(deltaY) && current.scrollWidth > current.clientWidth && isScrollableOverflow(styles.overflowX)) {
			if (styles.direction === "rtl") {
				const maxScrollLeft = current.scrollWidth - current.clientWidth;
				if (deltaX < 0 && Math.abs(current.scrollLeft) < maxScrollLeft) return true;
				if (deltaX > 0 && current.scrollLeft < 0) return true;
			} else {
				if (deltaX > 0 && current.scrollLeft + current.clientWidth < current.scrollWidth) return true;
				if (deltaX < 0 && current.scrollLeft > 0) return true;
			}
		}
		if (current === boundary) break;
		current = getComposedParentElement(current);
	}
	return false;
}
__name$18(canScrollInDirection, "canScrollInDirection");
// node_modules/@radix-ui/react-avatar/dist/index.mjs
var __defProp$17 = Object.defineProperty;
var __name$17 = (target, value) => __defProp$17(target, "name", {
	value,
	configurable: true
});
var AVATAR_NAME = "Avatar";
var [createAvatarContext, createAvatarScope] = /* @__PURE__ */ createContextScope(AVATAR_NAME);
var ImageLoadingStatus = {
	Idle: "idle",
	Loading: "loading",
	Loaded: "loaded",
	Error: "error"
};
var STATIC_IMAGE_COUNT_STATE = [0, () => void 0];
var [AvatarProvider, useAvatarContext] = createAvatarContext(AVATAR_NAME);
var Avatar$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$17(function Avatar2(props, forwardedRef) {
	const { __scopeAvatar, ...avatarProps } = props;
	const [imageLoadingStatus, setImageLoadingStatus] = React.useState(ImageLoadingStatus.Idle);
	const [imageCount, setImageCount] = useImageCount();
	return /* @__PURE__ */ jsx(AvatarProvider, {
		scope: __scopeAvatar,
		imageLoadingStatus,
		setImageLoadingStatus,
		imageCount,
		setImageCount,
		children: /* @__PURE__ */ jsx(Primitive.span, {
			...avatarProps,
			ref: forwardedRef
		})
	});
}, "Avatar"));
var FALLBACK_NAME = "AvatarFallback";
var AvatarFallback$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$17(function AvatarFallback2(props, forwardedRef) {
	const { __scopeAvatar, delayMs, ...fallbackProps } = props;
	const context = useAvatarContext(FALLBACK_NAME, __scopeAvatar);
	const [canRender, setCanRender] = React.useState(delayMs === void 0);
	React.useEffect(() => {
		if (delayMs !== void 0) {
			const timerId = window.setTimeout(() => setCanRender(true), delayMs);
			return () => window.clearTimeout(timerId);
		}
	}, [delayMs]);
	return canRender && context.imageLoadingStatus !== ImageLoadingStatus.Loaded ? /* @__PURE__ */ jsx(Primitive.span, {
		...fallbackProps,
		ref: forwardedRef
	}) : null;
}, "AvatarFallback"));
function useImageLoadingStatus(src, { loadingStatus, setLoadingStatus, referrerPolicy, crossOrigin }) {
	useLayoutEffect2$1(() => {
		if (!src) {
			setLoadingStatus(ImageLoadingStatus.Error);
			return;
		}
		const image = new window.Image();
		const handleLoad = /* @__PURE__ */ __name$17((event) => {
			setLoadingStatus(getImageLoadingStatus(event.currentTarget));
		}, "handleLoad");
		const handleError = /* @__PURE__ */ __name$17(() => setLoadingStatus(ImageLoadingStatus.Error), "handleError");
		image.addEventListener("load", handleLoad);
		image.addEventListener("error", handleError);
		if (referrerPolicy) image.referrerPolicy = referrerPolicy;
		image.crossOrigin = crossOrigin ?? null;
		image.src = src;
		setLoadingStatus(getImageLoadingStatus(image));
		return () => {
			image.removeEventListener("load", handleLoad);
			image.removeEventListener("error", handleError);
			setLoadingStatus(ImageLoadingStatus.Idle);
		};
	}, [
		src,
		crossOrigin,
		referrerPolicy,
		setLoadingStatus
	]);
	return loadingStatus;
}
__name$17(useImageLoadingStatus, "useImageLoadingStatus");
function getImageLoadingStatus(image) {
	return image.complete ? image.naturalWidth > 0 ? ImageLoadingStatus.Loaded : ImageLoadingStatus.Error : ImageLoadingStatus.Loading;
}
__name$17(getImageLoadingStatus, "getImageLoadingStatus");
function useImageCount() {
	return STATIC_IMAGE_COUNT_STATE;
}
__name$17(useImageCount, "useImageCount");
function useUpdateImageCount(setImageCount) {}
__name$17(useUpdateImageCount, "useUpdateImageCount");
// node_modules/@radix-ui/utils/dist/react/use-fieldset-disabled/use-fieldset-disabled-legacy.mjs
var __defProp$16 = Object.defineProperty;
var __name$16 = (target, value) => __defProp$16(target, "name", {
	value,
	configurable: true
});
var useLayoutEffect2 = canUseDOM ? React.useLayoutEffect : () => {};
function useFieldsetDisabled$2(element) {
	const [isDisabled, setIsDisabled] = React.useState(false);
	const isCurrentlyDisabled = isFieldsetDisabled(element);
	if (isCurrentlyDisabled !== isDisabled) setIsDisabled(isCurrentlyDisabled);
	useLayoutEffect2(() => {
		const isDisabledAfterCommit = isFieldsetDisabled(element);
		if (isDisabledAfterCommit !== isDisabled) setIsDisabled(isDisabledAfterCommit);
	});
	useLayoutEffect2(() => {
		const fieldsets = getFieldsets(element);
		if (fieldsets.length === 0) return;
		const observer = new MutationObserver(() => {
			const isDisabledAfterChange = isFieldsetDisabled(element);
			if (isDisabledAfterChange !== isDisabled) setIsDisabled(isDisabledAfterChange);
		});
		for (const fieldset of fieldsets) observer.observe(fieldset, {
			attributes: true,
			attributeFilter: ["disabled"]
		});
		return () => observer.disconnect();
	}, [element, isDisabled]);
	return isDisabled;
}
__name$16(useFieldsetDisabled$2, "useFieldsetDisabled");
// node_modules/@radix-ui/utils/dist/react/use-fieldset-disabled/use-fieldset-disabled-modern.mjs
var __defProp$15 = Object.defineProperty;
var __name$15 = (target, value) => __defProp$15(target, "name", {
	value,
	configurable: true
});
var useSyncExternalStore = React[" useSyncExternalStore ".trim().toString()];
function useFieldsetDisabled$1(element) {
	return useSyncExternalStore(React.useCallback((onChange) => {
		const observer = new MutationObserver(onChange);
		for (const fieldset of getFieldsets(element)) observer.observe(fieldset, {
			attributes: true,
			attributeFilter: ["disabled"]
		});
		return () => observer.disconnect();
	}, [element]), () => isFieldsetDisabled(element), () => false);
}
__name$15(useFieldsetDisabled$1, "useFieldsetDisabled");
// node_modules/@radix-ui/utils/dist/react/use-fieldset-disabled.mjs
var useFieldsetDisabled = typeof React[" useSyncExternalStore ".trim().toString()] === "function" ? useFieldsetDisabled$1 : useFieldsetDisabled$2;
// node_modules/@radix-ui/utils/dist/react/use-sync-after-form-reset.mjs
var __defProp$14 = Object.defineProperty;
var __name$14 = (target, value) => __defProp$14(target, "name", {
	value,
	configurable: true
});
function useSyncAfterFormReset(control, form, syncControl) {
	const [resetCount, setResetCount] = React.useState(0);
	const lastResetCountRef = React.useRef(0);
	const renderedResetCountRef = React.useRef(0);
	React.useEffect(() => {
		renderedResetCountRef.current = resetCount;
	}, [resetCount]);
	React.useEffect(() => {
		const associatedForm = (control && "current" in control ? control.current : control)?.form;
		if (!associatedForm) return;
		let timerId;
		const handleReset = /* @__PURE__ */ __name$14(() => {
			lastResetCountRef.current += 1;
			setResetCount(lastResetCountRef.current);
			queueMicrotask(syncControl);
			window.clearTimeout(timerId);
			timerId = window.setTimeout(() => {
				timerId = void 0;
				syncControl();
			});
		}, "handleReset");
		const handleSubmit = /* @__PURE__ */ __name$14(() => {
			if (!(timerId !== void 0)) return;
			flushSync(() => void 0);
			if (renderedResetCountRef.current === lastResetCountRef.current) syncControl();
		}, "handleSubmit");
		const removeResetListener = addFormResetListener(associatedForm, handleReset);
		associatedForm.addEventListener("submit", handleSubmit, { capture: true });
		return () => {
			removeResetListener();
			associatedForm.removeEventListener("submit", handleSubmit, { capture: true });
			window.clearTimeout(timerId);
		};
	}, [
		control,
		form,
		syncControl
	]);
}
__name$14(useSyncAfterFormReset, "useSyncAfterFormReset");
// node_modules/@radix-ui/react-use-is-hydrated/dist/index.mjs
var __defProp$13 = Object.defineProperty;
var __name$13 = (target, value) => __defProp$13(target, "name", {
	value,
	configurable: true
});
var _isHydrated = false;
function useIsHydrated() {
	const [isHydrated, setIsHydrated] = React.useState(_isHydrated);
	React.useEffect(() => {
		if (!_isHydrated) {
			_isHydrated = true;
			setIsHydrated(true);
		}
	}, []);
	return isHydrated;
}
__name$13(useIsHydrated, "useIsHydrated");
var useReactSyncExternalStore = React[" useSyncExternalStore ".trim().toString()];
function subscribe() {
	return () => {};
}
__name$13(subscribe, "subscribe");
function useIsHydratedModern() {
	return useReactSyncExternalStore(subscribe, () => true, () => false);
}
__name$13(useIsHydratedModern, "useIsHydratedModern");
var useIsHydrated2 = typeof useReactSyncExternalStore === "function" ? useIsHydratedModern : useIsHydrated;
// node_modules/@radix-ui/react-use-size/dist/index.mjs
var __defProp$12 = Object.defineProperty;
var __name$12 = (target, value) => __defProp$12(target, "name", {
	value,
	configurable: true
});
function useSize(element) {
	const [size, setSize] = React.useState(void 0);
	useLayoutEffect2$1(() => {
		if (element) {
			const initialWidth = element.offsetWidth;
			const initialHeight = element.offsetHeight;
			setSize((previousSize) => {
				if (previousSize && previousSize.width === initialWidth && previousSize.height === initialHeight) return previousSize;
				return {
					width: initialWidth,
					height: initialHeight
				};
			});
			let lastWidth = initialWidth;
			let lastHeight = initialHeight;
			let rAF = 0;
			const resizeObserver = new ResizeObserver((entries) => {
				if (!Array.isArray(entries)) return;
				if (!entries.length) return;
				const entry = entries[0];
				window.cancelAnimationFrame(rAF);
				rAF = window.requestAnimationFrame(() => {
					let width;
					let height;
					if ("borderBoxSize" in entry) {
						const borderSizeEntry = entry["borderBoxSize"];
						const borderSize = Array.isArray(borderSizeEntry) ? borderSizeEntry[0] : borderSizeEntry;
						width = borderSize["inlineSize"];
						height = borderSize["blockSize"];
					} else {
						width = element.offsetWidth;
						height = element.offsetHeight;
					}
					if (width === lastWidth && height === lastHeight) return;
					lastWidth = width;
					lastHeight = height;
					setSize({
						width,
						height
					});
				});
			});
			resizeObserver.observe(element, { box: "border-box" });
			return () => {
				window.cancelAnimationFrame(rAF);
				resizeObserver.unobserve(element);
			};
		} else setSize(void 0);
	}, [element]);
	return size;
}
__name$12(useSize, "useSize");
// node_modules/@radix-ui/react-checkbox/dist/index.mjs
var __defProp$11 = Object.defineProperty;
var __name$11 = (target, value) => __defProp$11(target, "name", {
	value,
	configurable: true
});
var CHECKBOX_NAME = "Checkbox";
var [createCheckboxContext, createCheckboxScope] = /* @__PURE__ */ createContextScope(CHECKBOX_NAME);
var [CheckboxProviderImpl, useCheckboxContext] = createCheckboxContext(CHECKBOX_NAME);
function CheckboxProvider(props) {
	const { __scopeCheckbox, checked: checkedProp, children, defaultChecked, disabled: disabledProp, form, name, onCheckedChange, required, value = "on", internal_do_not_use_render } = props;
	const [checked, setChecked] = useControllableState({
		prop: checkedProp,
		defaultProp: defaultChecked ?? false,
		onChange: onCheckedChange,
		caller: CHECKBOX_NAME
	});
	const [initialChecked] = React.useState(checked);
	const resetChecked = checkedProp === void 0 ? defaultChecked ?? false : initialChecked;
	const [control, setControl] = React.useState(null);
	const isFieldsetDisabled = useFieldsetDisabled(control);
	const disabled = disabledProp || isFieldsetDisabled;
	const [bubbleInput, setBubbleInput] = React.useState(null);
	const [userClick, setUserClick] = React.useState(null);
	const isHydrated = useIsHydrated2();
	const context = {
		checked,
		disabled,
		setChecked,
		control,
		setControl,
		name,
		form,
		value,
		userClick,
		onUserClick: setUserClick,
		required,
		resetChecked,
		isFormControl: control ? !!form || !!control.closest("form") : !isHydrated,
		bubbleInput,
		setBubbleInput
	};
	return /* @__PURE__ */ jsx(CheckboxProviderImpl, {
		scope: __scopeCheckbox,
		...context,
		children: isFunction$1(internal_do_not_use_render) ? internal_do_not_use_render(context) : children
	});
}
__name$11(CheckboxProvider, "CheckboxProvider");
var TRIGGER_NAME$3 = "CheckboxTrigger";
var CheckboxTrigger = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$11(function CheckboxTrigger2({ __scopeCheckbox, onKeyDown, onClick, ...checkboxProps }, forwardedRef) {
	const { control, value, disabled, checked, required, form, setControl, setChecked, onUserClick, isFormControl, bubbleInput, resetChecked } = useCheckboxContext(TRIGGER_NAME$3, __scopeCheckbox);
	const composedRefs = useComposedRefs(forwardedRef, setControl);
	const handleReset = useCallbackRef$1(() => setChecked(resetChecked));
	React.useEffect(() => {
		const associatedForm = bubbleInput ? bubbleInput.form : control?.form;
		if (associatedForm) return addFormResetListener(associatedForm, handleReset);
	}, [
		bubbleInput,
		control,
		form,
		handleReset
	]);
	return /* @__PURE__ */ jsx(Primitive.button, {
		type: "button",
		role: "checkbox",
		"aria-checked": isIndeterminate$1(checked) ? "mixed" : checked,
		"aria-required": required,
		"data-state": getState$1(checked),
		"data-disabled": disabled ? "" : void 0,
		disabled,
		value,
		...checkboxProps,
		ref: composedRefs,
		onKeyDown: composeEventHandlers(onKeyDown, (event) => {
			if (event.key === "Enter") event.preventDefault();
		}),
		onClick: composeEventHandlers(onClick, (event) => {
			const hasConsumerStoppedPropagation = event.isPropagationStopped();
			onUserClick({
				requestedChecked: isIndeterminate$1(checked) ? true : !checked,
				hasConsumerStoppedPropagation
			});
			setChecked((prevChecked) => isIndeterminate$1(prevChecked) ? true : !prevChecked);
			if (bubbleInput && isFormControl) {
				if (!hasConsumerStoppedPropagation) event.stopPropagation();
			}
		})
	});
}, "CheckboxTrigger"));
var Checkbox$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$11(function Checkbox2(props, forwardedRef) {
	const { __scopeCheckbox, name, checked, defaultChecked, required, disabled, value, onCheckedChange, form, ...checkboxProps } = props;
	return /* @__PURE__ */ jsx(CheckboxProvider, {
		__scopeCheckbox,
		checked,
		defaultChecked,
		disabled,
		required,
		onCheckedChange,
		name,
		form,
		value,
		internal_do_not_use_render: ({ isFormControl }) => /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(CheckboxTrigger, {
			...checkboxProps,
			ref: forwardedRef,
			__scopeCheckbox
		}), isFormControl && /* @__PURE__ */ jsx(CheckboxBubbleInput, { __scopeCheckbox })] })
	});
}, "Checkbox"));
var INDICATOR_NAME$1 = "CheckboxIndicator";
var CheckboxIndicator = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$11(function CheckboxIndicator2(props, forwardedRef) {
	const { __scopeCheckbox, forceMount, ...indicatorProps } = props;
	const context = useCheckboxContext(INDICATOR_NAME$1, __scopeCheckbox);
	return /* @__PURE__ */ jsx(Presence, {
		present: forceMount || isIndeterminate$1(context.checked) || context.checked === true,
		children: /* @__PURE__ */ jsx(Primitive.span, {
			"data-state": getState$1(context.checked),
			"data-disabled": context.disabled ? "" : void 0,
			...indicatorProps,
			ref: forwardedRef,
			style: {
				pointerEvents: "none",
				...props.style
			}
		})
	});
}, "CheckboxIndicator"));
var BUBBLE_INPUT_NAME$1 = "CheckboxBubbleInput";
var CheckboxBubbleInput = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$11(function CheckboxBubbleInput2({ __scopeCheckbox, onClick, ...props }, forwardedRef) {
	const { control, userClick, checked, resetChecked, required, disabled, name, value, form, bubbleInput, setBubbleInput } = useCheckboxContext(BUBBLE_INPUT_NAME$1, __scopeCheckbox);
	const composedRefs = useComposedRefs(forwardedRef, setBubbleInput);
	const controlSize = useSize(control);
	const shouldStopClickPropagationRef = React.useRef(false);
	const prevCheckedRef = React.useRef(checked);
	const handledUserClickRef = React.useRef(userClick);
	const pendingUserClickRef = React.useRef(null);
	React.useEffect(() => {
		const input = bubbleInput;
		if (!input) return;
		const inputProto = getOwnerWindow(input).HTMLInputElement.prototype;
		const setChecked = Object.getOwnPropertyDescriptor(inputProto, "checked").set;
		if (!setChecked) return;
		const checkedChanged = prevCheckedRef.current !== checked;
		prevCheckedRef.current = checked;
		const isNewUserClick = userClick !== null && userClick !== handledUserClickRef.current;
		handledUserClickRef.current = userClick;
		if (isNewUserClick) {
			pendingUserClickRef.current = checkedChanged ? null : userClick;
			if (checkedChanged) {
				input.indeterminate = isIndeterminate$1(checked);
				setChecked.call(input, isIndeterminate$1(checked) ? false : checked);
			}
			input.dispatchEvent(new Event("click", { bubbles: !userClick.hasConsumerStoppedPropagation }));
		} else if (checkedChanged) {
			const pendingUserClick = pendingUserClickRef.current;
			pendingUserClickRef.current = null;
			const isPendingUserChange = pendingUserClick?.requestedChecked === checked;
			shouldStopClickPropagationRef.current = true;
			input.indeterminate = isIndeterminate$1(checked);
			setChecked.call(input, isIndeterminate$1(checked) ? false : checked);
			input.dispatchEvent(new Event("click", { bubbles: !(isPendingUserChange && pendingUserClick.hasConsumerStoppedPropagation) }));
			shouldStopClickPropagationRef.current = false;
		}
	}, [
		bubbleInput,
		checked,
		userClick
	]);
	useSyncAfterFormReset(bubbleInput, form, useCallbackRef$1(() => {
		if (bubbleInput) bubbleInput.checked = isIndeterminate$1(checked) ? false : checked;
	}));
	const defaultChecked = bubbleInput ? resetChecked : checked;
	return /* @__PURE__ */ jsx(Primitive.input, {
		type: "checkbox",
		"aria-hidden": true,
		defaultChecked: isIndeterminate$1(defaultChecked) ? false : defaultChecked,
		required,
		disabled,
		name,
		value,
		form,
		...props,
		tabIndex: -1,
		ref: composedRefs,
		onClick: composeEventHandlers(onClick, (event) => {
			if (shouldStopClickPropagationRef.current) event.stopPropagation();
		}),
		style: {
			...props.style,
			...controlSize,
			position: "absolute",
			pointerEvents: "none",
			opacity: 0,
			margin: 0,
			transform: "translateX(-100%)"
		}
	});
}, "CheckboxBubbleInput"));
function isFunction$1(value) {
	return typeof value === "function";
}
__name$11(isFunction$1, "isFunction");
function isIndeterminate$1(checked) {
	return checked === "indeterminate";
}
__name$11(isIndeterminate$1, "isIndeterminate");
function getState$1(checked) {
	return isIndeterminate$1(checked) ? "indeterminate" : checked ? "checked" : "unchecked";
}
__name$11(getState$1, "getState");
// node_modules/@floating-ui/utils/dist/floating-ui.utils.mjs
/**
* Custom positioning reference element.
* @see https://floating-ui.com/docs/virtual-elements
*/
const sides = [
	"top",
	"right",
	"bottom",
	"left"
];
const min = Math.min;
const max = Math.max;
const round = Math.round;
const floor = Math.floor;
const createCoords = (v) => ({
	x: v,
	y: v
});
const oppositeSideMap = {
	left: "right",
	right: "left",
	bottom: "top",
	top: "bottom"
};
function clamp$1(start, value, end) {
	return max(start, min(value, end));
}
function evaluate(value, param) {
	return typeof value === "function" ? value(param) : value;
}
function getSide(placement) {
	return placement.split("-")[0];
}
function getAlignment(placement) {
	return placement.split("-")[1];
}
function getOppositeAxis(axis) {
	return axis === "x" ? "y" : "x";
}
function getAxisLength(axis) {
	return axis === "y" ? "height" : "width";
}
function getSideAxis(placement) {
	const firstChar = placement[0];
	return firstChar === "t" || firstChar === "b" ? "y" : "x";
}
function getAlignmentAxis(placement) {
	return getOppositeAxis(getSideAxis(placement));
}
function getAlignmentSides(placement, rects, rtl) {
	if (rtl === void 0) rtl = false;
	const alignment = getAlignment(placement);
	const alignmentAxis = getAlignmentAxis(placement);
	const length = getAxisLength(alignmentAxis);
	let mainAlignmentSide = alignmentAxis === "x" ? alignment === (rtl ? "end" : "start") ? "right" : "left" : alignment === "start" ? "bottom" : "top";
	if (rects.reference[length] > rects.floating[length]) mainAlignmentSide = getOppositePlacement(mainAlignmentSide);
	return [mainAlignmentSide, getOppositePlacement(mainAlignmentSide)];
}
function getExpandedPlacements(placement) {
	const oppositePlacement = getOppositePlacement(placement);
	return [
		getOppositeAlignmentPlacement(placement),
		oppositePlacement,
		getOppositeAlignmentPlacement(oppositePlacement)
	];
}
function getOppositeAlignmentPlacement(placement) {
	return placement.includes("start") ? placement.replace("start", "end") : placement.replace("end", "start");
}
function getSideList(placement, isStart, rtl) {
	if (getSideAxis(placement) === "y") return isStart !== !!rtl ? ["left", "right"] : ["right", "left"];
	return isStart ? ["top", "bottom"] : ["bottom", "top"];
}
function getOppositeAxisPlacements(placement, flipAlignment, direction, rtl) {
	const alignment = getAlignment(placement);
	let list = getSideList(placement, direction === "start", rtl);
	if (alignment) {
		list = list.map((side) => side + "-" + alignment);
		if (flipAlignment) list = list.concat(list.map(getOppositeAlignmentPlacement));
	}
	return list;
}
function getOppositePlacement(placement) {
	const side = getSide(placement);
	return oppositeSideMap[side] + placement.slice(side.length);
}
function expandPaddingObject(padding) {
	var _padding$top, _padding$right, _padding$bottom, _padding$left;
	return {
		top: (_padding$top = padding.top) != null ? _padding$top : 0,
		right: (_padding$right = padding.right) != null ? _padding$right : 0,
		bottom: (_padding$bottom = padding.bottom) != null ? _padding$bottom : 0,
		left: (_padding$left = padding.left) != null ? _padding$left : 0
	};
}
function getPaddingObject(padding) {
	return typeof padding !== "number" ? expandPaddingObject(padding) : {
		top: padding,
		right: padding,
		bottom: padding,
		left: padding
	};
}
function rectToClientRect(rect) {
	const { x, y, width, height } = rect;
	return {
		width,
		height,
		top: y,
		left: x,
		right: x + width,
		bottom: y + height,
		x,
		y
	};
}
// node_modules/@floating-ui/core/dist/floating-ui.core.mjs
function computeCoordsFromPlacement(_ref, placement, rtl) {
	let { reference, floating } = _ref;
	const sideAxis = getSideAxis(placement);
	const alignmentAxis = getAlignmentAxis(placement);
	const sideLength = getAxisLength(sideAxis);
	const alignLength = getAxisLength(alignmentAxis);
	const side = getSide(placement);
	const alignment = getAlignment(placement);
	const commonAlign = reference[alignLength] / 2 - floating[alignLength] / 2;
	return {
		[sideAxis]: side === "top" || side === "left" ? reference[sideAxis] - floating[sideLength] : reference[sideAxis] + reference[sideLength],
		[alignmentAxis]: reference[alignmentAxis] + reference[alignLength] / 2 - floating[alignLength] / 2 + (alignment ? commonAlign * (alignment === "end" ? 1 : -1) * (rtl && sideAxis === "y" ? -1 : 1) : 0)
	};
}
/**
* Resolves with an object of overflow side offsets that determine how much the
* element is overflowing a given clipping boundary on each side.
* - positive = overflowing the boundary by that number of pixels
* - negative = how many pixels left before it will overflow
* - 0 = lies flush with the boundary
* @see https://floating-ui.com/docs/detectOverflow
*/
async function detectOverflow(state, options) {
	var _await$platform$isEle;
	if (options === void 0) options = {};
	const { x, y, platform, rects, elements, strategy } = state;
	const { boundary = "clippingAncestors", rootBoundary = "viewport", elementContext = "floating", altBoundary = false, padding = 0 } = evaluate(options, state);
	const paddingObject = getPaddingObject(padding);
	const element = elements[altBoundary ? elementContext === "floating" ? "reference" : "floating" : elementContext];
	const clippingClientRect = rectToClientRect(await platform.getClippingRect({
		element: ((_await$platform$isEle = await (platform.isElement == null ? void 0 : platform.isElement(element))) != null ? _await$platform$isEle : true) ? element : element.contextElement || await (platform.getDocumentElement == null ? void 0 : platform.getDocumentElement(elements.floating)),
		boundary,
		rootBoundary,
		strategy
	}));
	const rect = elementContext === "floating" ? {
		x,
		y,
		width: rects.floating.width,
		height: rects.floating.height
	} : rects.reference;
	const offsetParent = await (platform.getOffsetParent == null ? void 0 : platform.getOffsetParent(elements.floating));
	const elementClientRect = rectToClientRect(platform.convertOffsetParentRelativeRectToViewportRelativeRect ? await platform.convertOffsetParentRelativeRectToViewportRelativeRect({
		elements,
		rect,
		offsetParent,
		strategy
	}) : rect);
	const scaleX = rect.width ? elementClientRect.width / rect.width : 0;
	const scaleY = rect.height ? elementClientRect.height / rect.height : 0;
	const offsetScale = await (platform.isElement == null ? void 0 : platform.isElement(offsetParent)) && await (platform.getScale == null ? void 0 : platform.getScale(offsetParent)) || {
		x: scaleX || scaleY || 1,
		y: scaleY || scaleX || 1
	};
	return {
		top: (clippingClientRect.top - elementClientRect.top + paddingObject.top) / offsetScale.y,
		bottom: (elementClientRect.bottom - clippingClientRect.bottom + paddingObject.bottom) / offsetScale.y,
		left: (clippingClientRect.left - elementClientRect.left + paddingObject.left) / offsetScale.x,
		right: (elementClientRect.right - clippingClientRect.right + paddingObject.right) / offsetScale.x
	};
}
const MAX_RESET_COUNT = 50;
/**
* Computes the `x` and `y` coordinates that will place the floating element
* next to a given reference element.
*
* This export does not have any `platform` interface logic. You will need to
* write one for the platform you are using Floating UI with.
*/
const computePosition$1 = async (reference, floating, config) => {
	const { placement = "bottom", strategy = "absolute", middleware = [], platform } = config;
	const platformWithDetectOverflow = platform.detectOverflow ? platform : {
		...platform,
		detectOverflow
	};
	const rtl = await (platform.isRTL == null ? void 0 : platform.isRTL(floating));
	let rects = await platform.getElementRects({
		reference,
		floating,
		strategy
	});
	let { x, y } = computeCoordsFromPlacement(rects, placement, rtl);
	let statefulPlacement = placement;
	let resetCount = 0;
	const middlewareData = {};
	for (let i = 0; i < middleware.length; i++) {
		const currentMiddleware = middleware[i];
		if (!currentMiddleware) continue;
		const { name, fn } = currentMiddleware;
		const { x: nextX, y: nextY, data, reset } = await fn({
			x,
			y,
			initialPlacement: placement,
			placement: statefulPlacement,
			strategy,
			middlewareData,
			rects,
			platform: platformWithDetectOverflow,
			elements: {
				reference,
				floating
			}
		});
		x = nextX != null ? nextX : x;
		y = nextY != null ? nextY : y;
		middlewareData[name] = {
			...middlewareData[name],
			...data
		};
		if (reset && resetCount < MAX_RESET_COUNT) {
			resetCount++;
			if (typeof reset === "object") {
				if (reset.placement) statefulPlacement = reset.placement;
				if (reset.rects) rects = reset.rects === true ? await platform.getElementRects({
					reference,
					floating,
					strategy
				}) : reset.rects;
				({x, y} = computeCoordsFromPlacement(rects, statefulPlacement, rtl));
			}
			i = -1;
		}
	}
	return {
		x,
		y,
		placement: statefulPlacement,
		strategy,
		middlewareData
	};
};
/**
* Provides data to position an inner element of the floating element so that it
* appears centered to the reference element.
* @see https://floating-ui.com/docs/arrow
*/
const arrow$3 = (options) => ({
	name: "arrow",
	options,
	async fn(state) {
		const { placement, rects, platform, elements, middlewareData } = state;
		const { element, padding = 0 } = evaluate(options, state) || {};
		if (element == null) return {};
		const paddingObject = getPaddingObject(padding);
		const axis = getAlignmentAxis(placement);
		const length = getAxisLength(axis);
		const arrowDimensions = await platform.getDimensions(element);
		const isYAxis = axis === "y";
		const minProp = isYAxis ? "top" : "left";
		const maxProp = isYAxis ? "bottom" : "right";
		const clientProp = isYAxis ? "clientHeight" : "clientWidth";
		const endDiff = rects.reference[length] + rects.reference[axis] - state[axis] - rects.floating[length];
		const startDiff = state[axis] - rects.reference[axis];
		const arrowOffsetParent = await (platform.getOffsetParent == null ? void 0 : platform.getOffsetParent(element));
		let clientSize = arrowOffsetParent ? arrowOffsetParent[clientProp] : 0;
		if (!clientSize || !await (platform.isElement == null ? void 0 : platform.isElement(arrowOffsetParent))) clientSize = elements.floating[clientProp] || rects.floating[length];
		const centerToReference = endDiff / 2 - startDiff / 2;
		const largestPossiblePadding = clientSize / 2 - arrowDimensions[length] / 2 - 1;
		const minPadding = min(paddingObject[minProp], largestPossiblePadding);
		const maxPadding = min(paddingObject[maxProp], largestPossiblePadding);
		const max = clientSize - arrowDimensions[length] - maxPadding;
		const center = clientSize / 2 - arrowDimensions[length] / 2 + centerToReference;
		const offset = clamp$1(minPadding, center, max);
		const shouldAddOffset = !middlewareData.arrow && getAlignment(placement) != null && center !== offset && rects.reference[length] / 2 - (center < minPadding ? minPadding : maxPadding) - arrowDimensions[length] / 2 < 0;
		const alignmentOffset = shouldAddOffset ? center < minPadding ? center - minPadding : center - max : 0;
		return {
			[axis]: state[axis] + alignmentOffset,
			data: {
				[axis]: offset,
				centerOffset: center - offset - alignmentOffset,
				...shouldAddOffset && { alignmentOffset }
			},
			reset: shouldAddOffset
		};
	}
});
/**
* Optimizes the visibility of the floating element by flipping the `placement`
* in order to keep it in view when the preferred placement(s) will overflow the
* clipping boundary. Alternative to `autoPlacement`.
* @see https://floating-ui.com/docs/flip
*/
const flip$1 = function(options) {
	if (options === void 0) options = {};
	return {
		name: "flip",
		options,
		async fn(state) {
			var _middlewareData$arrow, _middlewareData$flip;
			const { placement, middlewareData, rects, initialPlacement, platform, elements } = state;
			const { mainAxis: checkMainAxis = true, crossAxis: checkCrossAxis = true, fallbackPlacements: specifiedFallbackPlacements, fallbackStrategy = "bestFit", fallbackAxisSideDirection = "none", flipAlignment = true, ...detectOverflowOptions } = evaluate(options, state);
			if ((_middlewareData$arrow = middlewareData.arrow) != null && _middlewareData$arrow.alignmentOffset) return {};
			const side = getSide(placement);
			const initialSideAxis = getSideAxis(initialPlacement);
			const isBasePlacement = getSide(initialPlacement) === initialPlacement;
			const rtl = await (platform.isRTL == null ? void 0 : platform.isRTL(elements.floating));
			const fallbackPlacements = specifiedFallbackPlacements || (isBasePlacement || !flipAlignment ? [getOppositePlacement(initialPlacement)] : getExpandedPlacements(initialPlacement));
			const hasFallbackAxisSideDirection = fallbackAxisSideDirection !== "none";
			if (!specifiedFallbackPlacements && hasFallbackAxisSideDirection) fallbackPlacements.push(...getOppositeAxisPlacements(initialPlacement, flipAlignment, fallbackAxisSideDirection, rtl));
			const placements = [initialPlacement, ...fallbackPlacements];
			const overflow = await platform.detectOverflow(state, detectOverflowOptions);
			const overflows = [];
			let overflowsData = ((_middlewareData$flip = middlewareData.flip) == null ? void 0 : _middlewareData$flip.overflows) || [];
			if (checkMainAxis) overflows.push(overflow[side]);
			if (checkCrossAxis) {
				const sides = getAlignmentSides(placement, rects, rtl);
				overflows.push(overflow[sides[0]], overflow[sides[1]]);
			}
			overflowsData = [...overflowsData, {
				placement,
				overflows
			}];
			if (!overflows.every((side) => side <= 0)) {
				var _middlewareData$flip2, _overflowsData$filter;
				const nextIndex = (((_middlewareData$flip2 = middlewareData.flip) == null ? void 0 : _middlewareData$flip2.index) || 0) + 1;
				const nextPlacement = placements[nextIndex];
				if (nextPlacement) {
					if (!(checkCrossAxis === "alignment" ? initialSideAxis !== getSideAxis(nextPlacement) : false) || overflowsData.every((d) => getSideAxis(d.placement) === initialSideAxis ? d.overflows[0] > 0 : true)) return {
						data: {
							index: nextIndex,
							overflows: overflowsData
						},
						reset: { placement: nextPlacement }
					};
				}
				let resetPlacement = (_overflowsData$filter = overflowsData.filter((d) => d.overflows[0] <= 0).sort((a, b) => a.overflows[1] - b.overflows[1])[0]) == null ? void 0 : _overflowsData$filter.placement;
				if (!resetPlacement) {
					if (fallbackStrategy === "bestFit") {
						var _overflowsData$filter2;
						resetPlacement = (_overflowsData$filter2 = overflowsData.filter((d) => {
							const currentSideAxis = getSideAxis(d.placement);
							return !hasFallbackAxisSideDirection || currentSideAxis === initialSideAxis || currentSideAxis === "y";
						}).map((d) => [d.placement, d.overflows.reduce((acc, overflow) => acc + (overflow > 0 ? overflow : 0), 0)]).sort((a, b) => a[1] - b[1])[0]) == null ? void 0 : _overflowsData$filter2[0];
					} else if (fallbackStrategy === "initialPlacement") resetPlacement = initialPlacement;
				}
				if (placement !== resetPlacement) return { reset: { placement: resetPlacement } };
			}
			return {};
		}
	};
};
function getSideOffsets(overflow, rect) {
	return {
		top: overflow.top - rect.height,
		right: overflow.right - rect.width,
		bottom: overflow.bottom - rect.height,
		left: overflow.left - rect.width
	};
}
function isAnySideFullyClipped(overflow) {
	return sides.some((side) => overflow[side] >= 0);
}
/**
* Provides data to hide the floating element in applicable situations, such as
* when it is not in the same clipping context as the reference element.
* @see https://floating-ui.com/docs/hide
*/
const hide$1 = function(options) {
	if (options === void 0) options = {};
	return {
		name: "hide",
		options,
		async fn(state) {
			const { rects, platform } = state;
			const { strategy = "referenceHidden", ...detectOverflowOptions } = evaluate(options, state);
			const escaped = strategy === "escaped";
			const offsets = getSideOffsets(await platform.detectOverflow(state, {
				...detectOverflowOptions,
				...escaped ? { altBoundary: true } : { elementContext: "reference" }
			}), escaped ? rects.floating : rects.reference);
			return { data: {
				[strategy + "Offsets"]: offsets,
				[strategy]: isAnySideFullyClipped(offsets)
			} };
		}
	};
};
const originSides = /*#__PURE__*/ new Set(["left", "top"]);
async function convertValueToCoords(state, options) {
	const { placement, platform, elements } = state;
	const rtl = await (platform.isRTL == null ? void 0 : platform.isRTL(elements.floating));
	const side = getSide(placement);
	const alignment = getAlignment(placement);
	const isVertical = getSideAxis(placement) === "y";
	const mainAxisMulti = originSides.has(side) ? -1 : 1;
	const crossAxisMulti = rtl && isVertical ? -1 : 1;
	const rawValue = evaluate(options, state);
	let mainAxis;
	let crossAxis = 0;
	let alignmentAxis;
	if (typeof rawValue === "number") mainAxis = rawValue;
	else {
		mainAxis = rawValue.mainAxis || 0;
		crossAxis = rawValue.crossAxis || 0;
		alignmentAxis = rawValue.alignmentAxis;
	}
	if (alignment && typeof alignmentAxis === "number") crossAxis = alignment === "end" ? alignmentAxis * -1 : alignmentAxis;
	return isVertical ? {
		x: crossAxis * crossAxisMulti,
		y: mainAxis * mainAxisMulti
	} : {
		x: mainAxis * mainAxisMulti,
		y: crossAxis * crossAxisMulti
	};
}
/**
* Modifies the placement by translating the floating element along the
* specified axes.
* A number (shorthand for `mainAxis` or distance), or an axes configuration
* object may be passed.
* @see https://floating-ui.com/docs/offset
*/
const offset$1 = function(options) {
	if (options === void 0) options = 0;
	return {
		name: "offset",
		options,
		async fn(state) {
			var _middlewareData$offse, _middlewareData$arrow;
			const { x, y, placement, middlewareData } = state;
			const diffCoords = await convertValueToCoords(state, options);
			if (placement === ((_middlewareData$offse = middlewareData.offset) == null ? void 0 : _middlewareData$offse.placement) && (_middlewareData$arrow = middlewareData.arrow) != null && _middlewareData$arrow.alignmentOffset) return {};
			return {
				x: x + diffCoords.x,
				y: y + diffCoords.y,
				data: {
					...diffCoords,
					placement
				}
			};
		}
	};
};
/**
* Optimizes the visibility of the floating element by shifting it in order to
* keep it in view when it will overflow the clipping boundary.
* @see https://floating-ui.com/docs/shift
*/
const shift$1 = function(options) {
	if (options === void 0) options = {};
	return {
		name: "shift",
		options,
		async fn(state) {
			const { x, y, placement, platform } = state;
			const { mainAxis: checkMainAxis = true, crossAxis: checkCrossAxis = false, limiter = { fn: (_ref) => {
				let { x, y } = _ref;
				return {
					x,
					y
				};
			} }, ...detectOverflowOptions } = evaluate(options, state);
			const overflow = await platform.detectOverflow(state, detectOverflowOptions);
			const crossAxis = getSideAxis(placement);
			const mainAxis = getOppositeAxis(crossAxis);
			let mainAxisCoord = state[mainAxis];
			let crossAxisCoord = state[crossAxis];
			const clampCoord = (axis, coord) => clamp$1(coord + overflow[axis === "y" ? "top" : "left"], coord, coord - overflow[axis === "y" ? "bottom" : "right"]);
			if (checkMainAxis) mainAxisCoord = clampCoord(mainAxis, mainAxisCoord);
			if (checkCrossAxis) crossAxisCoord = clampCoord(crossAxis, crossAxisCoord);
			const limitedCoords = limiter.fn({
				...state,
				[mainAxis]: mainAxisCoord,
				[crossAxis]: crossAxisCoord
			});
			return {
				...limitedCoords,
				data: {
					x: limitedCoords.x - x,
					y: limitedCoords.y - y,
					enabled: {
						[mainAxis]: checkMainAxis,
						[crossAxis]: checkCrossAxis
					}
				}
			};
		}
	};
};
/**
* Built-in `limiter` that will stop `shift()` at a certain point.
*/
const limitShift$1 = function(options) {
	if (options === void 0) options = {};
	return {
		options,
		fn(state) {
			const { placement, rects, middlewareData } = state;
			const { offset = 0, mainAxis: checkMainAxis = true, crossAxis: checkCrossAxis = true } = evaluate(options, state);
			const crossAxis = getSideAxis(placement);
			const mainAxis = getOppositeAxis(crossAxis);
			let mainAxisCoord = state[mainAxis];
			let crossAxisCoord = state[crossAxis];
			const rawOffset = evaluate(offset, state);
			const { mainAxis: mainAxisOffset = 0, crossAxis: crossAxisOffset = 0 } = typeof rawOffset === "number" ? { mainAxis: rawOffset } : rawOffset;
			if (checkMainAxis) {
				const len = mainAxis === "y" ? "height" : "width";
				const limitMin = rects.reference[mainAxis] - rects.floating[len] + mainAxisOffset;
				const limitMax = rects.reference[mainAxis] + rects.reference[len] - mainAxisOffset;
				if (mainAxisCoord < limitMin) mainAxisCoord = limitMin;
				else if (mainAxisCoord > limitMax) mainAxisCoord = limitMax;
			}
			if (checkCrossAxis) {
				var _middlewareData$offse;
				const len = mainAxis === "y" ? "width" : "height";
				const isOriginSide = originSides.has(getSide(placement));
				const offsetData = ((_middlewareData$offse = middlewareData.offset) == null ? void 0 : _middlewareData$offse[crossAxis]) || 0;
				const limitMin = rects.reference[crossAxis] - rects.floating[len] + (isOriginSide ? offsetData : crossAxisOffset);
				const limitMax = rects.reference[crossAxis] + rects.reference[len] + (isOriginSide ? -crossAxisOffset : offsetData);
				if (crossAxisCoord < limitMin) crossAxisCoord = limitMin;
				else if (crossAxisCoord > limitMax) crossAxisCoord = limitMax;
			}
			return {
				[mainAxis]: mainAxisCoord,
				[crossAxis]: crossAxisCoord
			};
		}
	};
};
/**
* Provides data that allows you to change the size of the floating element —
* for instance, prevent it from overflowing the clipping boundary or match the
* width of the reference element.
* @see https://floating-ui.com/docs/size
*/
const size$1 = function(options) {
	if (options === void 0) options = {};
	return {
		name: "size",
		options,
		async fn(state) {
			const { placement, rects, platform, elements } = state;
			const { apply = () => {}, ...detectOverflowOptions } = evaluate(options, state);
			const overflow = await platform.detectOverflow(state, detectOverflowOptions);
			const side = getSide(placement);
			const alignment = getAlignment(placement);
			const isYAxis = getSideAxis(placement) === "y";
			const { width, height } = rects.floating;
			let heightSide;
			let widthSide;
			if (isYAxis) {
				heightSide = side;
				widthSide = alignment === (await (platform.isRTL == null ? void 0 : platform.isRTL(elements.floating)) ? "start" : "end") ? "left" : "right";
			} else {
				widthSide = side;
				heightSide = alignment === "end" ? "top" : "bottom";
			}
			const maximumClippingHeight = height - overflow.top - overflow.bottom;
			const maximumClippingWidth = width - overflow.left - overflow.right;
			const overflowAvailableHeight = min(height - overflow[heightSide], maximumClippingHeight);
			const overflowAvailableWidth = min(width - overflow[widthSide], maximumClippingWidth);
			const shiftData = state.middlewareData.shift;
			const noShift = !shiftData;
			let availableHeight = overflowAvailableHeight;
			let availableWidth = overflowAvailableWidth;
			if (shiftData != null && shiftData.enabled.x) availableWidth = maximumClippingWidth;
			if (shiftData != null && shiftData.enabled.y) availableHeight = maximumClippingHeight;
			if (noShift && !alignment) {
				if (isYAxis) availableWidth = width - 2 * max(overflow.left, overflow.right);
				else availableHeight = height - 2 * max(overflow.top, overflow.bottom);
			}
			await apply({
				...state,
				availableWidth,
				availableHeight
			});
			const nextDimensions = await platform.getDimensions(elements.floating);
			if (width !== nextDimensions.width || height !== nextDimensions.height) return { reset: { rects: true } };
			return {};
		}
	};
};
// node_modules/@floating-ui/utils/dist/floating-ui.utils.dom.mjs
function hasWindow() {
	return typeof window !== "undefined";
}
function getNodeName(node) {
	if (isNode(node)) return (node.nodeName || "").toLowerCase();
	return "#document";
}
function getWindow(node) {
	var _node$ownerDocument;
	return (node == null || (_node$ownerDocument = node.ownerDocument) == null ? void 0 : _node$ownerDocument.defaultView) || window;
}
function getDocumentElement(node) {
	var _ref;
	return (_ref = (isNode(node) ? node.ownerDocument : node.document) || window.document) == null ? void 0 : _ref.documentElement;
}
function isNode(value) {
	if (!hasWindow()) return false;
	return value instanceof Node || value instanceof getWindow(value).Node;
}
function isElement(value) {
	if (!hasWindow()) return false;
	return value instanceof Element || value instanceof getWindow(value).Element;
}
function isHTMLElement(value) {
	if (!hasWindow()) return false;
	return value instanceof HTMLElement || value instanceof getWindow(value).HTMLElement;
}
function isShadowRoot(value) {
	if (!hasWindow() || typeof ShadowRoot === "undefined") return false;
	return value instanceof ShadowRoot || value instanceof getWindow(value).ShadowRoot;
}
function isOverflowElement(element) {
	const { overflow, overflowX, overflowY, display } = getComputedStyle(element);
	return /auto|scroll|overlay|hidden|clip/.test(overflow + overflowY + overflowX) && display !== "inline" && display !== "contents";
}
function isTableElement(element) {
	return /^(table|td|th)$/.test(getNodeName(element));
}
const topLayerSelectors = [":popover-open", ":modal"];
function isTopLayer(element) {
	if (typeof element.matches !== "function") return false;
	for (let i = 0; i < topLayerSelectors.length;) try {
		if (element.matches(topLayerSelectors[i])) return true;
		i++;
	} catch (_e) {
		topLayerSelectors.splice(i, 1);
	}
	return false;
}
const willChangeRe = /transform|translate|scale|rotate|perspective|filter/;
const containRe = /paint|layout|strict|content/;
const isNotNone = (value) => !!value && value !== "none";
let isWebKitValue;
function isContainingBlock(elementOrCss) {
	const css = isElement(elementOrCss) ? getComputedStyle(elementOrCss) : elementOrCss;
	return isNotNone(css.transform) || isNotNone(css.translate) || isNotNone(css.scale) || isNotNone(css.rotate) || isNotNone(css.perspective) || !isWebKit() && (isNotNone(css.backdropFilter) || isNotNone(css.filter)) || willChangeRe.test(css.willChange || "") || containRe.test(css.contain || "");
}
function getContainingBlock(element) {
	let currentNode = getParentNode(element);
	while (isHTMLElement(currentNode) && !isLastTraversableNode(currentNode)) {
		if (isContainingBlock(currentNode)) return currentNode;
		else if (isTopLayer(currentNode)) return null;
		currentNode = getParentNode(currentNode);
	}
	return null;
}
function isWebKit() {
	if (isWebKitValue == null) isWebKitValue = typeof CSS !== "undefined" && CSS.supports && CSS.supports("-webkit-backdrop-filter", "none");
	return isWebKitValue;
}
function isLastTraversableNode(node) {
	return /^(html|body|#document)$/.test(getNodeName(node));
}
function getComputedStyle(element) {
	return getWindow(element).getComputedStyle(element);
}
function getNodeScroll(element) {
	if (isElement(element)) return {
		scrollLeft: element.scrollLeft,
		scrollTop: element.scrollTop
	};
	return {
		scrollLeft: element.scrollX,
		scrollTop: element.scrollY
	};
}
function getParentNode(node) {
	if (getNodeName(node) === "html") return node;
	const result = node.assignedSlot || node.parentNode || isShadowRoot(node) && node.host || getDocumentElement(node);
	return isShadowRoot(result) ? result.host : result;
}
function getNearestOverflowAncestor(node) {
	const parentNode = getParentNode(node);
	if (isLastTraversableNode(parentNode)) return (node.ownerDocument || node).body || getDocumentElement(node);
	if (isHTMLElement(parentNode) && isOverflowElement(parentNode)) return parentNode;
	return getNearestOverflowAncestor(parentNode);
}
function getOverflowAncestors(node, list, traverseIframes) {
	var _node$ownerDocument2;
	if (list === void 0) list = [];
	if (traverseIframes === void 0) traverseIframes = true;
	const scrollableAncestor = getNearestOverflowAncestor(node);
	const isBody = scrollableAncestor === ((_node$ownerDocument2 = node.ownerDocument) == null ? void 0 : _node$ownerDocument2.body) || scrollableAncestor === getDocumentElement(node);
	const win = getWindow(scrollableAncestor);
	if (isBody) {
		const frameElement = getFrameElement(win);
		return list.concat(win, win.visualViewport || [], scrollableAncestor && isOverflowElement(scrollableAncestor) ? scrollableAncestor : [], frameElement && traverseIframes ? getOverflowAncestors(frameElement) : []);
	} else return list.concat(scrollableAncestor, getOverflowAncestors(scrollableAncestor, [], traverseIframes));
}
function getFrameElement(win) {
	return win.parent && Object.getPrototypeOf(win.parent) ? win.frameElement : null;
}
// node_modules/@floating-ui/dom/dist/floating-ui.dom.mjs
function getCssDimensions(element) {
	const css = getComputedStyle(element);
	let width = parseFloat(css.width) || 0;
	let height = parseFloat(css.height) || 0;
	const hasOffset = isHTMLElement(element);
	const offsetWidth = hasOffset ? element.offsetWidth : width;
	const offsetHeight = hasOffset ? element.offsetHeight : height;
	const shouldFallback = round(width) !== offsetWidth || round(height) !== offsetHeight;
	if (shouldFallback) {
		width = offsetWidth;
		height = offsetHeight;
	}
	return {
		width,
		height,
		$: shouldFallback
	};
}
function unwrapElement(element) {
	return !isElement(element) ? element.contextElement : element;
}
function getScale(element) {
	const domElement = unwrapElement(element);
	if (!isHTMLElement(domElement)) return createCoords(1);
	const rect = domElement.getBoundingClientRect();
	const { width, height, $ } = getCssDimensions(domElement);
	const x = ($ ? round(rect.width) : rect.width) / width;
	const y = ($ ? round(rect.height) : rect.height) / height;
	return {
		x: x && Number.isFinite(x) ? x : 1,
		y: y && Number.isFinite(y) ? y : 1
	};
}
const noOffsets = /*#__PURE__*/ createCoords(0);
function getVisualOffsets(element) {
	const win = getWindow(element);
	if (!isWebKit() || !win.visualViewport) return noOffsets;
	return {
		x: win.visualViewport.offsetLeft,
		y: win.visualViewport.offsetTop
	};
}
function shouldAddVisualOffsets(element, isFixed, floatingOffsetParent) {
	if (isFixed === void 0) isFixed = false;
	return !!floatingOffsetParent && isFixed && floatingOffsetParent === getWindow(element);
}
function getBoundingClientRect(element, includeScale, isFixedStrategy, offsetParent) {
	if (includeScale === void 0) includeScale = false;
	if (isFixedStrategy === void 0) isFixedStrategy = false;
	const clientRect = element.getBoundingClientRect();
	const domElement = unwrapElement(element);
	const scale = includeScale && (!offsetParent || isElement(offsetParent)) ? getScale(offsetParent || element) : createCoords(1);
	const visualOffsets = shouldAddVisualOffsets(domElement, isFixedStrategy, offsetParent) ? getVisualOffsets(domElement) : createCoords(0);
	let x = (clientRect.left + visualOffsets.x) / scale.x;
	let y = (clientRect.top + visualOffsets.y) / scale.y;
	let width = clientRect.width / scale.x;
	let height = clientRect.height / scale.y;
	if (domElement && offsetParent) {
		const win = getWindow(domElement);
		const offsetWin = isElement(offsetParent) ? getWindow(offsetParent) : offsetParent;
		let currentWin = win;
		let currentIFrame = getFrameElement(currentWin);
		while (currentIFrame && offsetWin !== currentWin) {
			const iframeScale = getScale(currentIFrame);
			const iframeRect = currentIFrame.getBoundingClientRect();
			const css = getComputedStyle(currentIFrame);
			const left = iframeRect.left + (currentIFrame.clientLeft + parseFloat(css.paddingLeft)) * iframeScale.x;
			const top = iframeRect.top + (currentIFrame.clientTop + parseFloat(css.paddingTop)) * iframeScale.y;
			x *= iframeScale.x;
			y *= iframeScale.y;
			width *= iframeScale.x;
			height *= iframeScale.y;
			x += left;
			y += top;
			currentWin = getWindow(currentIFrame);
			currentIFrame = getFrameElement(currentWin);
		}
	}
	return rectToClientRect({
		width,
		height,
		x,
		y
	});
}
function getCurrentCSSZoom(element) {
	return element.currentCSSZoom || 1;
}
function getWindowScrollBarX(html, rect) {
	if (rect === void 0) rect = html.getBoundingClientRect();
	return rect.left + html.scrollLeft;
}
function getHTMLOffset(documentElement, scroll) {
	const htmlRect = documentElement.getBoundingClientRect();
	return {
		x: htmlRect.left + scroll.scrollLeft - getWindowScrollBarX(documentElement, htmlRect),
		y: htmlRect.top + scroll.scrollTop
	};
}
function convertOffsetParentRelativeRectToViewportRelativeRect(_ref) {
	let { elements, rect, offsetParent, strategy } = _ref;
	const isFixed = strategy === "fixed";
	const documentElement = getDocumentElement(offsetParent);
	if (offsetParent === documentElement) return rect;
	let scroll = {
		scrollLeft: 0,
		scrollTop: 0
	};
	let scale = createCoords(1);
	let offsetX = 0;
	let offsetY = 0;
	const isOffsetParentAnHTMLElement = isHTMLElement(offsetParent);
	if (isOffsetParentAnHTMLElement || !isFixed) {
		if (getNodeName(offsetParent) !== "body" || isOverflowElement(documentElement)) scroll = getNodeScroll(offsetParent);
		if (isOffsetParentAnHTMLElement) {
			const offsetRect = getBoundingClientRect(offsetParent);
			scale = getScale(offsetParent);
			offsetX = offsetRect.x + offsetParent.clientLeft * scale.x;
			offsetY = offsetRect.y + offsetParent.clientTop * scale.y;
		}
	}
	const htmlOffset = !isOffsetParentAnHTMLElement && !isFixed ? getHTMLOffset(documentElement, scroll) : createCoords(0);
	if (!isElement(offsetParent) && elements) scale = createCoords(getCurrentCSSZoom(elements.floating));
	return {
		width: rect.width * scale.x,
		height: rect.height * scale.y,
		x: rect.x * scale.x - scroll.scrollLeft * (isOffsetParentAnHTMLElement ? scale.x : 1) + offsetX + htmlOffset.x,
		y: rect.y * scale.y - scroll.scrollTop * (isOffsetParentAnHTMLElement ? scale.y : 1) + offsetY + htmlOffset.y
	};
}
function getClientRects(element) {
	return element.getClientRects ? Array.from(element.getClientRects()) : [];
}
function getDocumentRect(html) {
	const scroll = getNodeScroll(html);
	const body = html.ownerDocument.body || html;
	const width = max(html.scrollWidth, html.clientWidth, body.scrollWidth, body.clientWidth);
	const height = max(html.scrollHeight, html.clientHeight, body.scrollHeight, body.clientHeight);
	let x = -scroll.scrollLeft + getWindowScrollBarX(html);
	const y = -scroll.scrollTop;
	if (getComputedStyle(body).direction === "rtl") x += max(html.clientWidth, body.clientWidth) - width;
	return {
		width,
		height,
		x,
		y
	};
}
const SCROLLBAR_MAX = 25;
function getViewportRect(element, strategy, rootBoundary) {
	if (rootBoundary === void 0) rootBoundary = "viewport";
	const isLayoutViewport = rootBoundary === "layoutViewport";
	const win = getWindow(element);
	const html = getDocumentElement(element);
	const visualViewport = win.visualViewport;
	let width = html.clientWidth;
	let height = html.clientHeight;
	let x = 0;
	let y = 0;
	if (visualViewport) {
		const layoutRelativeClientCoords = !isWebKit() || strategy === "fixed";
		if (isLayoutViewport) {
			if (!layoutRelativeClientCoords) {
				x = -visualViewport.offsetLeft;
				y = -visualViewport.offsetTop;
			}
		} else {
			width = visualViewport.width;
			height = visualViewport.height;
			if (layoutRelativeClientCoords) {
				x = visualViewport.offsetLeft;
				y = visualViewport.offsetTop;
			}
		}
	}
	const windowScrollbarX = getWindowScrollBarX(html, html.getBoundingClientRect());
	const reservedWidth = win.document.compatMode === "BackCompat" ? width - html.clientWidth : html.clientWidth - html.offsetWidth * getCurrentCSSZoom(html);
	if (windowScrollbarX <= 0 && reservedWidth > 0 && reservedWidth / getCurrentCSSZoom(html.ownerDocument.body || html) <= SCROLLBAR_MAX) {
		const scrollbarGutter = getComputedStyle(html).scrollbarGutter;
		if (scrollbarGutter && scrollbarGutter !== "auto") width -= reservedWidth;
	}
	return {
		width,
		height,
		x,
		y
	};
}
function getInnerBoundingClientRect(element, strategy) {
	const clientRect = getBoundingClientRect(element, true, strategy === "fixed");
	const top = clientRect.top + element.clientTop;
	const left = clientRect.left + element.clientLeft;
	const scale = getScale(element);
	return {
		width: element.clientWidth * scale.x,
		height: element.clientHeight * scale.y,
		x: left * scale.x,
		y: top * scale.y
	};
}
function getClientRectFromClippingAncestor(element, clippingAncestor, strategy) {
	let rect;
	if (clippingAncestor === "viewport" || clippingAncestor === "layoutViewport") rect = getViewportRect(element, strategy, clippingAncestor);
	else if (clippingAncestor === "document") rect = getDocumentRect(getDocumentElement(element));
	else if (isElement(clippingAncestor)) rect = getInnerBoundingClientRect(clippingAncestor, strategy);
	else {
		const visualOffsets = getVisualOffsets(element);
		rect = {
			x: clippingAncestor.x - visualOffsets.x,
			y: clippingAncestor.y - visualOffsets.y,
			width: clippingAncestor.width,
			height: clippingAncestor.height
		};
	}
	return rectToClientRect(rect);
}
function getClippingElementAncestors(element, cache) {
	const cachedResult = cache.get(element);
	if (cachedResult) return cachedResult;
	let result = getOverflowAncestors(element, [], false).filter((el) => isElement(el) && !isLastTraversableNode(el));
	let lastKeptComputedStyle = null;
	const elementIsFixed = getComputedStyle(element).position === "fixed";
	let currentNode = elementIsFixed ? getParentNode(element) : element;
	while (isElement(currentNode) && !isLastTraversableNode(currentNode)) {
		const computedStyle = getComputedStyle(currentNode);
		const currentNodeIsContaining = isContainingBlock(currentNode);
		const lastPosition = lastKeptComputedStyle ? lastKeptComputedStyle.position : elementIsFixed ? "fixed" : "";
		if (!currentNodeIsContaining && (lastPosition === "fixed" || lastPosition === "absolute" && computedStyle.position === "static")) result = result.filter((ancestor) => ancestor !== currentNode);
		else lastKeptComputedStyle = computedStyle;
		if (isTopLayer(currentNode)) {
			const externalAncestors = getOverflowAncestors(currentNode, [], false);
			result = result.filter((ancestor) => !externalAncestors.includes(ancestor));
			break;
		}
		currentNode = getParentNode(currentNode);
	}
	cache.set(element, result);
	return result;
}
function getClippingRect(_ref) {
	let { element, boundary, rootBoundary, strategy } = _ref;
	const clippingAncestors = [...boundary === "clippingAncestors" ? isTopLayer(element) ? [] : getClippingElementAncestors(element, this._c) : [].concat(boundary), rootBoundary];
	const firstRect = getClientRectFromClippingAncestor(element, clippingAncestors[0], strategy);
	let top = firstRect.top;
	let right = firstRect.right;
	let bottom = firstRect.bottom;
	let left = firstRect.left;
	for (let i = 1; i < clippingAncestors.length; i++) {
		const rect = getClientRectFromClippingAncestor(element, clippingAncestors[i], strategy);
		top = max(rect.top, top);
		right = min(rect.right, right);
		bottom = min(rect.bottom, bottom);
		left = max(rect.left, left);
	}
	return {
		width: right - left,
		height: bottom - top,
		x: left,
		y: top
	};
}
function getDimensions(element) {
	const { width, height } = getCssDimensions(element);
	return {
		width,
		height
	};
}
function getRectRelativeToOffsetParent(element, offsetParent, strategy, floating) {
	const isOffsetParentAnHTMLElement = isHTMLElement(offsetParent);
	const documentElement = getDocumentElement(offsetParent);
	const isFixed = strategy === "fixed";
	const rect = getBoundingClientRect(element, true, isFixed, offsetParent);
	let scroll = {
		scrollLeft: 0,
		scrollTop: 0
	};
	let offsetX = 0;
	let offsetY = 0;
	if (isOffsetParentAnHTMLElement || !isFixed) {
		if (getNodeName(offsetParent) !== "body" || isOverflowElement(documentElement)) scroll = getNodeScroll(offsetParent);
		if (isOffsetParentAnHTMLElement) {
			const offsetRect = getBoundingClientRect(offsetParent, true, isFixed, offsetParent);
			offsetX = offsetRect.x + offsetParent.clientLeft;
			offsetY = offsetRect.y + offsetParent.clientTop;
		}
	}
	if (!isOffsetParentAnHTMLElement) offsetX = getWindowScrollBarX(documentElement);
	const htmlOffset = !isOffsetParentAnHTMLElement && !isFixed ? getHTMLOffset(documentElement, scroll) : createCoords(0);
	const zoom = isElement(offsetParent) ? 1 : getCurrentCSSZoom(floating);
	return {
		x: (rect.left + scroll.scrollLeft - offsetX - htmlOffset.x) / zoom,
		y: (rect.top + scroll.scrollTop - offsetY - htmlOffset.y) / zoom,
		width: rect.width / zoom,
		height: rect.height / zoom
	};
}
function isStaticPositioned(element) {
	return getComputedStyle(element).position === "static";
}
function getTrueOffsetParent(element, polyfill) {
	if (!isHTMLElement(element) || getComputedStyle(element).position === "fixed") return null;
	if (polyfill) return polyfill(element);
	let rawOffsetParent = element.offsetParent;
	if (getDocumentElement(element) === rawOffsetParent) rawOffsetParent = rawOffsetParent.ownerDocument.body;
	return rawOffsetParent;
}
function getOffsetParent(element, polyfill) {
	const win = getWindow(element);
	if (isTopLayer(element)) return win;
	if (!isHTMLElement(element)) {
		let svgOffsetParent = getParentNode(element);
		while (svgOffsetParent && !isLastTraversableNode(svgOffsetParent)) {
			if (isElement(svgOffsetParent) && !isStaticPositioned(svgOffsetParent)) return svgOffsetParent;
			svgOffsetParent = getParentNode(svgOffsetParent);
		}
		return win;
	}
	let offsetParent = getTrueOffsetParent(element, polyfill);
	while (offsetParent && isTableElement(offsetParent) && isStaticPositioned(offsetParent)) offsetParent = getTrueOffsetParent(offsetParent, polyfill);
	if (offsetParent && isLastTraversableNode(offsetParent) && isStaticPositioned(offsetParent) && !isContainingBlock(offsetParent)) return win;
	return offsetParent || getContainingBlock(element) || win;
}
const getElementRects = async function(data) {
	const getOffsetParentFn = this.getOffsetParent || getOffsetParent;
	const floatingDimensions = await (0, this.getDimensions)(data.floating);
	return {
		reference: getRectRelativeToOffsetParent(data.reference, await getOffsetParentFn(data.floating), data.strategy, data.floating),
		floating: {
			x: 0,
			y: 0,
			width: floatingDimensions.width,
			height: floatingDimensions.height
		}
	};
};
function isRTL(element) {
	return getComputedStyle(element).direction === "rtl";
}
const platform = {
	convertOffsetParentRelativeRectToViewportRelativeRect,
	getDocumentElement,
	getClippingRect,
	getOffsetParent,
	getElementRects,
	getClientRects,
	getDimensions,
	getScale,
	isElement,
	isRTL
};
function rectsAreEqual(a, b) {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
function observeMove(element, onMove, ancestorResize) {
	let io = null;
	let timeoutId;
	const root = getDocumentElement(element);
	function cleanup() {
		var _io;
		clearTimeout(timeoutId);
		(_io = io) == null || _io.disconnect();
		io = null;
	}
	function refresh(skip, threshold) {
		if (skip === void 0) skip = false;
		if (threshold === void 0) threshold = 1;
		cleanup();
		const elementRectForRootMargin = element.getBoundingClientRect();
		const { left, top, width, height } = elementRectForRootMargin;
		if (!skip) onMove();
		if (!width || !height) return;
		const insetTop = floor(top);
		const insetRight = floor(root.clientWidth - (left + width));
		const insetBottom = floor(root.clientHeight - (top + height));
		const insetLeft = floor(left);
		const options = {
			rootMargin: -insetTop + "px " + -insetRight + "px " + -insetBottom + "px " + -insetLeft + "px",
			threshold: clamp$1(0, threshold, 1) || 1
		};
		let isFirstUpdate = true;
		function handleObserve(entries) {
			const ratio = entries[0].intersectionRatio;
			if (!rectsAreEqual(elementRectForRootMargin, element.getBoundingClientRect())) return refresh();
			if (ratio !== threshold) {
				if (!isFirstUpdate) return refresh();
				if (!ratio) timeoutId = setTimeout(() => {
					refresh(false, 1e-7);
				}, 1e3);
				else refresh(false, ratio);
			}
			isFirstUpdate = false;
		}
		try {
			io = new IntersectionObserver(handleObserve, {
				...options,
				root: root.ownerDocument
			});
		} catch (_e) {
			io = new IntersectionObserver(handleObserve, options);
		}
		io.observe(element);
	}
	const win = getWindow(element);
	const handleResize = () => refresh(ancestorResize);
	win.addEventListener("resize", handleResize);
	refresh(true);
	return () => {
		win.removeEventListener("resize", handleResize);
		cleanup();
	};
}
/**
* Automatically updates the position of the floating element when necessary.
* Should only be called when the floating element is mounted on the DOM or
* visible on the screen.
* @returns cleanup function that should be invoked when the floating element is
* removed from the DOM or hidden from the screen.
* @see https://floating-ui.com/docs/autoUpdate
*/
function autoUpdate(reference, floating, update, options) {
	if (options === void 0) options = {};
	const { ancestorScroll = true, ancestorResize = true, elementResize = typeof ResizeObserver === "function", layoutShift = typeof IntersectionObserver === "function", animationFrame = false } = options;
	const referenceEl = unwrapElement(reference);
	const ancestors = ancestorScroll || ancestorResize ? [...referenceEl ? getOverflowAncestors(referenceEl) : [], ...floating ? getOverflowAncestors(floating) : []] : [];
	ancestors.forEach((ancestor) => {
		ancestorScroll && ancestor.addEventListener("scroll", update);
		ancestorResize && ancestor.addEventListener("resize", update);
	});
	const cleanupIo = referenceEl && layoutShift ? observeMove(referenceEl, update, ancestorResize) : null;
	let reobserveFrame = -1;
	let resizeObserver = null;
	let floatingWidth = -1;
	let floatingHeight = -1;
	let reobserveAfterReferenceResize = false;
	if (elementResize) {
		resizeObserver = new ResizeObserver((entries) => {
			let changed = false;
			let referenceResized = false;
			entries.forEach((_ref) => {
				let { target, contentRect } = _ref;
				if (target !== floating) {
					changed = true;
					referenceResized = true;
					return;
				}
				if (reobserveAfterReferenceResize) {
					reobserveAfterReferenceResize = false;
					changed = true;
				}
				const { width, height } = contentRect;
				if (width !== floatingWidth || height !== floatingHeight) changed = true;
				floatingWidth = width;
				floatingHeight = height;
			});
			if (!changed) return;
			if (resizeObserver && floating) {
				resizeObserver.unobserve(floating);
				cancelAnimationFrame(reobserveFrame);
				reobserveFrame = requestAnimationFrame(() => {
					var _resizeObserver;
					(_resizeObserver = resizeObserver) == null || _resizeObserver.observe(floating);
				});
				reobserveAfterReferenceResize = referenceResized;
			}
			update();
		});
		if (referenceEl && !animationFrame) resizeObserver.observe(referenceEl);
		if (floating) resizeObserver.observe(floating);
	}
	let frameId;
	let prevRefRect = null;
	let animationFrameStopped = false;
	if (animationFrame) frameLoop();
	function frameLoop() {
		const nextRefRect = getBoundingClientRect(reference);
		if (prevRefRect && !rectsAreEqual(prevRefRect, nextRefRect)) update();
		prevRefRect = nextRefRect;
		if (!animationFrameStopped) frameId = requestAnimationFrame(frameLoop);
	}
	update();
	return () => {
		var _resizeObserver2;
		ancestors.forEach((ancestor) => {
			ancestorScroll && ancestor.removeEventListener("scroll", update);
			ancestorResize && ancestor.removeEventListener("resize", update);
		});
		cleanupIo?.();
		(_resizeObserver2 = resizeObserver) == null || _resizeObserver2.disconnect();
		resizeObserver = null;
		if (animationFrame) {
			animationFrameStopped = true;
			cancelAnimationFrame(frameId);
		}
	};
}
/**
* Modifies the placement by translating the floating element along the
* specified axes.
* A number (shorthand for `mainAxis` or distance), or an axes configuration
* object may be passed.
* @see https://floating-ui.com/docs/offset
*/
const offset$2 = offset$1;
/**
* Optimizes the visibility of the floating element by shifting it in order to
* keep it in view when it will overflow the clipping boundary.
* @see https://floating-ui.com/docs/shift
*/
const shift$2 = shift$1;
/**
* Optimizes the visibility of the floating element by flipping the `placement`
* in order to keep it in view when the preferred placement(s) will overflow the
* clipping boundary. Alternative to `autoPlacement`.
* @see https://floating-ui.com/docs/flip
*/
const flip$2 = flip$1;
/**
* Provides data that allows you to change the size of the floating element —
* for instance, prevent it from overflowing the clipping boundary or match the
* width of the reference element.
* @see https://floating-ui.com/docs/size
*/
const size$2 = size$1;
/**
* Provides data to hide the floating element in applicable situations, such as
* when it is not in the same clipping context as the reference element.
* @see https://floating-ui.com/docs/hide
*/
const hide$2 = hide$1;
/**
* Provides data to position an inner element of the floating element so that it
* appears centered to the reference element.
* @see https://floating-ui.com/docs/arrow
*/
const arrow$2 = arrow$3;
/**
* Built-in `limiter` that will stop `shift()` at a certain point.
*/
const limitShift$2 = limitShift$1;
/**
* Computes the `x` and `y` coordinates that will place the floating element
* next to a given reference element.
*/
const computePosition = (reference, floating, options) => {
	const cache = /* @__PURE__ */ new Map();
	const mergedOptions = options != null ? options : {};
	const platformWithCache = {
		...platform,
		...mergedOptions.platform,
		_c: cache
	};
	return computePosition$1(reference, floating, {
		...mergedOptions,
		platform: platformWithCache
	});
};
// node_modules/@floating-ui/react-dom/dist/floating-ui.react-dom.mjs
var index = typeof document !== "undefined" ? useLayoutEffect : function noop() {};
function deepEqual(a, b) {
	if (a === b) return true;
	if (typeof a !== typeof b) return false;
	if (typeof a === "function" && a.toString() === b.toString()) return true;
	let length;
	let i;
	let keys;
	if (a && b && typeof a === "object") {
		if (Array.isArray(a)) {
			length = a.length;
			if (length !== b.length) return false;
			for (i = length; i-- !== 0;) if (!deepEqual(a[i], b[i])) return false;
			return true;
		}
		keys = Object.keys(a);
		length = keys.length;
		if (length !== Object.keys(b).length) return false;
		for (i = length; i-- !== 0;) if (!{}.hasOwnProperty.call(b, keys[i])) return false;
		for (i = length; i-- !== 0;) {
			const key = keys[i];
			if (key === "_owner" && a.$$typeof) continue;
			if (!deepEqual(a[key], b[key])) return false;
		}
		return true;
	}
	return a !== a && b !== b;
}
function getDPR(element) {
	if (typeof window === "undefined") return 1;
	return (element.ownerDocument.defaultView || window).devicePixelRatio || 1;
}
function roundByDPR(element, value) {
	const dpr = getDPR(element);
	return Math.round(value * dpr) / dpr;
}
const useInsertionEffect = { ...React }.useInsertionEffect || ((fn) => fn());
function useLatestRef(value) {
	const ref = React.useRef(value);
	useInsertionEffect(() => {
		ref.current = value;
	});
	return ref;
}
/**
* Provides data to position a floating element.
* @see https://floating-ui.com/docs/useFloating
*/
function useFloating(options) {
	if (options === void 0) options = {};
	const { placement = "bottom", strategy = "absolute", middleware = [], platform, elements: { reference: externalReference, floating: externalFloating } = {}, transform = true, whileElementsMounted, open } = options;
	const [data, setData] = React.useState({
		x: 0,
		y: 0,
		strategy,
		placement,
		middlewareData: {},
		isPositioned: false
	});
	const [latestMiddleware, setLatestMiddleware] = React.useState(middleware);
	if (!deepEqual(latestMiddleware, middleware)) setLatestMiddleware(middleware);
	const [_reference, _setReference] = React.useState(null);
	const [_floating, _setFloating] = React.useState(null);
	const setReference = React.useCallback((node) => {
		if (node !== referenceRef.current) {
			referenceRef.current = node;
			_setReference(node);
		}
	}, []);
	const setFloating = React.useCallback((node) => {
		if (node !== floatingRef.current) {
			floatingRef.current = node;
			_setFloating(node);
		}
	}, []);
	const referenceEl = externalReference || _reference;
	const floatingEl = externalFloating || _floating;
	const referenceRef = React.useRef(null);
	const floatingRef = React.useRef(null);
	const dataRef = React.useRef(data);
	const hasWhileElementsMounted = whileElementsMounted != null;
	const whileElementsMountedRef = useLatestRef(whileElementsMounted);
	const configRef = useLatestRef({
		placement,
		strategy,
		middleware: latestMiddleware,
		...platform && { platform },
		open
	});
	const update = React.useCallback(() => {
		if (!referenceRef.current || !floatingRef.current) return;
		computePosition(referenceRef.current, floatingRef.current, configRef.current).then((data) => {
			const fullData = {
				...data,
				isPositioned: configRef.current.open !== false
			};
			if (isMountedRef.current && !deepEqual(dataRef.current, fullData)) {
				dataRef.current = fullData;
				ReactDOM.flushSync(() => {
					setData(fullData);
				});
			}
		});
	}, [configRef]);
	index(() => {
		if (open === false && dataRef.current.isPositioned) {
			dataRef.current.isPositioned = false;
			setData((data) => ({
				...data,
				isPositioned: false
			}));
		}
	}, [open]);
	const isMountedRef = React.useRef(false);
	index(() => {
		isMountedRef.current = true;
		return () => {
			isMountedRef.current = false;
		};
	}, []);
	const skipConfigUpdateRef = React.useRef(false);
	index(() => {
		if (referenceEl) referenceRef.current = referenceEl;
		if (floatingEl) floatingRef.current = floatingEl;
		if (referenceEl && floatingEl) {
			skipConfigUpdateRef.current = true;
			if (whileElementsMountedRef.current) return whileElementsMountedRef.current(referenceEl, floatingEl, update);
			update();
		}
	}, [
		referenceEl,
		floatingEl,
		update,
		whileElementsMountedRef,
		hasWhileElementsMounted
	]);
	index(() => {
		if (referenceEl && floatingEl && !skipConfigUpdateRef.current) update();
		skipConfigUpdateRef.current = false;
	}, [
		referenceEl,
		floatingEl,
		update,
		hasWhileElementsMounted,
		placement,
		strategy,
		latestMiddleware
	]);
	const refs = React.useMemo(() => ({
		reference: referenceRef,
		floating: floatingRef,
		setReference,
		setFloating
	}), [setReference, setFloating]);
	const elements = React.useMemo(() => ({
		reference: referenceEl,
		floating: floatingEl
	}), [referenceEl, floatingEl]);
	const floatingStyles = React.useMemo(() => {
		const initialStyles = {
			position: strategy,
			left: 0,
			top: 0
		};
		if (!elements.floating) return initialStyles;
		const x = roundByDPR(elements.floating, data.x);
		const y = roundByDPR(elements.floating, data.y);
		if (transform) return {
			...initialStyles,
			transform: "translate(" + x + "px, " + y + "px)",
			...getDPR(elements.floating) >= 1.5 && { willChange: "transform" }
		};
		return {
			position: strategy,
			left: x,
			top: y
		};
	}, [
		strategy,
		transform,
		elements.floating,
		data.x,
		data.y
	]);
	return React.useMemo(() => ({
		...data,
		update,
		refs,
		elements,
		floatingStyles
	}), [
		data,
		update,
		refs,
		elements,
		floatingStyles
	]);
}
function isRef(value) {
	return {}.hasOwnProperty.call(value, "current");
}
/**
* Provides data to position an inner element of the floating element so that it
* appears centered to the reference element.
* This wraps the core `arrow` middleware to allow React refs as the element.
* @see https://floating-ui.com/docs/arrow
*/
const arrow$1 = (options) => ({
	name: "arrow",
	options,
	fn(state) {
		const { element, padding } = typeof options === "function" ? options(state) : options;
		const el = element && isRef(element) ? element.current : element;
		return el ? arrow$2({
			element: el,
			padding
		}).fn(state) : {};
	}
});
const reactive = (base) => (options, deps) => ({
	...base(options),
	options: [options, deps]
});
/**
* Modifies the placement by translating the floating element along the
* specified axes.
* A number (shorthand for `mainAxis` or distance), or an axes configuration
* object may be passed.
* @see https://floating-ui.com/docs/offset
*/
const offset = /* #__PURE__ */ reactive(offset$2);
/**
* Optimizes the visibility of the floating element by shifting it in order to
* keep it in view when it will overflow the clipping boundary.
* @see https://floating-ui.com/docs/shift
*/
const shift = /* #__PURE__ */ reactive(shift$2);
/**
* Built-in `limiter` that will stop `shift()` at a certain point.
*/
const limitShift = /* #__PURE__ */ reactive(limitShift$2);
/**
* Optimizes the visibility of the floating element by flipping the `placement`
* in order to keep it in view when the preferred placement(s) will overflow the
* clipping boundary. Alternative to `autoPlacement`.
* @see https://floating-ui.com/docs/flip
*/
const flip = /* #__PURE__ */ reactive(flip$2);
/**
* Provides data that allows you to change the size of the floating element —
* for instance, prevent it from overflowing the clipping boundary or match the
* width of the reference element.
* @see https://floating-ui.com/docs/size
*/
const size = /* #__PURE__ */ reactive(size$2);
/**
* Provides data to hide the floating element in applicable situations, such as
* when it is not in the same clipping context as the reference element.
* @see https://floating-ui.com/docs/hide
*/
const hide = /* #__PURE__ */ reactive(hide$2);
/**
* Provides data to position an inner element of the floating element so that it
* appears centered to the reference element.
* This wraps the core `arrow` middleware to allow React refs as the element.
* @see https://floating-ui.com/docs/arrow
*/
const arrow = /* #__PURE__ */ reactive(arrow$1);
// node_modules/@radix-ui/react-arrow/dist/index.mjs
var __defProp$10 = Object.defineProperty;
var __name$10 = (target, value) => __defProp$10(target, "name", {
	value,
	configurable: true
});
var Arrow = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$10(function Arrow2(props, forwardedRef) {
	const { children, width = 10, height = 5, ...arrowProps } = props;
	return /* @__PURE__ */ jsx(Primitive.svg, {
		...arrowProps,
		ref: forwardedRef,
		width,
		height,
		viewBox: "0 0 30 10",
		preserveAspectRatio: "none",
		children: props.asChild ? children : /* @__PURE__ */ jsx("polygon", { points: "0,0 30,0 15,10" })
	});
}, "Arrow"));
// node_modules/@radix-ui/react-popper/dist/index.mjs
var __defProp$9 = Object.defineProperty;
var __name$9 = (target, value) => __defProp$9(target, "name", {
	value,
	configurable: true
});
var Sticky = {
	Partial: "partial",
	Always: "always"
};
var CollisionStrategy = {
	Flip: "flip",
	Shift: "shift"
};
var UpdatePositionStrategy = {
	Optimized: "optimized",
	Always: "always"
};
var POPPER_NAME = "Popper";
var [createPopperContext, createPopperScope] = /* @__PURE__ */ createContextScope(POPPER_NAME);
var [PopperProvider, usePopperContext] = createPopperContext(POPPER_NAME);
var Popper = /* @__PURE__ */ __name$9((props) => {
	const { __scopePopper, children } = props;
	const anchorRef = React.useRef(null);
	const [anchorChangeListeners] = React.useState(() => /* @__PURE__ */ new Set());
	const [placementState, setPlacementState] = React.useState(void 0);
	const onAnchorChange = React.useCallback((anchor) => {
		anchorRef.current = anchor;
		for (const listener of anchorChangeListeners) listener(anchor);
	}, [anchorChangeListeners]);
	const subscribeToAnchorChange = React.useCallback((listener) => {
		anchorChangeListeners.add(listener);
		return () => {
			anchorChangeListeners.delete(listener);
		};
	}, [anchorChangeListeners]);
	return /* @__PURE__ */ jsx(PopperProvider, {
		scope: __scopePopper,
		anchorRef,
		onAnchorChange,
		subscribeToAnchorChange,
		placementState,
		setPlacementState,
		children
	});
}, "Popper");
var ANCHOR_NAME$1 = "PopperAnchor";
var PopperAnchor = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$9(function PopperAnchor2(props, forwardedRef) {
	const { __scopePopper, virtualRef, ...anchorProps } = props;
	const context = usePopperContext(ANCHOR_NAME$1, __scopePopper);
	const ref = React.useRef(null);
	const onAnchorChange = context.onAnchorChange;
	const composedRefs = useComposedRefs(forwardedRef, React.useCallback((node) => {
		ref.current = node;
		if (node) onAnchorChange(node);
	}, [onAnchorChange]));
	React.useEffect(() => {
		const desiredAnchor = virtualRef?.current || ref.current;
		if (context.anchorRef.current !== desiredAnchor) onAnchorChange(desiredAnchor);
	});
	const sideAndAlign = context.placementState && getSideAndAlignFromPlacement(context.placementState);
	const placedSide = sideAndAlign?.[0];
	const placedAlign = sideAndAlign?.[1];
	return virtualRef ? null : /* @__PURE__ */ jsx(Primitive.div, {
		"data-radix-popper-side": placedSide,
		"data-radix-popper-align": placedAlign,
		...anchorProps,
		ref: composedRefs
	});
}, "PopperAnchor"));
var CONTENT_NAME$5 = "PopperContent";
var [PopperContentProvider, useContentContext] = createPopperContext(CONTENT_NAME$5);
var PopperContent = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$9(function PopperContent2(props, forwardedRef) {
	const { __scopePopper, side = "bottom", sideOffset = 0, align = "center", alignOffset = 0, arrowPadding = 0, avoidCollisions = true, collisionBoundary = [], collisionPadding: collisionPaddingProp = 0, collisionStrategy = CollisionStrategy.Flip, sticky = Sticky.Partial, hideWhenDetached = false, updatePositionStrategy = UpdatePositionStrategy.Optimized, onPlaced, ...contentProps } = props;
	const context = usePopperContext(CONTENT_NAME$5, __scopePopper);
	const [anchor, setAnchor] = React.useState(null);
	const { anchorRef, subscribeToAnchorChange } = context;
	useLayoutEffect2$1(() => {
		setAnchor(anchorRef.current);
		return subscribeToAnchorChange(setAnchor);
	}, [anchorRef, subscribeToAnchorChange]);
	const [content, setContent] = React.useState(null);
	const composedRefs = useComposedRefs(forwardedRef, setContent);
	const [arrow$4, setArrow] = React.useState(null);
	const arrowSize = useSize(arrow$4);
	const arrowWidth = arrowSize?.width ?? 0;
	const arrowHeight = arrowSize?.height ?? 0;
	const desiredPlacement = side + (align !== "center" ? "-" + align : "");
	const collisionPadding = typeof collisionPaddingProp === "number" ? collisionPaddingProp : {
		top: 0,
		right: 0,
		bottom: 0,
		left: 0,
		...collisionPaddingProp
	};
	const boundary = Array.isArray(collisionBoundary) ? collisionBoundary : [collisionBoundary];
	const hasExplicitBoundaries = boundary.length > 0;
	const detectOverflowOptions = {
		padding: collisionPadding,
		boundary: boundary.filter(isNotNull),
		altBoundary: hasExplicitBoundaries
	};
	const { refs, floatingStyles, placement, isPositioned, middlewareData, update } = useFloating({
		strategy: "fixed",
		placement: desiredPlacement,
		whileElementsMounted: /* @__PURE__ */ __name$9((...args) => {
			return autoUpdate(...args, { animationFrame: updatePositionStrategy === UpdatePositionStrategy.Always });
		}, "whileElementsMounted"),
		elements: { reference: anchor },
		middleware: [
			offset({
				mainAxis: sideOffset + arrowHeight,
				alignmentAxis: alignOffset
			}),
			avoidCollisions && shift({
				mainAxis: true,
				crossAxis: collisionStrategy === CollisionStrategy.Shift,
				...sticky === Sticky.Partial ? { limiter: limitShift() } : {},
				...detectOverflowOptions
			}),
			avoidCollisions && collisionStrategy === CollisionStrategy.Flip && flip({ ...detectOverflowOptions }),
			size({
				...detectOverflowOptions,
				apply: /* @__PURE__ */ __name$9(({ elements, rects, availableWidth, availableHeight }) => {
					const { width: anchorWidth, height: anchorHeight } = rects.reference;
					const contentStyle = elements.floating.style;
					contentStyle.setProperty("--radix-popper-available-width", `${availableWidth}px`);
					contentStyle.setProperty("--radix-popper-available-height", `${availableHeight}px`);
					contentStyle.setProperty("--radix-popper-anchor-width", `${anchorWidth}px`);
					contentStyle.setProperty("--radix-popper-anchor-height", `${anchorHeight}px`);
				}, "apply")
			}),
			arrow$4 && arrow({
				element: arrow$4,
				padding: arrowPadding
			}),
			transformOrigin({
				arrowWidth,
				arrowHeight
			}),
			hideWhenDetached && hide(hasExplicitBoundaries ? {
				strategy: "referenceHidden",
				...detectOverflowOptions
			} : {
				strategy: "referenceHidden",
				padding: detectOverflowOptions.padding,
				altBoundary: detectOverflowOptions.altBoundary
			})
		]
	});
	const setPlacementState = context.setPlacementState;
	useLayoutEffect2$1(() => {
		setPlacementState(placement);
		return () => {
			setPlacementState(void 0);
		};
	}, [placement, setPlacementState]);
	const prevDirRef = React.useRef(props.dir);
	useLayoutEffect2$1(() => {
		if (prevDirRef.current !== props.dir) {
			prevDirRef.current = props.dir;
			update();
		}
	}, [props.dir, update]);
	const [placedSide, placedAlign] = getSideAndAlignFromPlacement(placement);
	const handlePlaced = useCallbackRef$1(onPlaced);
	useLayoutEffect2$1(() => {
		if (isPositioned) handlePlaced?.();
	}, [isPositioned, handlePlaced]);
	const arrowX = middlewareData.arrow?.x;
	const arrowY = middlewareData.arrow?.y;
	const cannotCenterArrow = middlewareData.arrow?.centerOffset !== 0;
	const [contentZIndex, setContentZIndex] = React.useState();
	useLayoutEffect2$1(() => {
		if (content) setContentZIndex(getOwnerWindow(content).getComputedStyle(content).zIndex);
	}, [content]);
	return /* @__PURE__ */ jsx("div", {
		ref: refs.setFloating,
		"data-radix-popper-content-wrapper": "",
		style: {
			...floatingStyles,
			transform: isPositioned ? floatingStyles.transform : "translate(0, -200%)",
			minWidth: "max-content",
			zIndex: contentZIndex,
			"--radix-popper-transform-origin": [middlewareData.transformOrigin?.x, middlewareData.transformOrigin?.y].join(" "),
			...middlewareData.hide?.referenceHidden && {
				visibility: "hidden",
				pointerEvents: "none"
			}
		},
		dir: props.dir,
		children: /* @__PURE__ */ jsx(PopperContentProvider, {
			scope: __scopePopper,
			placedSide,
			placedAlign,
			onArrowChange: setArrow,
			arrowX,
			arrowY,
			shouldHideArrow: cannotCenterArrow,
			children: /* @__PURE__ */ jsx(Primitive.div, {
				"data-side": placedSide,
				"data-align": placedAlign,
				...contentProps,
				ref: composedRefs,
				style: {
					...contentProps.style,
					animation: !isPositioned ? "none" : contentProps.style?.animation
				}
			})
		})
	});
}, "PopperContent"));
var ARROW_NAME = "PopperArrow";
var OPPOSITE_SIDE = {
	top: "bottom",
	right: "left",
	bottom: "top",
	left: "right"
};
var PopperArrow = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$9(function PopperArrow2(props, forwardedRef) {
	const { __scopePopper, ...arrowProps } = props;
	const contentContext = useContentContext(ARROW_NAME, __scopePopper);
	const baseSide = OPPOSITE_SIDE[contentContext.placedSide];
	return /* @__PURE__ */ jsx("span", {
		ref: contentContext.onArrowChange,
		style: {
			position: "absolute",
			left: contentContext.arrowX,
			top: contentContext.arrowY,
			[baseSide]: 0,
			transformOrigin: {
				top: "",
				right: "0 0",
				bottom: "center 0",
				left: "100% 0"
			}[contentContext.placedSide],
			transform: {
				top: "translateY(100%)",
				right: "translateY(50%) rotate(90deg) translateX(-50%)",
				bottom: `rotate(180deg)`,
				left: "translateY(50%) rotate(-90deg) translateX(50%)"
			}[contentContext.placedSide],
			visibility: contentContext.shouldHideArrow ? "hidden" : void 0
		},
		children: /* @__PURE__ */ jsx(Arrow, {
			...arrowProps,
			ref: forwardedRef,
			style: {
				...arrowProps.style,
				display: "block"
			}
		})
	});
}, "PopperArrow"));
function isNotNull(value) {
	return value !== null;
}
__name$9(isNotNull, "isNotNull");
var transformOrigin = /* @__PURE__ */ __name$9((options) => ({
	name: "transformOrigin",
	options,
	async fn(data) {
		const { placement, rects, middlewareData, elements, platform } = data;
		const isArrowHidden = middlewareData.arrow?.centerOffset !== 0;
		const arrowWidth = isArrowHidden ? 0 : options.arrowWidth;
		const arrowHeight = isArrowHidden ? 0 : options.arrowHeight;
		const [placedSide, placedAlign] = getSideAndAlignFromPlacement(placement);
		const isVertical = placedSide === "top" || placedSide === "bottom";
		const alignPercentage = (Boolean(await platform.isRTL?.(elements.floating)) && isVertical ? {
			start: "100%",
			center: "50%",
			end: "0%"
		} : {
			start: "0%",
			center: "50%",
			end: "100%"
		})[placedAlign];
		const alignmentShift = middlewareData.arrow ? 0 : middlewareData.shift?.[isVertical ? "x" : "y"] ?? 0;
		const noArrowAlign = alignmentShift ? `calc(${alignPercentage} - ${alignmentShift}px)` : alignPercentage;
		const arrowXCenter = (middlewareData.arrow?.x ?? 0) + arrowWidth / 2;
		const arrowYCenter = (middlewareData.arrow?.y ?? 0) + arrowHeight / 2;
		let x = "";
		let y = "";
		if (placedSide === "bottom") {
			x = isArrowHidden ? noArrowAlign : `${arrowXCenter}px`;
			y = `${-arrowHeight}px`;
		} else if (placedSide === "top") {
			x = isArrowHidden ? noArrowAlign : `${arrowXCenter}px`;
			y = `${rects.floating.height + arrowHeight}px`;
		} else if (placedSide === "right") {
			x = `${-arrowHeight}px`;
			y = isArrowHidden ? noArrowAlign : `${arrowYCenter}px`;
		} else if (placedSide === "left") {
			x = `${rects.floating.width + arrowHeight}px`;
			y = isArrowHidden ? noArrowAlign : `${arrowYCenter}px`;
		}
		return { data: {
			x,
			y
		} };
	}
}), "transformOrigin");
function getSideAndAlignFromPlacement(placement) {
	const [side, align = "center"] = placement.split("-");
	return [side, align];
}
__name$9(getSideAndAlignFromPlacement, "getSideAndAlignFromPlacement");
// node_modules/@radix-ui/react-roving-focus/dist/index.mjs
var __defProp$8 = Object.defineProperty;
var __name$8 = (target, value) => __defProp$8(target, "name", {
	value,
	configurable: true
});
var ENTRY_FOCUS = "rovingFocusGroup.onEntryFocus";
var EVENT_OPTIONS = {
	bubbles: false,
	cancelable: true
};
var GROUP_NAME = "RovingFocusGroup";
var [Collection$2, useCollection$2, createCollectionScope$2] = /* @__PURE__ */ createCollection(GROUP_NAME);
var [createRovingFocusGroupContext, createRovingFocusGroupScope] = /* @__PURE__ */ createContextScope(GROUP_NAME, [createCollectionScope$2]);
var Orientation = {
	Vertical: "vertical",
	Horizontal: "horizontal"
};
var Direction$1 = {
	LTR: "ltr",
	RTL: "rtl"
};
var [RovingFocusProvider, useRovingFocusContext] = createRovingFocusGroupContext(GROUP_NAME);
var RovingFocusGroup = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$8(function RovingFocusGroup2(props, forwardedRef) {
	return /* @__PURE__ */ jsx(Collection$2.Provider, {
		scope: props.__scopeRovingFocusGroup,
		children: /* @__PURE__ */ jsx(Collection$2.Slot, {
			scope: props.__scopeRovingFocusGroup,
			children: /* @__PURE__ */ jsx(RovingFocusGroupImpl, {
				...props,
				ref: forwardedRef
			})
		})
	});
}, "RovingFocusGroup"));
var RovingFocusGroupImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$8(function RovingFocusGroupImpl2(props, forwardedRef) {
	const { __scopeRovingFocusGroup, orientation, loop = false, dir, currentTabStopId: currentTabStopIdProp, defaultCurrentTabStopId, onCurrentTabStopIdChange, onEntryFocus, preventScrollOnEntryFocus = false, ...groupProps } = props;
	const ref = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	const direction = useDirection(dir);
	const [currentTabStopId, setCurrentTabStopId] = useControllableState({
		prop: currentTabStopIdProp,
		defaultProp: defaultCurrentTabStopId ?? null,
		onChange: onCurrentTabStopIdChange,
		caller: GROUP_NAME
	});
	const [isTabbingBackOut, setIsTabbingBackOut] = React.useState(false);
	const handleEntryFocus = useCallbackRef$1(onEntryFocus);
	const getItems = useCollection$2(__scopeRovingFocusGroup);
	const isClickFocusRef = React.useRef(false);
	const isFocusedWhileDocumentBlurredRef = React.useRef(false);
	const [focusableItemsCount, setFocusableItemsCount] = React.useState(0);
	const pendingFocusMoveRef = React.useRef(null);
	const pendingTimersRef = React.useRef(/* @__PURE__ */ new Set());
	const focusMoveCountRef = React.useRef(0);
	const loopRef = React.useRef(loop);
	useLayoutEffect2$1(() => {
		loopRef.current = loop;
	}, [loop]);
	const clearPendingFocusMoves = React.useCallback(() => {
		for (const timerId of pendingTimersRef.current) clearTimeout(timerId);
		pendingTimersRef.current.clear();
	}, []);
	React.useEffect(() => clearPendingFocusMoves, [clearPendingFocusMoves]);
	const scheduleFocusMove = React.useCallback((origin, intent) => {
		const scheduledAtMoveCount = focusMoveCountRef.current;
		let fallbackCandidates = null;
		if (intent === "prev" || intent === "next") {
			const focusableNodes = getFocusableNodes(getItems());
			fallbackCandidates = getDirectionalCandidates(focusableNodes, intent, origin, loopRef.current) ?? (intent === "prev" ? [...focusableNodes].reverse() : focusableNodes);
		}
		const timerId = setTimeout(() => {
			pendingTimersRef.current.delete(timerId);
			const liveNodes = getFocusableNodes(getItems());
			let candidateNodes = [];
			switch (intent) {
				case "first":
					candidateNodes = liveNodes;
					break;
				case "last":
					candidateNodes = [...liveNodes].reverse();
					break;
				case "prev":
				case "next": {
					const activeElement = focusMoveCountRef.current !== scheduledAtMoveCount ? getRootActiveElement(ref.current ?? origin) : null;
					const resolved = (activeElement ? getDirectionalCandidates(liveNodes, intent, activeElement, loopRef.current) : null) ?? getDirectionalCandidates(liveNodes, intent, origin, loopRef.current);
					if (resolved !== null) candidateNodes = resolved;
					else {
						const liveNodeSet = new Set(liveNodes);
						candidateNodes = (fallbackCandidates ?? []).filter((node) => liveNodeSet.has(node));
					}
					break;
				}
			}
			if (focusFirst$1(candidateNodes, false, (candidate) => {
				pendingFocusMoveRef.current = {
					target: candidate,
					intent
				};
				return () => {
					pendingFocusMoveRef.current = null;
				};
			})) focusMoveCountRef.current += 1;
		});
		pendingTimersRef.current.add(timerId);
	}, [getItems]);
	const consumeFocusIntent = React.useCallback((target) => {
		const pending = pendingFocusMoveRef.current;
		if (pending && pending.target === target) {
			pendingFocusMoveRef.current = null;
			return pending.intent;
		}
	}, []);
	React.useEffect(() => {
		const node = ref.current;
		if (node) {
			node.addEventListener(ENTRY_FOCUS, handleEntryFocus);
			return () => node.removeEventListener(ENTRY_FOCUS, handleEntryFocus);
		}
	}, [handleEntryFocus]);
	React.useEffect(() => {
		const node = ref.current;
		if (node) {
			const ownerWindow = getOwnerWindow(node);
			const handleWindowFocus = /* @__PURE__ */ __name$8(() => {
				if (getRootActiveElement(node) !== node) isFocusedWhileDocumentBlurredRef.current = false;
			}, "handleWindowFocus");
			ownerWindow.addEventListener("focus", handleWindowFocus);
			return () => ownerWindow.removeEventListener("focus", handleWindowFocus);
		}
	}, []);
	return /* @__PURE__ */ jsx(RovingFocusProvider, {
		scope: __scopeRovingFocusGroup,
		orientation,
		dir: direction,
		loop,
		currentTabStopId,
		onItemFocus: React.useCallback((tabStopId) => setCurrentTabStopId(tabStopId), [setCurrentTabStopId]),
		onItemShiftTab: React.useCallback(() => {
			clearPendingFocusMoves();
			ReactDOM.flushSync(() => setIsTabbingBackOut(true));
		}, [clearPendingFocusMoves]),
		onFocusableItemAdd: React.useCallback(() => setFocusableItemsCount((prevCount) => prevCount + 1), []),
		onFocusableItemRemove: React.useCallback(() => setFocusableItemsCount((prevCount) => prevCount - 1), []),
		scheduleFocusMove,
		consumeFocusIntent,
		children: /* @__PURE__ */ jsx(Primitive.div, {
			tabIndex: isTabbingBackOut || focusableItemsCount === 0 ? -1 : 0,
			"data-orientation": orientation,
			...groupProps,
			ref: composedRefs,
			style: {
				outline: "none",
				...props.style
			},
			onMouseDownCapture: composeEventHandlers(props.onMouseDownCapture, () => {
				isClickFocusRef.current = true;
			}),
			onMouseDown: composeEventHandlers(props.onMouseDown, (event) => {
				if (event.defaultPrevented) isClickFocusRef.current = false;
				else if (event.button === 0) clearPendingFocusMoves();
			}, { checkForDefaultPrevented: false }),
			onFocus: composeEventHandlers(props.onFocus, (event) => {
				const isKeyboardFocus = !isClickFocusRef.current;
				const isFocusRestoration = isFocusedWhileDocumentBlurredRef.current && event.relatedTarget === null;
				if (event.target === event.currentTarget && isKeyboardFocus && !isTabbingBackOut && !isFocusRestoration) {
					const entryFocusEvent = new CustomEvent(ENTRY_FOCUS, EVENT_OPTIONS);
					event.currentTarget.dispatchEvent(entryFocusEvent);
					if (!entryFocusEvent.defaultPrevented) {
						const items = getItems().filter((item) => item.focusable);
						focusFirst$1([
							items.find((item) => item.active),
							items.find((item) => item.id === currentTabStopId),
							...items
						].filter(Boolean).map((item) => item.ref.current), preventScrollOnEntryFocus);
					}
				}
				isClickFocusRef.current = false;
				isFocusedWhileDocumentBlurredRef.current = false;
			}),
			onBlur: composeEventHandlers(props.onBlur, (event) => {
				isFocusedWhileDocumentBlurredRef.current = event.target === event.currentTarget && getRootActiveElement(event.currentTarget) === event.currentTarget;
				setIsTabbingBackOut(false);
			})
		})
	});
}, "RovingFocusGroupImpl"));
var ITEM_NAME$2 = "RovingFocusGroupItem";
var RovingFocusGroupItem = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$8(function RovingFocusGroupItem2(props, forwardedRef) {
	const { __scopeRovingFocusGroup, focusable = true, active = false, tabStopId, onRovingFocus, children, ...itemProps } = props;
	const autoId = useId();
	const id = tabStopId || autoId;
	const context = useRovingFocusContext(ITEM_NAME$2, __scopeRovingFocusGroup);
	const isCurrentTabStop = context.currentTabStopId === id;
	const { onFocusableItemAdd, onFocusableItemRemove, currentTabStopId } = context;
	const isHydrated = useIsHydrated2();
	useLayoutEffect2$1(() => {
		if (!isHydrated || !focusable) return;
		onFocusableItemAdd();
		return () => onFocusableItemRemove();
	}, [
		isHydrated,
		focusable,
		onFocusableItemAdd,
		onFocusableItemRemove
	]);
	React.useEffect(() => {
		if (isHydrated || !focusable) return;
		onFocusableItemAdd();
		return () => onFocusableItemRemove();
	}, [
		isHydrated,
		focusable,
		onFocusableItemAdd,
		onFocusableItemRemove
	]);
	return /* @__PURE__ */ jsx(Collection$2.ItemSlot, {
		scope: __scopeRovingFocusGroup,
		id,
		focusable,
		active,
		children: /* @__PURE__ */ jsx(Primitive.span, {
			tabIndex: isCurrentTabStop ? 0 : -1,
			"data-orientation": context.orientation,
			...itemProps,
			ref: forwardedRef,
			onMouseDown: composeEventHandlers(props.onMouseDown, (event) => {
				if (!focusable) event.preventDefault();
				else context.onItemFocus(id);
			}),
			onFocus: composeEventHandlers(props.onFocus, (event) => {
				context.onItemFocus(id);
				if (event.target === event.currentTarget) {
					const focusIntent = context.consumeFocusIntent(event.currentTarget);
					if (focusIntent !== void 0) onRovingFocus?.(focusIntent);
				}
			}),
			onKeyDown: composeEventHandlers(props.onKeyDown, (event) => {
				if (event.key === "Tab" && event.shiftKey) {
					context.onItemShiftTab();
					return;
				}
				if (event.target !== event.currentTarget) return;
				const focusIntent = getFocusIntent(event, context.orientation, context.dir);
				if (focusIntent !== void 0) {
					if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
					event.preventDefault();
					context.scheduleFocusMove(event.currentTarget, focusIntent);
				}
			}),
			children: typeof children === "function" ? children({
				isCurrentTabStop,
				hasTabStop: currentTabStopId != null
			}) : children
		})
	});
}, "RovingFocusGroupItem"));
var MAP_KEY_TO_FOCUS_INTENT = {
	ArrowLeft: "prev",
	ArrowUp: "prev",
	ArrowRight: "next",
	ArrowDown: "next",
	PageUp: "first",
	Home: "first",
	PageDown: "last",
	End: "last"
};
function getDirectionAwareKey(key, dir) {
	if (dir !== Direction$1.RTL) return key;
	return key === "ArrowLeft" ? "ArrowRight" : key === "ArrowRight" ? "ArrowLeft" : key;
}
__name$8(getDirectionAwareKey, "getDirectionAwareKey");
function getFocusIntent(event, orientation, dir) {
	const key = getDirectionAwareKey(event.key, dir);
	if (orientation === Orientation.Vertical && ["ArrowLeft", "ArrowRight"].includes(key)) return;
	if (orientation === Orientation.Horizontal && ["ArrowUp", "ArrowDown"].includes(key)) return;
	return MAP_KEY_TO_FOCUS_INTENT[key];
}
__name$8(getFocusIntent, "getFocusIntent");
function getFocusableNodes(items) {
	return items.filter((item) => item.focusable).map((item) => item.ref.current).filter((node) => node !== null);
}
__name$8(getFocusableNodes, "getFocusableNodes");
function getDirectionalCandidates(focusableNodes, intent, currentNode, loop) {
	const orderedNodes = intent === "prev" ? [...focusableNodes].reverse() : focusableNodes;
	const currentIndex = orderedNodes.indexOf(currentNode);
	if (currentIndex === -1) return null;
	return loop ? wrapArray(orderedNodes, currentIndex + 1) : orderedNodes.slice(currentIndex + 1);
}
__name$8(getDirectionalCandidates, "getDirectionalCandidates");
function focusFirst$1(candidates, preventScroll = false, onBeforeCandidateFocus) {
	for (const candidate of candidates) {
		const previouslyFocusedElement = getRootActiveElement(candidate);
		if (candidate === previouslyFocusedElement) return false;
		const cleanup = onBeforeCandidateFocus?.(candidate);
		try {
			candidate.focus({ preventScroll });
		} finally {
			cleanup?.();
		}
		if (getRootActiveElement(candidate) !== previouslyFocusedElement) return true;
	}
	return false;
}
__name$8(focusFirst$1, "focusFirst");
// node_modules/@radix-ui/react-menu/dist/index.mjs
var __defProp$7 = Object.defineProperty;
var __name$7 = (target, value) => __defProp$7(target, "name", {
	value,
	configurable: true
});
var SELECTION_KEYS$1 = ["Enter", " "];
var FIRST_KEYS = [
	"ArrowDown",
	"PageUp",
	"Home"
];
var LAST_KEYS = [
	"ArrowUp",
	"PageDown",
	"End"
];
var FIRST_LAST_KEYS = [...FIRST_KEYS, ...LAST_KEYS];
[...SELECTION_KEYS$1], [...SELECTION_KEYS$1];
var MENU_NAME = "Menu";
var [Collection$1, useCollection$1, createCollectionScope$1] = /* @__PURE__ */ createCollection(MENU_NAME);
var [createMenuContext, createMenuScope] = /* @__PURE__ */ createContextScope(MENU_NAME, [
	createCollectionScope$1,
	createPopperScope,
	createRovingFocusGroupScope
]);
var usePopperScope$3 = createPopperScope();
var useRovingFocusGroupScope = createRovingFocusGroupScope();
var [MenuProvider, useMenuContext] = createMenuContext(MENU_NAME);
var [MenuRootProvider, useMenuRootContext] = createMenuContext(MENU_NAME);
var Menu = /* @__PURE__ */ __name$7((props) => {
	const { __scopeMenu, open = false, children, dir, onOpenChange, modal = true } = props;
	const popperScope = usePopperScope$3(__scopeMenu);
	const [content, setContent] = React.useState(null);
	const [anchor, setAnchor] = React.useState(null);
	const isUsingKeyboardRef = React.useRef(false);
	const handleOpenChange = useCallbackRef$1(onOpenChange);
	const direction = useDirection(dir);
	const lastOwnerDocumentRef = React.useRef(null);
	React.useEffect(() => {
		const ownerNode = content ?? anchor;
		const ownerDocument = ownerNode ? getOwnerDocument(ownerNode) : lastOwnerDocumentRef.current ?? getOwnerDocument(null);
		lastOwnerDocumentRef.current = ownerDocument;
		const ownerDocuments = /* @__PURE__ */ new Set([ownerDocument]);
		if (anchor) ownerDocuments.add(getOwnerDocument(anchor));
		const handlePointer = /* @__PURE__ */ __name$7(() => isUsingKeyboardRef.current = false, "handlePointer");
		const handleKeyDown = /* @__PURE__ */ __name$7(() => {
			isUsingKeyboardRef.current = true;
			for (const doc of ownerDocuments) {
				doc.addEventListener("pointerdown", handlePointer, {
					capture: true,
					once: true
				});
				doc.addEventListener("pointermove", handlePointer, {
					capture: true,
					once: true
				});
			}
		}, "handleKeyDown");
		for (const doc of ownerDocuments) {
			doc.addEventListener("keydown", handleKeyDown, { capture: true });
			if (isUsingKeyboardRef.current) {
				doc.addEventListener("pointerdown", handlePointer, {
					capture: true,
					once: true
				});
				doc.addEventListener("pointermove", handlePointer, {
					capture: true,
					once: true
				});
			}
		}
		return () => {
			for (const doc of ownerDocuments) {
				doc.removeEventListener("keydown", handleKeyDown, { capture: true });
				doc.removeEventListener("pointerdown", handlePointer, { capture: true });
				doc.removeEventListener("pointermove", handlePointer, { capture: true });
			}
		};
	}, [content, anchor]);
	React.useEffect(() => {
		if (!open) return;
		const ownerWindow = getOwnerWindow(content);
		const handleBlur = /* @__PURE__ */ __name$7(() => handleOpenChange(false), "handleBlur");
		ownerWindow.addEventListener("blur", handleBlur);
		return () => ownerWindow.removeEventListener("blur", handleBlur);
	}, [
		open,
		handleOpenChange,
		content
	]);
	return /* @__PURE__ */ jsx(Popper, {
		...popperScope,
		children: /* @__PURE__ */ jsx(MenuProvider, {
			scope: __scopeMenu,
			open,
			onOpenChange: handleOpenChange,
			content,
			onContentChange: setContent,
			onAnchorChange: setAnchor,
			children: /* @__PURE__ */ jsx(MenuRootProvider, {
				scope: __scopeMenu,
				onClose: React.useCallback(() => handleOpenChange(false), [handleOpenChange]),
				isUsingKeyboardRef,
				dir: direction,
				modal,
				children
			})
		})
	});
}, "Menu");
var MenuAnchor = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuAnchor2(props, forwardedRef) {
	const { __scopeMenu, ...anchorProps } = props;
	const context = useMenuContext(MENU_NAME, __scopeMenu);
	const popperScope = usePopperScope$3(__scopeMenu);
	const composedRefs = useComposedRefs(forwardedRef, context.onAnchorChange);
	return /* @__PURE__ */ jsx(PopperAnchor, {
		...popperScope,
		...anchorProps,
		ref: composedRefs
	});
}, "MenuAnchor"));
var PORTAL_NAME$2 = "MenuPortal";
var [PortalProvider$3, usePortalContext$3] = createMenuContext(PORTAL_NAME$2, { forceMount: void 0 });
var MenuPortal = /* @__PURE__ */ __name$7((props) => {
	const { __scopeMenu, forceMount, children, container } = props;
	const context = useMenuContext(PORTAL_NAME$2, __scopeMenu);
	return /* @__PURE__ */ jsx(PortalProvider$3, {
		scope: __scopeMenu,
		forceMount,
		children: /* @__PURE__ */ jsx(Presence, {
			present: forceMount || context.open,
			children: /* @__PURE__ */ jsx(Portal, {
				asChild: true,
				container,
				children
			})
		})
	});
}, "MenuPortal");
var CONTENT_NAME$4 = "MenuContent";
var [MenuContentProvider, useMenuContentContext] = createMenuContext(CONTENT_NAME$4);
var MenuContent = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuContent2(props, forwardedRef) {
	const portalContext = usePortalContext$3(CONTENT_NAME$4, props.__scopeMenu);
	const { forceMount = portalContext.forceMount, ...contentProps } = props;
	const context = useMenuContext(CONTENT_NAME$4, props.__scopeMenu);
	const rootContext = useMenuRootContext(CONTENT_NAME$4, props.__scopeMenu);
	return /* @__PURE__ */ jsx(Collection$1.Provider, {
		scope: props.__scopeMenu,
		children: /* @__PURE__ */ jsx(Presence, {
			present: forceMount || context.open,
			children: /* @__PURE__ */ jsx(Collection$1.Slot, {
				scope: props.__scopeMenu,
				children: rootContext.modal ? /* @__PURE__ */ jsx(MenuRootContentModal, {
					...contentProps,
					ref: forwardedRef
				}) : /* @__PURE__ */ jsx(MenuRootContentNonModal, {
					...contentProps,
					ref: forwardedRef
				})
			})
		})
	});
}, "MenuContent"));
var MenuRootContentModal = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuRootContentModal2(props, forwardedRef) {
	const context = useMenuContext(CONTENT_NAME$4, props.__scopeMenu);
	const ref = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	const portalRegistry = usePortalRegistry();
	React.useEffect(() => {
		const content = ref.current;
		if (content) {
			const ownerDocument = getOwnerDocument(content);
			const portalledElements = [...portalRegistry.elements].filter((element) => getOwnerDocument(element) === ownerDocument);
			const hiddenOthers = hideOthers(/* @__PURE__ */ new Set([content, ...portalledElements]), ownerDocument.body);
			const unsubscribe = portalRegistry.subscribe((element) => {
				if (getOwnerDocument(element) === ownerDocument) return hiddenOthers.keep(element);
			});
			return () => {
				unsubscribe();
				hiddenOthers();
			};
		}
	}, [portalRegistry]);
	return /* @__PURE__ */ jsx(PortalRegistryProvider, {
		registry: portalRegistry,
		children: /* @__PURE__ */ jsx(MenuContentImpl, {
			...props,
			ref: composedRefs,
			trapFocus: context.open,
			disableOutsidePointerEvents: context.open,
			disableOutsideScroll: true,
			onFocusOutside: composeEventHandlers(props.onFocusOutside, (event) => event.preventDefault(), { checkForDefaultPrevented: false }),
			onDismiss: () => context.onOpenChange(false)
		})
	});
}, "MenuRootContentModal"));
var MenuRootContentNonModal = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuRootContentNonModal2(props, forwardedRef) {
	const context = useMenuContext(CONTENT_NAME$4, props.__scopeMenu);
	return /* @__PURE__ */ jsx(MenuContentImpl, {
		...props,
		ref: forwardedRef,
		trapFocus: false,
		disableOutsidePointerEvents: false,
		disableOutsideScroll: false,
		onDismiss: () => context.onOpenChange(false)
	});
}, "MenuRootContentNonModal"));
var Slot$2 = /* @__PURE__ */ createSlot("MenuContent.ScrollLock");
var MenuContentImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuContentImpl2(props, forwardedRef) {
	const { __scopeMenu, loop = false, trapFocus, onOpenAutoFocus, onCloseAutoFocus, disableOutsidePointerEvents, onEntryFocus, onEscapeKeyDown, onPointerDownOutside, onFocusOutside, onInteractOutside, onDismiss, disableOutsideScroll, ...contentProps } = props;
	const context = useMenuContext(CONTENT_NAME$4, __scopeMenu);
	const rootContext = useMenuRootContext(CONTENT_NAME$4, __scopeMenu);
	const popperScope = usePopperScope$3(__scopeMenu);
	const rovingFocusGroupScope = useRovingFocusGroupScope(__scopeMenu);
	const getItems = useCollection$1(__scopeMenu);
	const [currentItemId, setCurrentItemId] = React.useState(null);
	const contentRef = React.useRef(null);
	const [branchNode, setBranchNode] = React.useState(null);
	useFocusScopeBranch(branchNode);
	const { nodes: branchNodes, registry: branchRegistry } = useFocusScopeBranchRegistry();
	const isModal = Boolean(trapFocus || disableOutsideScroll);
	const composedRefs = useComposedRefs(forwardedRef, contentRef, context.onContentChange, setBranchNode);
	const timerRef = React.useRef(0);
	const searchRef = React.useRef("");
	const pointerGraceTimerRef = React.useRef(0);
	const pointerGraceIntentRef = React.useRef(null);
	const pointerDirRef = React.useRef(null);
	const lastPointerRef = React.useRef(null);
	const verticalDeltaRef = React.useRef(0);
	const pendingGraceActionRef = React.useRef(null);
	const shards = React.useMemo(() => disableOutsideScroll ? [contentRef, ...branchNodes.map((node) => ({ current: node }))] : [], [
		contentRef,
		branchNodes,
		disableOutsideScroll
	]);
	const ScrollLockWrapper = disableOutsideScroll ? ReactRemoveScroll : React.Fragment;
	const scrollLockWrapperProps = disableOutsideScroll ? {
		as: Slot$2,
		allowPinchZoom: true,
		shards
	} : void 0;
	const handleTypeaheadSearch = /* @__PURE__ */ __name$7((key) => {
		const search = searchRef.current + key;
		const items = getItems().filter((item) => !item.disabled);
		const currentItem = contentRef.current ? getRootActiveElement(contentRef.current) : getOwnerDocument(null).activeElement;
		const currentMatch = items.find((item) => item.ref.current === currentItem)?.textValue;
		const nextMatch = getNextMatch(items.map((item) => item.textValue), search, currentMatch);
		const newItem = items.find((item) => item.textValue === nextMatch)?.ref.current;
		function updateSearch(value) {
			searchRef.current = value;
			window.clearTimeout(timerRef.current);
			if (value !== "") timerRef.current = window.setTimeout(() => updateSearch(""), 1e3);
		}
		__name$7(updateSearch, "updateSearch");
		updateSearch(search);
		if (newItem) setTimeout(() => newItem.focus());
	}, "handleTypeaheadSearch");
	const clearPointerGrace = React.useCallback(() => {
		window.clearTimeout(pointerGraceTimerRef.current);
		pointerGraceTimerRef.current = 0;
		pointerGraceIntentRef.current = null;
		pendingGraceActionRef.current = null;
	}, []);
	const handlePointerGraceEnd = useCallbackRef$1(() => {
		pointerGraceTimerRef.current = 0;
		pointerGraceIntentRef.current = null;
		const pendingAction = pendingGraceActionRef.current;
		pendingGraceActionRef.current = null;
		if (context.open && !rootContext.isUsingKeyboardRef.current) pendingAction?.();
	});
	const handleOpenAutoFocus = useCallbackRef$1(composeEventHandlers(onOpenAutoFocus, (event) => {
		event.preventDefault();
		contentRef.current?.focus({ preventScroll: true });
	}));
	const wasOpenRef = React.useRef(context.open);
	React.useEffect(() => {
		const wasOpen = wasOpenRef.current;
		wasOpenRef.current = context.open;
		if (!context.open || wasOpen) return;
		setCurrentItemId(null);
		window.clearTimeout(timerRef.current);
		searchRef.current = "";
		clearPointerGrace();
		const timeoutId = window.setTimeout(() => {
			if (!wasOpenRef.current) return;
			const content = contentRef.current;
			const event = new CustomEvent("focusScope.autoFocusOnMount", {
				bubbles: false,
				cancelable: true
			});
			if (!content) {
				handleOpenAutoFocus(event);
				return;
			}
			content.dispatchEvent(event);
			if (!event.defaultPrevented) handleOpenAutoFocus(event);
		}, 0);
		return () => window.clearTimeout(timeoutId);
	}, [
		context.open,
		handleOpenAutoFocus,
		clearPointerGrace
	]);
	React.useEffect(() => {
		if (!context.open) {
			clearPointerGrace();
			pointerDirRef.current = null;
			lastPointerRef.current = null;
			verticalDeltaRef.current = 0;
		}
	}, [context.open, clearPointerGrace]);
	React.useEffect(() => {
		return () => {
			window.clearTimeout(timerRef.current);
			clearPointerGrace();
		};
	}, [clearPointerGrace]);
	useFocusGuards(context.content ? getOwnerDocument(context.content) : null);
	const updatePointerTracking = React.useCallback((event) => {
		const previousPointer = lastPointerRef.current;
		if (previousPointer) {
			const deltaX = event.clientX - previousPointer.x;
			const deltaY = event.clientY - previousPointer.y;
			if (deltaX !== 0) {
				pointerDirRef.current = deltaX > 0 ? "right" : "left";
				verticalDeltaRef.current = 0;
			} else if (deltaY !== 0) {
				verticalDeltaRef.current += Math.abs(deltaY);
				if (verticalDeltaRef.current >= 5) pointerDirRef.current = null;
			}
		}
		lastPointerRef.current = {
			x: event.clientX,
			y: event.clientY
		};
	}, []);
	const isPointerMovingToSubmenu = React.useCallback((event) => {
		if (event.type === "pointerleave") updatePointerTracking(event);
		const intent = pointerGraceIntentRef.current;
		if (!intent || pointerDirRef.current !== intent.side) return false;
		return isPointerInGraceArea(event, intent.area);
	}, [updatePointerTracking]);
	return /* @__PURE__ */ jsx(MenuContentProvider, {
		scope: __scopeMenu,
		searchRef,
		onItemEnter: React.useCallback((event, onGraceEnd) => {
			if (!context.open) {
				event.preventDefault();
				return;
			}
			if (isPointerMovingToSubmenu(event)) {
				pendingGraceActionRef.current = onGraceEnd ?? null;
				event.preventDefault();
				return;
			}
			clearPointerGrace();
		}, [
			context.open,
			isPointerMovingToSubmenu,
			clearPointerGrace
		]),
		onItemLeave: React.useCallback((event) => {
			pendingGraceActionRef.current = null;
			if (!context.open || isPointerMovingToSubmenu(event)) return;
			clearPointerGrace();
			contentRef.current?.focus();
			setCurrentItemId(null);
		}, [
			context.open,
			isPointerMovingToSubmenu,
			clearPointerGrace
		]),
		onTriggerLeave: React.useCallback((event) => {
			pendingGraceActionRef.current = null;
			if (isPointerMovingToSubmenu(event)) event.preventDefault();
		}, [isPointerMovingToSubmenu]),
		onPointerGraceIntentChange: React.useCallback((intent) => {
			if (!intent) {
				clearPointerGrace();
				return;
			}
			window.clearTimeout(pointerGraceTimerRef.current);
			pointerGraceIntentRef.current = intent;
			if (!lastPointerRef.current && intent.exitedTowardSubmenu) pointerDirRef.current = intent.side;
			pointerGraceTimerRef.current = window.setTimeout(handlePointerGraceEnd, 300);
		}, [clearPointerGrace, handlePointerGraceEnd]),
		children: /* @__PURE__ */ jsx(FocusScopeBranchProvider, {
			registry: isModal ? branchRegistry : null,
			children: /* @__PURE__ */ jsx(ScrollLockWrapper, {
				...scrollLockWrapperProps,
				children: /* @__PURE__ */ jsx(FocusScope, {
					asChild: true,
					trapped: trapFocus,
					branches: branchNodes,
					onMountAutoFocus: handleOpenAutoFocus,
					onUnmountAutoFocus: onCloseAutoFocus,
					children: /* @__PURE__ */ jsx(DismissableLayer, {
						asChild: true,
						disableOutsidePointerEvents,
						onEscapeKeyDown,
						onPointerDownOutside,
						onFocusOutside,
						onInteractOutside,
						onDismiss: () => {
							if (context.open) onDismiss?.();
						},
						children: /* @__PURE__ */ jsx(RovingFocusGroup, {
							asChild: true,
							...rovingFocusGroupScope,
							dir: rootContext.dir,
							orientation: "vertical",
							loop,
							currentTabStopId: currentItemId,
							onCurrentTabStopIdChange: setCurrentItemId,
							onEntryFocus: composeEventHandlers(onEntryFocus, (event) => {
								if (!rootContext.isUsingKeyboardRef.current) event.preventDefault();
							}),
							preventScrollOnEntryFocus: true,
							children: /* @__PURE__ */ jsx(PopperContent, {
								role: "menu",
								"aria-orientation": "vertical",
								"data-state": getOpenState(context.open),
								"data-radix-menu-content": "",
								dir: rootContext.dir,
								...popperScope,
								...contentProps,
								ref: composedRefs,
								style: {
									outline: "none",
									...contentProps.style
								},
								onKeyDownCapture: composeEventHandlers(props.onKeyDownCapture, () => {
									clearPointerGrace();
								}),
								onKeyDown: composeEventHandlers(contentProps.onKeyDown, (event) => {
									const isKeyDownInside = event.target.closest("[data-radix-menu-content]") === event.currentTarget;
									const isModifierKey = event.ctrlKey || event.altKey || event.metaKey;
									const isCharacterKey = event.key.length === 1;
									if (isKeyDownInside) {
										if (event.key === "Tab") event.preventDefault();
										if (!isModifierKey && isCharacterKey) handleTypeaheadSearch(event.key);
									}
									const content = contentRef.current;
									if (event.target !== content) return;
									if (!FIRST_LAST_KEYS.includes(event.key)) return;
									event.preventDefault();
									const candidateNodes = getItems().filter((item) => !item.disabled).map((item) => item.ref.current);
									if (LAST_KEYS.includes(event.key)) candidateNodes.reverse();
									focusFirst(candidateNodes);
								}),
								onBlur: composeEventHandlers(props.onBlur, (event) => {
									if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) clearPointerGrace();
									if (!event.currentTarget.contains(event.target)) {
										window.clearTimeout(timerRef.current);
										searchRef.current = "";
									}
								}),
								onPointerMoveCapture: composeEventHandlers(props.onPointerMoveCapture, whenMouse((event) => {
									const target = event.target;
									if (event.currentTarget.contains(target)) updatePointerTracking(event);
								})),
								onPointerLeave: composeEventHandlers(props.onPointerLeave, whenMouse(() => {
									pendingGraceActionRef.current = null;
								}))
							})
						})
					})
				})
			})
		})
	});
}, "MenuContentImpl"));
var MenuLabel = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuLabel2(props, forwardedRef) {
	const { __scopeMenu, ...labelProps } = props;
	return /* @__PURE__ */ jsx(Primitive.div, {
		...labelProps,
		ref: forwardedRef
	});
}, "MenuLabel"));
var ITEM_NAME$1 = "MenuItem";
var ITEM_SELECT = "menu.itemSelect";
var MenuItem = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuItem2(props, forwardedRef) {
	const { disabled = false, onSelect, ...itemProps } = props;
	const ref = React.useRef(null);
	const rootContext = useMenuRootContext(ITEM_NAME$1, props.__scopeMenu);
	const contentContext = useMenuContentContext(ITEM_NAME$1, props.__scopeMenu);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	const isPointerDownRef = React.useRef(false);
	const handleSelect = /* @__PURE__ */ __name$7(() => {
		const menuItem = ref.current;
		if (!disabled && menuItem) {
			const itemSelectEvent = new CustomEvent(ITEM_SELECT, {
				bubbles: true,
				cancelable: true
			});
			menuItem.addEventListener(ITEM_SELECT, (event) => onSelect?.(event), { once: true });
			dispatchDiscreteCustomEvent(menuItem, itemSelectEvent);
			if (itemSelectEvent.defaultPrevented) isPointerDownRef.current = false;
			else rootContext.onClose();
		}
	}, "handleSelect");
	return /* @__PURE__ */ jsx(MenuItemImpl, {
		...itemProps,
		ref: composedRefs,
		disabled,
		onClick: composeEventHandlers(props.onClick, handleSelect),
		onPointerDown: (event) => {
			props.onPointerDown?.(event);
			isPointerDownRef.current = true;
		},
		onPointerUp: composeEventHandlers(props.onPointerUp, (event) => {
			if (!isPointerDownRef.current) event.currentTarget?.click();
		}),
		onKeyDown: composeEventHandlers(props.onKeyDown, (event) => {
			if (disabled || event.target !== event.currentTarget) return;
			if (contentContext.searchRef.current !== "" && event.key === " ") return;
			if (SELECTION_KEYS$1.includes(event.key)) {
				event.currentTarget.click();
				event.preventDefault();
			}
		})
	});
}, "MenuItem"));
var MenuItemImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuItemImpl2(props, forwardedRef) {
	const { __scopeMenu, disabled = false, textValue, ...itemProps } = props;
	const contentContext = useMenuContentContext(ITEM_NAME$1, __scopeMenu);
	const rovingFocusGroupScope = useRovingFocusGroupScope(__scopeMenu);
	const ref = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	const [isFocused, setIsFocused] = React.useState(false);
	const [textContent, setTextContent] = React.useState("");
	React.useEffect(() => {
		const menuItem = ref.current;
		if (menuItem) setTextContent((menuItem.textContent ?? "").trim());
	}, [itemProps.children]);
	return /* @__PURE__ */ jsx(Collection$1.ItemSlot, {
		scope: __scopeMenu,
		disabled,
		textValue: textValue ?? textContent,
		children: /* @__PURE__ */ jsx(RovingFocusGroupItem, {
			asChild: true,
			...rovingFocusGroupScope,
			focusable: !disabled,
			children: /* @__PURE__ */ jsx(Primitive.div, {
				role: "menuitem",
				"data-highlighted": isFocused ? "" : void 0,
				"aria-disabled": disabled || void 0,
				"data-disabled": disabled ? "" : void 0,
				...itemProps,
				ref: composedRefs,
				onPointerMove: composeEventHandlers(props.onPointerMove, whenMouse((event) => {
					if (disabled) contentContext.onItemLeave(event);
					else {
						contentContext.onItemEnter(event, () => {
							ref.current?.focus({ preventScroll: true });
						});
						if (!event.defaultPrevented) event.currentTarget.focus({ preventScroll: true });
					}
				})),
				onPointerLeave: composeEventHandlers(props.onPointerLeave, whenMouse((event) => contentContext.onItemLeave(event))),
				onFocus: composeEventHandlers(props.onFocus, () => setIsFocused(true)),
				onBlur: composeEventHandlers(props.onBlur, () => setIsFocused(false))
			})
		})
	});
}, "MenuItemImpl"));
var MenuCheckboxItem = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuCheckboxItem2(props, forwardedRef) {
	const { checked = false, onCheckedChange, ...checkboxItemProps } = props;
	return /* @__PURE__ */ jsx(ItemIndicatorProvider, {
		scope: props.__scopeMenu,
		checked,
		children: /* @__PURE__ */ jsx(MenuItem, {
			role: "menuitemcheckbox",
			"aria-checked": isIndeterminate(checked) ? "mixed" : checked,
			...checkboxItemProps,
			ref: forwardedRef,
			"data-state": getCheckedState(checked),
			onSelect: composeEventHandlers(checkboxItemProps.onSelect, () => onCheckedChange?.(isIndeterminate(checked) ? true : !checked), { checkForDefaultPrevented: false })
		})
	});
}, "MenuCheckboxItem"));
var [RadioGroupProvider, useRadioGroupContext] = createMenuContext("MenuRadioGroup", {
	value: void 0,
	onValueChange: /* @__PURE__ */ __name$7(() => {}, "onValueChange")
});
var ITEM_INDICATOR_NAME$1 = "MenuItemIndicator";
var [ItemIndicatorProvider, useItemIndicatorContext] = createMenuContext(ITEM_INDICATOR_NAME$1, { checked: false });
var MenuItemIndicator = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuItemIndicator2(props, forwardedRef) {
	const { __scopeMenu, forceMount, ...itemIndicatorProps } = props;
	const indicatorContext = useItemIndicatorContext(ITEM_INDICATOR_NAME$1, __scopeMenu);
	return /* @__PURE__ */ jsx(Presence, {
		present: forceMount || isIndeterminate(indicatorContext.checked) || indicatorContext.checked === true,
		children: /* @__PURE__ */ jsx(Primitive.span, {
			...itemIndicatorProps,
			ref: forwardedRef,
			"data-state": getCheckedState(indicatorContext.checked)
		})
	});
}, "MenuItemIndicator"));
var MenuSeparator = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$7(function MenuSeparator2(props, forwardedRef) {
	const { __scopeMenu, ...separatorProps } = props;
	return /* @__PURE__ */ jsx(Primitive.div, {
		role: "separator",
		"aria-orientation": "horizontal",
		...separatorProps,
		ref: forwardedRef
	});
}, "MenuSeparator"));
var [MenuSubProvider, useMenuSubContext] = createMenuContext("MenuSub");
function getOpenState(open) {
	return open ? "open" : "closed";
}
__name$7(getOpenState, "getOpenState");
function isIndeterminate(checked) {
	return checked === "indeterminate";
}
__name$7(isIndeterminate, "isIndeterminate");
function getCheckedState(checked) {
	return isIndeterminate(checked) ? "indeterminate" : checked ? "checked" : "unchecked";
}
__name$7(getCheckedState, "getCheckedState");
function focusFirst(candidates) {
	for (const candidate of candidates) {
		const PREVIOUSLY_FOCUSED_ELEMENT = getRootActiveElement(candidate);
		if (candidate === PREVIOUSLY_FOCUSED_ELEMENT) return;
		candidate.focus();
		if (getRootActiveElement(candidate) !== PREVIOUSLY_FOCUSED_ELEMENT) return;
	}
}
__name$7(focusFirst, "focusFirst");
function getNextMatch(values, search, currentMatch) {
	const normalizedSearch = search.length > 1 && Array.from(search).every((char) => char === search[0]) ? search[0] : search;
	const currentMatchIndex = currentMatch ? values.indexOf(currentMatch) : -1;
	let wrappedValues = wrapArray(values, Math.max(currentMatchIndex, 0));
	if (normalizedSearch.length === 1) wrappedValues = wrappedValues.filter((v) => v !== currentMatch);
	const nextMatch = wrappedValues.find((value) => value.toLowerCase().startsWith(normalizedSearch.toLowerCase()));
	return nextMatch !== currentMatch ? nextMatch : void 0;
}
__name$7(getNextMatch, "getNextMatch");
function isPointInPolygon$1(point, polygon) {
	const { x, y } = point;
	let inside = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const ii = polygon[i];
		const jj = polygon[j];
		const xi = ii.x;
		const yi = ii.y;
		const xj = jj.x;
		const yj = jj.y;
		if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}
__name$7(isPointInPolygon$1, "isPointInPolygon");
function isPointerInGraceArea(event, area) {
	if (!area) return false;
	return isPointInPolygon$1({
		x: event.clientX,
		y: event.clientY
	}, area);
}
__name$7(isPointerInGraceArea, "isPointerInGraceArea");
// node_modules/@radix-ui/react-dropdown-menu/dist/index.mjs
var __defProp$6 = Object.defineProperty;
var __name$6 = (target, value) => __defProp$6(target, "name", {
	value,
	configurable: true
});
var DROPDOWN_MENU_NAME = "DropdownMenu";
var [createDropdownMenuContext, createDropdownMenuScope] = /* @__PURE__ */ createContextScope(DROPDOWN_MENU_NAME, [createMenuScope]);
var useMenuScope = createMenuScope();
var [DropdownMenuProvider, useDropdownMenuContext] = createDropdownMenuContext(DROPDOWN_MENU_NAME);
var DropdownMenu$1 = /* @__PURE__ */ __name$6((props) => {
	const { __scopeDropdownMenu, children, dir, open: openProp, defaultOpen, onOpenChange, modal = true } = props;
	const menuScope = useMenuScope(__scopeDropdownMenu);
	const triggerRef = React.useRef(null);
	const [open, setOpen] = useControllableState({
		prop: openProp,
		defaultProp: defaultOpen ?? false,
		onChange: onOpenChange,
		caller: DROPDOWN_MENU_NAME
	});
	return /* @__PURE__ */ jsx(DropdownMenuProvider, {
		scope: __scopeDropdownMenu,
		triggerId: useId(),
		triggerRef,
		contentId: useId(),
		open,
		onOpenChange: setOpen,
		onOpenToggle: React.useCallback(() => setOpen((prevOpen) => !prevOpen), [setOpen]),
		modal,
		children: /* @__PURE__ */ jsx(Menu, {
			...menuScope,
			open,
			onOpenChange: setOpen,
			dir,
			modal,
			children
		})
	});
}, "DropdownMenu");
var TRIGGER_NAME$2 = "DropdownMenuTrigger";
var DropdownMenuTrigger$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$6(function DropdownMenuTrigger2(props, forwardedRef) {
	const { __scopeDropdownMenu, disabled = false, ...triggerProps } = props;
	const context = useDropdownMenuContext(TRIGGER_NAME$2, __scopeDropdownMenu);
	const menuScope = useMenuScope(__scopeDropdownMenu);
	const composedRefs = useComposedRefs(forwardedRef, context.triggerRef);
	return /* @__PURE__ */ jsx(MenuAnchor, {
		asChild: true,
		...menuScope,
		children: /* @__PURE__ */ jsx(Primitive.button, {
			type: "button",
			id: context.triggerId,
			"aria-haspopup": "menu",
			"aria-expanded": context.open,
			"aria-controls": context.open ? context.contentId : void 0,
			"data-state": context.open ? "open" : "closed",
			"data-disabled": disabled ? "" : void 0,
			disabled,
			...triggerProps,
			ref: composedRefs,
			onPointerDown: composeEventHandlers(props.onPointerDown, (event) => {
				if (!disabled && event.button === 0 && event.ctrlKey === false) {
					context.onOpenToggle();
					if (!context.open) event.preventDefault();
				}
			}),
			onKeyDown: composeEventHandlers(props.onKeyDown, (event) => {
				if (disabled) return;
				if (["Enter", " "].includes(event.key)) context.onOpenToggle();
				if (event.key === "ArrowDown") context.onOpenChange(true);
				if ([
					"Enter",
					" ",
					"ArrowDown"
				].includes(event.key)) event.preventDefault();
			})
		})
	});
}, "DropdownMenuTrigger"));
var DropdownMenuPortal = /* @__PURE__ */ __name$6((props) => {
	const { __scopeDropdownMenu, ...portalProps } = props;
	const menuScope = useMenuScope(__scopeDropdownMenu);
	return /* @__PURE__ */ jsx(MenuPortal, {
		...menuScope,
		...portalProps
	});
}, "DropdownMenuPortal");
var CONTENT_NAME$3 = "DropdownMenuContent";
var DropdownMenuContent$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$6(function DropdownMenuContent2(props, forwardedRef) {
	const { __scopeDropdownMenu, ...contentProps } = props;
	const context = useDropdownMenuContext(CONTENT_NAME$3, __scopeDropdownMenu);
	const menuScope = useMenuScope(__scopeDropdownMenu);
	const hasInteractedOutsideRef = React.useRef(false);
	React.useEffect(() => {
		if (context.open) hasInteractedOutsideRef.current = false;
	}, [context.open]);
	return /* @__PURE__ */ jsx(MenuContent, {
		id: context.contentId,
		"aria-labelledby": context.triggerId,
		...menuScope,
		...contentProps,
		ref: forwardedRef,
		onCloseAutoFocus: composeEventHandlers(props.onCloseAutoFocus, (event) => {
			if (!hasInteractedOutsideRef.current) context.triggerRef.current?.focus();
			hasInteractedOutsideRef.current = false;
			event.preventDefault();
		}),
		onInteractOutside: composeEventHandlers(props.onInteractOutside, (event) => {
			const originalEvent = event.detail.originalEvent;
			const ctrlLeftClick = originalEvent.button === 0 && originalEvent.ctrlKey === true;
			const isRightClick = originalEvent.button === 2 || ctrlLeftClick;
			if (originalEvent.type === "pointerdown" && originalEvent.button === 0 && originalEvent.ctrlKey === false && context.triggerRef.current?.contains(event.target)) {
				event.preventDefault();
				return;
			}
			if (!context.modal || isRightClick) hasInteractedOutsideRef.current = true;
		}),
		style: {
			...props.style,
			"--radix-dropdown-menu-content-transform-origin": "var(--radix-popper-transform-origin)",
			"--radix-dropdown-menu-content-available-width": "var(--radix-popper-available-width)",
			"--radix-dropdown-menu-content-available-height": "var(--radix-popper-available-height)",
			"--radix-dropdown-menu-trigger-width": "var(--radix-popper-anchor-width)",
			"--radix-dropdown-menu-trigger-height": "var(--radix-popper-anchor-height)"
		}
	});
}, "DropdownMenuContent"));
var DropdownMenuLabel$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$6(function DropdownMenuLabel2(props, forwardedRef) {
	const { __scopeDropdownMenu, ...labelProps } = props;
	const menuScope = useMenuScope(__scopeDropdownMenu);
	return /* @__PURE__ */ jsx(MenuLabel, {
		...menuScope,
		...labelProps,
		ref: forwardedRef
	});
}, "DropdownMenuLabel"));
var DropdownMenuItem$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$6(function DropdownMenuItem2(props, forwardedRef) {
	const { __scopeDropdownMenu, ...itemProps } = props;
	const menuScope = useMenuScope(__scopeDropdownMenu);
	return /* @__PURE__ */ jsx(MenuItem, {
		...menuScope,
		...itemProps,
		ref: forwardedRef
	});
}, "DropdownMenuItem"));
var DropdownMenuCheckboxItem$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$6(function DropdownMenuCheckboxItem2(props, forwardedRef) {
	const { __scopeDropdownMenu, ...checkboxItemProps } = props;
	const menuScope = useMenuScope(__scopeDropdownMenu);
	return /* @__PURE__ */ jsx(MenuCheckboxItem, {
		...menuScope,
		...checkboxItemProps,
		ref: forwardedRef
	});
}, "DropdownMenuCheckboxItem"));
var DropdownMenuItemIndicator = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$6(function DropdownMenuItemIndicator2(props, forwardedRef) {
	const { __scopeDropdownMenu, ...itemIndicatorProps } = props;
	const menuScope = useMenuScope(__scopeDropdownMenu);
	return /* @__PURE__ */ jsx(MenuItemIndicator, {
		...menuScope,
		...itemIndicatorProps,
		ref: forwardedRef
	});
}, "DropdownMenuItemIndicator"));
var DropdownMenuSeparator$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$6(function DropdownMenuSeparator2(props, forwardedRef) {
	const { __scopeDropdownMenu, ...separatorProps } = props;
	const menuScope = useMenuScope(__scopeDropdownMenu);
	return /* @__PURE__ */ jsx(MenuSeparator, {
		...menuScope,
		...separatorProps,
		ref: forwardedRef
	});
}, "DropdownMenuSeparator"));
// node_modules/@radix-ui/react-label/dist/index.mjs
var __defProp$5 = Object.defineProperty;
var __name$5 = (target, value) => __defProp$5(target, "name", {
	value,
	configurable: true
});
var Label$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$5(function Label2(props, forwardedRef) {
	return /* @__PURE__ */ jsx(Primitive.label, {
		...props,
		ref: forwardedRef,
		onMouseDown: (event) => {
			if (event.target.closest("button, input, select, textarea")) return;
			props.onMouseDown?.(event);
			if (!event.defaultPrevented && event.detail > 1) event.preventDefault();
		}
	});
}, "Label"));
// node_modules/@radix-ui/utils/dist/math.mjs
var __defProp$4 = Object.defineProperty;
var __name$4 = (target, value) => __defProp$4(target, "name", {
	value,
	configurable: true
});
function rectEquals(rect1, rect2) {
	return rect1.width === rect2.width && rect1.height === rect2.height && rect1.top === rect2.top && rect1.right === rect2.right && rect1.bottom === rect2.bottom && rect1.left === rect2.left;
}
__name$4(rectEquals, "rectEquals");
function clamp(value, [min, max]) {
	return Math.min(max, Math.max(min, value));
}
__name$4(clamp, "clamp");
// node_modules/@radix-ui/react-popover/dist/index.mjs
var __defProp$3 = Object.defineProperty;
var __name$3 = (target, value) => __defProp$3(target, "name", {
	value,
	configurable: true
});
var POPOVER_NAME = "Popover";
var [createPopoverContext, createPopoverScope] = /* @__PURE__ */ createContextScope(POPOVER_NAME, [createPopperScope]);
var usePopperScope$2 = createPopperScope();
var [PopoverProvider, usePopoverContext] = createPopoverContext(POPOVER_NAME);
var Popover$1 = /* @__PURE__ */ __name$3((props) => {
	const { __scopePopover, children, open: openProp, defaultOpen, onOpenChange, modal = false } = props;
	const popperScope = usePopperScope$2(__scopePopover);
	const triggerRef = React.useRef(null);
	const contentRef = React.useRef(null);
	const focusProxyRef = React.useRef(null);
	const beforeGuardRef = React.useRef(null);
	const afterGuardRef = React.useRef(null);
	const restoreContentTabOrderRef = React.useRef(() => {});
	const [hasCustomAnchor, setHasCustomAnchor] = React.useState(false);
	const [hasFocusProxy, setHasFocusProxy] = React.useState(false);
	const [titleCount, setTitleCount] = React.useState(0);
	const [descriptionCount, setDescriptionCount] = React.useState(0);
	const [open, setOpen] = useControllableState({
		prop: openProp,
		defaultProp: defaultOpen ?? false,
		onChange: onOpenChange,
		caller: POPOVER_NAME
	});
	return /* @__PURE__ */ jsx(Popper, {
		...popperScope,
		children: /* @__PURE__ */ jsx(PopoverProvider, {
			scope: __scopePopover,
			contentId: useId(),
			titleId: useId(),
			descriptionId: useId(),
			titlePresent: titleCount > 0,
			descriptionPresent: descriptionCount > 0,
			setTitleCount,
			setDescriptionCount,
			triggerRef,
			contentRef,
			focusProxyRef,
			beforeGuardRef,
			afterGuardRef,
			open,
			onOpenChange: setOpen,
			onOpenToggle: React.useCallback(() => setOpen((prevOpen) => !prevOpen), [setOpen]),
			hasCustomAnchor,
			onCustomAnchorAdd: React.useCallback(() => setHasCustomAnchor(true), []),
			onCustomAnchorRemove: React.useCallback(() => setHasCustomAnchor(false), []),
			hasFocusProxy,
			onFocusProxyAdd: React.useCallback(() => setHasFocusProxy(true), []),
			onFocusProxyRemove: React.useCallback(() => setHasFocusProxy(false), []),
			onContentTabOrderRemove: React.useCallback(() => {
				const content = contentRef.current;
				if (content) {
					restoreContentTabOrderRef.current();
					const guards = [beforeGuardRef.current, afterGuardRef.current].filter((guard) => guard !== null);
					restoreContentTabOrderRef.current = removeFromTabOrder([...getTabbableCandidates(content, { includeUncheckedRadios: true }), ...guards]);
				}
			}, []),
			onContentTabOrderRestore: React.useCallback(() => {
				restoreContentTabOrderRef.current();
				restoreContentTabOrderRef.current = () => {};
			}, []),
			modal,
			children
		})
	});
}, "Popover");
var ANCHOR_NAME = "PopoverAnchor";
var PopoverAnchor$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$3(function PopoverAnchor2(props, forwardedRef) {
	const { __scopePopover, ...anchorProps } = props;
	const context = usePopoverContext(ANCHOR_NAME, __scopePopover);
	const popperScope = usePopperScope$2(__scopePopover);
	const { onCustomAnchorAdd, onCustomAnchorRemove } = context;
	React.useEffect(() => {
		onCustomAnchorAdd();
		return () => onCustomAnchorRemove();
	}, [onCustomAnchorAdd, onCustomAnchorRemove]);
	return /* @__PURE__ */ jsx(PopperAnchor, {
		...popperScope,
		...anchorProps,
		ref: forwardedRef
	});
}, "PopoverAnchor"));
var PORTAL_NAME$1 = "PopoverPortal";
var [PortalProvider$2, usePortalContext$2] = createPopoverContext(PORTAL_NAME$1, { forceMount: void 0 });
var PopoverPortal = /* @__PURE__ */ __name$3((props) => {
	const { __scopePopover, forceMount, children, container } = props;
	const context = usePopoverContext(PORTAL_NAME$1, __scopePopover);
	return /* @__PURE__ */ jsx(PortalProvider$2, {
		scope: __scopePopover,
		forceMount,
		children: /* @__PURE__ */ jsx(Presence, {
			present: forceMount || context.open,
			children: /* @__PURE__ */ jsx(Portal, {
				asChild: true,
				container,
				children
			})
		})
	});
}, "PopoverPortal");
var CONTENT_NAME$2 = "PopoverContent";
var PopoverContent$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$3(function PopoverContent2(props, forwardedRef) {
	const portalContext = usePortalContext$2(CONTENT_NAME$2, props.__scopePopover);
	const { forceMount = portalContext.forceMount, ...contentProps } = props;
	const context = usePopoverContext(CONTENT_NAME$2, props.__scopePopover);
	return /* @__PURE__ */ jsx(Presence, {
		present: forceMount || context.open,
		children: context.modal ? /* @__PURE__ */ jsx(PopoverContentModal, {
			...contentProps,
			ref: forwardedRef
		}) : /* @__PURE__ */ jsx(PopoverContentNonModal, {
			...contentProps,
			ref: forwardedRef
		})
	});
}, "PopoverContent"));
var Slot$1 = /* @__PURE__ */ createSlot("PopoverContent.RemoveScroll");
var PopoverContentModal = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$3(function PopoverContentModal2(props, forwardedRef) {
	const context = usePopoverContext(CONTENT_NAME$2, props.__scopePopover);
	const contentRef = React.useRef(null);
	const [content, setContent] = React.useState(null);
	const composedRefs = useComposedRefs(forwardedRef, contentRef, setContent);
	const isRightClickOutsideRef = React.useRef(false);
	useFocusGuards(content ? getOwnerDocument(content) : null);
	const { nodes: branchNodes, registry: branchRegistry } = useFocusScopeBranchRegistry();
	const portalRegistry = usePortalRegistry();
	React.useEffect(() => {
		const content2 = contentRef.current;
		if (content2) {
			const ownerDocument = getOwnerDocument(content2);
			const portalledElements = [...portalRegistry.elements].filter((element) => getOwnerDocument(element) === ownerDocument);
			const hiddenOthers = hideOthers(/* @__PURE__ */ new Set([content2, ...portalledElements]), ownerDocument.body);
			const unsubscribe = portalRegistry.subscribe((element) => {
				if (getOwnerDocument(element) === ownerDocument) return hiddenOthers.keep(element);
			});
			return () => {
				unsubscribe();
				hiddenOthers();
			};
		}
	}, [portalRegistry]);
	return /* @__PURE__ */ jsx(PortalRegistryProvider, {
		registry: portalRegistry,
		children: /* @__PURE__ */ jsx(ReactRemoveScroll, {
			as: Slot$1,
			allowPinchZoom: true,
			shards: React.useMemo(() => [contentRef, ...branchNodes.map((node) => ({ current: node }))], [contentRef, branchNodes]),
			children: /* @__PURE__ */ jsx(PopoverContentImpl, {
				...props,
				ref: composedRefs,
				branchNodes,
				branchRegistry,
				trapFocus: context.open,
				disableOutsidePointerEvents: true,
				onCloseAutoFocus: composeEventHandlers(props.onCloseAutoFocus, (event) => {
					event.preventDefault();
					if (!isRightClickOutsideRef.current) context.triggerRef.current?.focus();
				}),
				onPointerDownOutside: composeEventHandlers(props.onPointerDownOutside, (event) => {
					const originalEvent = event.detail.originalEvent;
					const ctrlLeftClick = originalEvent.button === 0 && originalEvent.ctrlKey === true;
					const isRightClick = originalEvent.button === 2 || ctrlLeftClick;
					isRightClickOutsideRef.current = isRightClick;
				}, { checkForDefaultPrevented: false }),
				onFocusOutside: composeEventHandlers(props.onFocusOutside, (event) => event.preventDefault(), { checkForDefaultPrevented: false })
			})
		})
	});
}, "PopoverContentModal"));
var PopoverContentNonModal = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$3(function PopoverContentNonModal2(props, forwardedRef) {
	const context = usePopoverContext(CONTENT_NAME$2, props.__scopePopover);
	const hasInteractedOutsideRef = React.useRef(false);
	const hasPointerDownOutsideRef = React.useRef(false);
	React.useEffect(() => {
		if (context.open) {
			hasInteractedOutsideRef.current = false;
			hasPointerDownOutsideRef.current = false;
		}
	}, [context.open]);
	const followsTriggerTabOrder = props.loopFocus === false && context.open;
	const tabBoundary = useFocusScopeTabBoundary();
	const blurTimerRef = React.useRef(0);
	const { onFocusProxyAdd, onFocusProxyRemove, onContentTabOrderRemove, onContentTabOrderRestore } = context;
	React.useEffect(() => {
		if (followsTriggerTabOrder) {
			onFocusProxyAdd();
			return () => onFocusProxyRemove();
		}
	}, [
		followsTriggerTabOrder,
		onFocusProxyAdd,
		onFocusProxyRemove
	]);
	React.useEffect(() => {
		if (followsTriggerTabOrder && context.open) return () => {
			window.clearTimeout(blurTimerRef.current);
			onContentTabOrderRestore();
		};
	}, [
		followsTriggerTabOrder,
		context.open,
		onContentTabOrderRestore
	]);
	function isTabOrderNode(node) {
		return node === context.focusProxyRef.current || node === context.beforeGuardRef.current || node === context.afterGuardRef.current || isNode$1(node) && !!context.contentRef.current?.contains(node);
	}
	__name$3(isTabOrderNode, "isTabOrderNode");
	return /* @__PURE__ */ jsxs(Fragment, { children: [
		followsTriggerTabOrder && context.open && /* @__PURE__ */ jsx(DismissableLayerBranch, {
			asChild: true,
			children: /* @__PURE__ */ jsx(VisuallyHidden, {
				"aria-hidden": true,
				tabIndex: 0,
				"data-radix-popover-focus-sentinel": "before",
				ref: context.beforeGuardRef,
				onFocus: (event) => {
					if (isInTabOrder(event.currentTarget)) {
						context.triggerRef.current?.focus();
						onContentTabOrderRemove();
					}
				}
			})
		}),
		/* @__PURE__ */ jsx(PopoverContentImpl, {
			...props,
			ref: forwardedRef,
			trapFocus: false,
			disableOutsidePointerEvents: false,
			onOpenAutoFocus: composeEventHandlers(props.onOpenAutoFocus, (event) => {
				const content = event.currentTarget;
				const isFocusOutside = !content.contains(getRootActiveElement(content));
				if (followsTriggerTabOrder && event.defaultPrevented && isFocusOutside) onContentTabOrderRemove();
			}, { checkForDefaultPrevented: false }),
			onFocusCapture: composeEventHandlers(props.onFocusCapture, () => {
				if (followsTriggerTabOrder) {
					window.clearTimeout(blurTimerRef.current);
					onContentTabOrderRestore();
				}
			}),
			onBlurCapture: composeEventHandlers(props.onBlurCapture, (event) => {
				if (!followsTriggerTabOrder || isTabOrderNode(event.relatedTarget)) return;
				if (event.relatedTarget) {
					onContentTabOrderRemove();
					return;
				}
				const content = event.currentTarget;
				window.clearTimeout(blurTimerRef.current);
				blurTimerRef.current = window.setTimeout(() => {
					if (!content.contains(getRootActiveElement(content))) onContentTabOrderRemove();
				}, 0);
			}),
			onKeyDown: composeEventHandlers(props.onKeyDown, (event) => {
				const content = context.contentRef.current;
				const focusProxy = context.focusProxyRef.current;
				if (!(event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey) || !followsTriggerTabOrder || !content || !focusProxy) return;
				const target = event.target;
				let isLast = getTabbableCandidates(content).reverse().find(isVisible) === target;
				if (!isLast && isRadioInputElement(target)) {
					const candidates = getTabbableCandidates(content, { position: target });
					isLast = candidates.includes(target) && !getNextTabbableCandidates(candidates, target).some(isVisible);
				}
				if (!isLast || isFrame(target)) return;
				const next = getCandidatesAfter(focusProxy, content, tabBoundary, { wrap: false }).find((candidate) => isVisible(candidate) && !candidate.closest("[inert]"));
				if (next && isFrame(next) && !next.contentDocument) {
					focusProxy.focus();
					onContentTabOrderRemove();
				}
			}),
			onCloseAutoFocus: (event) => {
				props.onCloseAutoFocus?.(event);
				if (!event.defaultPrevented) {
					if (!hasInteractedOutsideRef.current) context.triggerRef.current?.focus();
					event.preventDefault();
				}
				hasInteractedOutsideRef.current = false;
				hasPointerDownOutsideRef.current = false;
			},
			onInteractOutside: (event) => {
				props.onInteractOutside?.(event);
				const target = event.target;
				const targetIsTrigger = context.triggerRef.current?.contains(target);
				const isTabOrderFocusOnTrigger = followsTriggerTabOrder && targetIsTrigger && event.detail.originalEvent.type === "focusin";
				const isTriggerPress = targetIsTrigger && event.detail.originalEvent.type === "pointerdown";
				if (!event.defaultPrevented && !isTabOrderFocusOnTrigger && !isTriggerPress) {
					hasInteractedOutsideRef.current = true;
					if (event.detail.originalEvent.type === "pointerdown") hasPointerDownOutsideRef.current = true;
				}
				if (followsTriggerTabOrder && event.detail.originalEvent.type === "focusin") onContentTabOrderRemove();
				if (targetIsTrigger) event.preventDefault();
				if (event.detail.originalEvent.type === "focusin" && hasPointerDownOutsideRef.current) event.preventDefault();
			}
		}),
		followsTriggerTabOrder && context.open && /* @__PURE__ */ jsx(DismissableLayerBranch, {
			asChild: true,
			children: /* @__PURE__ */ jsx(VisuallyHidden, {
				"aria-hidden": true,
				tabIndex: 0,
				"data-radix-popover-focus-sentinel": "after",
				ref: context.afterGuardRef,
				onFocus: (event) => {
					const content = context.contentRef.current;
					const element = context.focusProxyRef.current ?? context.triggerRef.current;
					if (!content || !element || !isInTabOrder(event.currentTarget)) return;
					if (!focusCandidates(getCandidatesAfter(element, content, tabBoundary), "forward")) event.currentTarget.blur();
					onContentTabOrderRemove();
				}
			})
		})
	] });
}, "PopoverContentNonModal"));
var PopoverContentImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$3(function PopoverContentImpl2(props, forwardedRef) {
	const { __scopePopover, trapFocus, loopFocus = true, onOpenAutoFocus, onCloseAutoFocus, disableOutsidePointerEvents, onEscapeKeyDown, onPointerDownOutside, onFocusOutside, onInteractOutside, "aria-describedby": ariaDescribedby, branchNodes, branchRegistry, ...contentProps } = props;
	const context = usePopoverContext(CONTENT_NAME$2, __scopePopover);
	const popperScope = usePopperScope$2(__scopePopover);
	const [contentNode, setContentNode] = React.useState(null);
	const composedRefs = useComposedRefs(forwardedRef, setContentNode, context.contentRef);
	useFocusScopeBranch(contentNode);
	return /* @__PURE__ */ jsx(FocusScopeBranchProvider, {
		registry: branchRegistry,
		children: /* @__PURE__ */ jsx(FocusScope, {
			asChild: true,
			loop: trapFocus || loopFocus,
			trapped: trapFocus,
			branches: branchNodes,
			onMountAutoFocus: onOpenAutoFocus,
			onUnmountAutoFocus: onCloseAutoFocus,
			children: /* @__PURE__ */ jsx(DismissableLayer, {
				asChild: true,
				disableOutsidePointerEvents,
				onInteractOutside,
				onEscapeKeyDown,
				onPointerDownOutside,
				onFocusOutside,
				onDismiss: () => context.onOpenChange(false),
				deferPointerDownOutside: true,
				children: /* @__PURE__ */ jsx(PopperContent, {
					"data-state": getState(context.open),
					role: "dialog",
					id: context.contentId,
					"aria-labelledby": context.titlePresent ? context.titleId : void 0,
					"aria-describedby": context.descriptionPresent ? concatAriaDescribedby(ariaDescribedby, context.descriptionId) : ariaDescribedby,
					...popperScope,
					...contentProps,
					ref: composedRefs,
					style: {
						...contentProps.style,
						"--radix-popover-content-transform-origin": "var(--radix-popper-transform-origin)",
						"--radix-popover-content-available-width": "var(--radix-popper-available-width)",
						"--radix-popover-content-available-height": "var(--radix-popper-available-height)",
						"--radix-popover-trigger-width": "var(--radix-popper-anchor-width)",
						"--radix-popover-trigger-height": "var(--radix-popper-anchor-height)"
					}
				})
			})
		})
	});
}, "PopoverContentImpl"));
function getState(open) {
	return open ? "open" : "closed";
}
__name$3(getState, "getState");
function removeFromTabOrder(elements) {
	const tabIndexAttributes = new Map(elements.map((element) => [element, element.getAttribute("tabindex")]));
	for (const element of elements) element.setAttribute("tabindex", "-1");
	return () => {
		for (const [element, tabIndex] of tabIndexAttributes) if (tabIndex === null) element.removeAttribute("tabindex");
		else element.setAttribute("tabindex", tabIndex);
	};
}
__name$3(removeFromTabOrder, "removeFromTabOrder");
function isInTabOrder(guard) {
	return guard.tabIndex >= 0;
}
__name$3(isInTabOrder, "isInTabOrder");
function getTabbableCandidates(container, { position, skippedElements = [], includeUncheckedRadios = false } = {}) {
	const candidates = [];
	const isUntabbableRadio = createUntabbableRadioCheck();
	function addCandidatesInside(parent) {
		for (const element of getRenderedChildren(parent)) {
			if (isTabbableCandidate(element) && (includeUncheckedRadios || !isUntabbableRadio(element)) || element === position) candidates.push(element);
			if ((!element.shadowRoot || Number(element.getAttribute("tabindex")) >= 0) && !skippedElements.includes(element)) addCandidatesInside(element);
		}
	}
	__name$3(addCandidatesInside, "addCandidatesInside");
	addCandidatesInside(container);
	return candidates;
}
__name$3(getTabbableCandidates, "getTabbableCandidates");
function getRenderedChildren(parent) {
	if ("assignedElements" in parent) {
		const assignedElements = parent.assignedElements();
		if (assignedElements.length > 0) return assignedElements;
	}
	return Array.from(("shadowRoot" in parent && parent.shadowRoot || parent).children);
}
__name$3(getRenderedChildren, "getRenderedChildren");
function getShadowHost(node) {
	const rootNode = node.getRootNode();
	return "host" in rootNode ? rootNode.host : null;
}
__name$3(getShadowHost, "getShadowHost");
function containsNode(parent, node) {
	let current = node;
	while (current && !parent.contains(current)) current = getShadowHost(current);
	return current !== null;
}
__name$3(containsNode, "containsNode");
function focusCandidates(candidates, direction) {
	return (direction === "forward" ? candidates : [...candidates].reverse()).some((candidate) => {
		if (!isVisible(candidate)) return false;
		const previouslyFocusedElement = getRootActiveElement(candidate);
		candidate.focus();
		if (getRootActiveElement(candidate) === previouslyFocusedElement) return false;
		const frameBody = isFrame(candidate) ? candidate.contentDocument?.body : null;
		if (frameBody) focusCandidates(getTabbableCandidates(frameBody), direction);
		return true;
	});
}
__name$3(focusCandidates, "focusCandidates");
function getCandidatesAfter(element, content, tabBoundary, { wrap = true } = {}) {
	const candidatesAfter = [];
	const skippedElements = [content];
	let position = element;
	while (true) {
		const host = getShadowHost(position);
		const boundary = tabBoundary?.contains(position) ? tabBoundary : null;
		const container = host ? position.getRootNode() : getOwnerDocument(element).body;
		const candidates = getTabbableCandidates(boundary ?? container, {
			position,
			skippedElements
		});
		candidatesAfter.push(...candidates.slice(candidates.indexOf(position) + 1));
		if (boundary) {
			if (wrap) candidatesAfter.push(...getTabbableCandidates(boundary, { skippedElements: [content] }));
			break;
		}
		if (!host) break;
		position = host;
		skippedElements.push(host);
	}
	return candidatesAfter.filter((candidate) => {
		const sentinel = candidate.getAttribute("data-radix-popover-focus-sentinel");
		if (sentinel === null) return candidate !== content;
		const guardedElement = candidate.previousElementSibling;
		return sentinel === "after" && !!guardedElement && containsNode(guardedElement, element);
	});
}
__name$3(getCandidatesAfter, "getCandidatesAfter");
// node_modules/@radix-ui/react-progress/dist/index.mjs
var __defProp$2 = Object.defineProperty;
var __name$2 = (target, value) => __defProp$2(target, "name", {
	value,
	configurable: true
});
var PROGRESS_NAME = "Progress";
var DEFAULT_MAX = 100;
var [createProgressContext, createProgressScope] = /* @__PURE__ */ createContextScope(PROGRESS_NAME);
var [ProgressProvider, useProgressContext] = createProgressContext(PROGRESS_NAME);
var Progress$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$2(function Progress2(props, forwardedRef) {
	const { __scopeProgress, value: valueProp = null, max: maxProp, getValueLabel = defaultGetValueLabel, ...progressProps } = props;
	if ((maxProp || maxProp === 0) && !isValidMaxNumber(maxProp)) console.error(getInvalidMaxError(`${maxProp}`, "Progress"));
	const max = isValidMaxNumber(maxProp) ? maxProp : DEFAULT_MAX;
	if (valueProp !== null && !isValidValueNumber(valueProp, max)) console.error(getInvalidValueError(`${valueProp}`, "Progress"));
	const value = isValidValueNumber(valueProp, max) ? valueProp : null;
	const valueLabel = isNumber(value) ? getValueLabel(value, max) : void 0;
	return /* @__PURE__ */ jsx(ProgressProvider, {
		scope: __scopeProgress,
		value,
		max,
		children: /* @__PURE__ */ jsx(Primitive.div, {
			"aria-valuemax": max,
			"aria-valuemin": 0,
			"aria-valuenow": isNumber(value) ? value : void 0,
			"aria-valuetext": valueLabel,
			role: "progressbar",
			"data-state": getProgressState(value, max),
			"data-value": value ?? void 0,
			"data-max": max,
			...progressProps,
			ref: forwardedRef
		})
	});
}, "Progress"));
var INDICATOR_NAME = "ProgressIndicator";
var ProgressIndicator = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$2(function ProgressIndicator2(props, forwardedRef) {
	const { __scopeProgress, ...indicatorProps } = props;
	const context = useProgressContext(INDICATOR_NAME, __scopeProgress);
	return /* @__PURE__ */ jsx(Primitive.div, {
		"data-state": getProgressState(context.value, context.max),
		"data-value": context.value ?? void 0,
		"data-max": context.max,
		...indicatorProps,
		ref: forwardedRef
	});
}, "ProgressIndicator"));
function defaultGetValueLabel(value, max) {
	return `${Math.round(value / max * 100)}%`;
}
__name$2(defaultGetValueLabel, "defaultGetValueLabel");
function getProgressState(value, maxValue) {
	return value == null ? "indeterminate" : value === maxValue ? "complete" : "loading";
}
__name$2(getProgressState, "getProgressState");
function isNumber(value) {
	return typeof value === "number";
}
__name$2(isNumber, "isNumber");
function isValidMaxNumber(max) {
	return isNumber(max) && !isNaN(max) && max > 0;
}
__name$2(isValidMaxNumber, "isValidMaxNumber");
function isValidValueNumber(value, max) {
	return isNumber(value) && !isNaN(value) && value <= max && value >= 0;
}
__name$2(isValidValueNumber, "isValidValueNumber");
function getInvalidMaxError(propValue, componentName) {
	return `Invalid prop \`max\` of value \`${propValue}\` supplied to \`${componentName}\`. Only numbers greater than 0 are valid max values. Defaulting to \`${DEFAULT_MAX}\`.`;
}
__name$2(getInvalidMaxError, "getInvalidMaxError");
function getInvalidValueError(propValue, componentName) {
	return `Invalid prop \`value\` of value \`${propValue}\` supplied to \`${componentName}\`. The \`value\` prop must be:
  - a positive number
  - less than the value passed to \`max\` (or ${DEFAULT_MAX} if no \`max\` prop is set)
  - \`null\` or \`undefined\` if the progress is indeterminate.

Defaulting to \`null\`.`;
}
__name$2(getInvalidValueError, "getInvalidValueError");
// node_modules/@radix-ui/react-select/dist/index.mjs
var __defProp$1 = Object.defineProperty;
var __name$1 = (target, value) => __defProp$1(target, "name", {
	value,
	configurable: true
});
var Position = {
	ItemAligned: "item-aligned",
	Popper: "popper"
};
var Direction = {
	LTR: "ltr",
	RTL: "rtl"
};
var OPEN_KEYS = [
	" ",
	"Enter",
	"ArrowUp",
	"ArrowDown"
];
var SELECTION_KEYS = [" ", "Enter"];
var SELECT_NAME = "Select";
var [Collection, useCollection, createCollectionScope] = /* @__PURE__ */ createCollection(SELECT_NAME);
var [createSelectContext, createSelectScope] = /* @__PURE__ */ createContextScope(SELECT_NAME, [createCollectionScope, createPopperScope]);
var usePopperScope$1 = createPopperScope();
var [SelectProviderImpl, useSelectContext] = createSelectContext(SELECT_NAME);
var [SelectNativeOptionsProvider, useSelectNativeOptionsContext] = createSelectContext(SELECT_NAME);
function SelectProvider(props) {
	const { __scopeSelect, children, open: openProp, defaultOpen, onOpenChange, value: valueProp, defaultValue, onValueChange, dir, name, autoComplete, disabled: disabledProp, required, form, internal_do_not_use_render } = props;
	const popperScope = usePopperScope$1(__scopeSelect);
	const [trigger, setTrigger] = React.useState(null);
	const isFieldsetDisabled = useFieldsetDisabled(trigger);
	const disabled = disabledProp || isFieldsetDisabled;
	const [valueNode, setValueNode] = React.useState(null);
	const [valueNodeHasChildren, setValueNodeHasChildren] = React.useState(false);
	const direction = useDirection(dir);
	const [open, setOpen] = useControllableState({
		prop: openProp,
		defaultProp: defaultOpen ?? false,
		onChange: onOpenChange,
		caller: SELECT_NAME
	});
	const [value, setValue] = useControllableState({
		prop: valueProp,
		defaultProp: defaultValue,
		onChange: onValueChange,
		caller: SELECT_NAME
	});
	const triggerPointerDownPosRef = React.useRef(null);
	const hasConsumerStoppedPropagationRef = React.useRef(false);
	const [userSelection, setUserSelection] = React.useState(null);
	const handleUserSelect = React.useCallback((nextValue) => {
		setUserSelection({
			value: nextValue,
			hasConsumerStoppedPropagation: hasConsumerStoppedPropagationRef.current
		});
		setValue(nextValue);
	}, [setValue]);
	const [initialValue] = React.useState(value);
	const resetValue = valueProp === void 0 ? defaultValue : initialValue;
	const handleReset = useCallbackRef$1(() => setValue(resetValue));
	React.useEffect(() => {
		const associatedForm = form && trigger ? getOwnerDocument(trigger).getElementById(form) : trigger?.form;
		if (isFormElement(associatedForm)) return addFormResetListener(associatedForm, handleReset);
	}, [
		form,
		trigger,
		handleReset
	]);
	const isFormControl = trigger ? !!form || !!trigger.closest("form") : true;
	const [nativeOptionsSet, setNativeOptionsSet] = React.useState(/* @__PURE__ */ new Set());
	const contentId = useId();
	const nativeSelectKey = Array.from(nativeOptionsSet).map((option) => option.props.value).join(";");
	const handleNativeOptionAdd = React.useCallback((option) => {
		setNativeOptionsSet((prev) => new Set(prev).add(option));
	}, []);
	const handleNativeOptionRemove = React.useCallback((option) => {
		setNativeOptionsSet((prev) => {
			const optionsSet = new Set(prev);
			optionsSet.delete(option);
			return optionsSet;
		});
	}, []);
	const context = {
		required,
		trigger,
		onTriggerChange: setTrigger,
		valueNode,
		onValueNodeChange: setValueNode,
		valueNodeHasChildren,
		onValueNodeHasChildrenChange: setValueNodeHasChildren,
		contentId,
		value,
		resetValue,
		onValueChange: setValue,
		hasConsumerStoppedPropagationRef,
		userSelection,
		onUserSelect: handleUserSelect,
		open,
		onOpenChange: setOpen,
		dir: direction,
		triggerPointerDownPosRef,
		disabled,
		name,
		autoComplete,
		form,
		nativeOptions: nativeOptionsSet,
		nativeSelectKey,
		isFormControl
	};
	return /* @__PURE__ */ jsx(Popper, {
		...popperScope,
		children: /* @__PURE__ */ jsx(SelectProviderImpl, {
			scope: __scopeSelect,
			...context,
			children: /* @__PURE__ */ jsx(Collection.Provider, {
				scope: __scopeSelect,
				children: /* @__PURE__ */ jsx(SelectNativeOptionsProvider, {
					scope: __scopeSelect,
					onNativeOptionAdd: handleNativeOptionAdd,
					onNativeOptionRemove: handleNativeOptionRemove,
					children: isFunction(internal_do_not_use_render) ? internal_do_not_use_render(context) : children
				})
			})
		})
	});
}
__name$1(SelectProvider, "SelectProvider");
var Select$1 = /* @__PURE__ */ __name$1((props) => {
	const { __scopeSelect, children, ...providerProps } = props;
	return /* @__PURE__ */ jsx(SelectProvider, {
		__scopeSelect,
		...providerProps,
		internal_do_not_use_render: ({ isFormControl }) => /* @__PURE__ */ jsxs(Fragment, { children: [children, isFormControl ? /* @__PURE__ */ jsx(SelectBubbleInput, { __scopeSelect }) : null] })
	});
}, "Select");
var TRIGGER_NAME$1 = "SelectTrigger";
var SelectTrigger$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectTrigger2(props, forwardedRef) {
	const { __scopeSelect, disabled = false, ...triggerProps } = props;
	const popperScope = usePopperScope$1(__scopeSelect);
	const context = useSelectContext(TRIGGER_NAME$1, __scopeSelect);
	const isDisabled = context.disabled || disabled;
	const composedRefs = useComposedRefs(forwardedRef, context.onTriggerChange);
	const getItems = useCollection(__scopeSelect);
	const pointerTypeRef = React.useRef("touch");
	const [searchRef, handleTypeaheadSearch, resetTypeahead] = useTypeaheadSearch((search) => {
		const enabledItems = getItems().filter((item) => !item.disabled);
		const nextItem = findNextItem(enabledItems, search, enabledItems.find((item) => item.value === context.value));
		if (nextItem !== void 0) context.onUserSelect(nextItem.value);
	});
	const handleOpen = /* @__PURE__ */ __name$1((pointerEvent) => {
		if (!isDisabled) {
			context.onOpenChange(true);
			resetTypeahead();
		}
		if (pointerEvent) context.triggerPointerDownPosRef.current = {
			x: Math.round(pointerEvent.pageX),
			y: Math.round(pointerEvent.pageY)
		};
	}, "handleOpen");
	return /* @__PURE__ */ jsx(PopperAnchor, {
		asChild: true,
		...popperScope,
		children: /* @__PURE__ */ jsx(Primitive.button, {
			type: "button",
			role: "combobox",
			"aria-controls": context.open ? context.contentId : void 0,
			"aria-expanded": context.open,
			"aria-required": context.required,
			"aria-autocomplete": "none",
			dir: context.dir,
			"data-state": context.open ? "open" : "closed",
			disabled: isDisabled,
			"data-disabled": isDisabled ? "" : void 0,
			"data-placeholder": shouldShowPlaceholder(context.value) ? "" : void 0,
			...triggerProps,
			ref: composedRefs,
			onClick: composeEventHandlers(triggerProps.onClick, (event) => {
				event.currentTarget.focus();
				if (pointerTypeRef.current !== "mouse" && !context.open) handleOpen();
			}),
			onPointerDown: composeEventHandlers(triggerProps.onPointerDown, (event) => {
				pointerTypeRef.current = event.pointerType;
				const target = event.target;
				if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
				if (event.button === 0 && event.ctrlKey === false && event.pointerType === "mouse") {
					handleOpen(event);
					event.preventDefault();
				}
			}),
			onKeyDown: composeEventHandlers(triggerProps.onKeyDown, (event) => {
				const isTypingAhead = searchRef.current !== "";
				if (!(event.ctrlKey || event.altKey || event.metaKey) && event.key.length === 1) {
					context.hasConsumerStoppedPropagationRef.current = event.isPropagationStopped();
					handleTypeaheadSearch(event.key);
				}
				if (isTypingAhead && event.key === " ") return;
				if (OPEN_KEYS.includes(event.key)) {
					handleOpen();
					event.preventDefault();
				}
			})
		})
	});
}, "SelectTrigger"));
var VALUE_NAME = "SelectValue";
var SelectValue$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectValue2(props, forwardedRef) {
	const { __scopeSelect, className, style, children, placeholder = "", ...valueProps } = props;
	const context = useSelectContext(VALUE_NAME, __scopeSelect);
	const { onValueNodeHasChildrenChange } = context;
	const hasChildren = children !== void 0;
	const composedRefs = useComposedRefs(forwardedRef, context.onValueNodeChange);
	useLayoutEffect2$1(() => {
		onValueNodeHasChildrenChange(hasChildren);
	}, [onValueNodeHasChildrenChange, hasChildren]);
	const showPlaceholder = shouldShowPlaceholder(context.value);
	return /* @__PURE__ */ jsx(Primitive.span, {
		...valueProps,
		asChild: showPlaceholder ? false : valueProps.asChild,
		ref: composedRefs,
		style: { pointerEvents: "none" },
		children: /* @__PURE__ */ jsx(React.Fragment, { children: showPlaceholder ? placeholder : children }, showPlaceholder ? "placeholder" : "value")
	});
}, "SelectValue"));
var SelectIcon = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectIcon2(props, forwardedRef) {
	const { __scopeSelect, children, ...iconProps } = props;
	return /* @__PURE__ */ jsx(Primitive.span, {
		"aria-hidden": true,
		...iconProps,
		ref: forwardedRef,
		children: children || "▼"
	});
}, "SelectIcon"));
var [PortalProvider$1, usePortalContext$1] = createSelectContext("SelectPortal", { forceMount: void 0 });
var SelectPortal = /* @__PURE__ */ __name$1((props) => {
	const { __scopeSelect, forceMount, ...portalProps } = props;
	return /* @__PURE__ */ jsx(PortalProvider$1, {
		scope: props.__scopeSelect,
		forceMount,
		children: /* @__PURE__ */ jsx(Portal, {
			asChild: true,
			...portalProps
		})
	});
}, "SelectPortal");
var CONTENT_NAME$1 = "SelectContent";
var SelectContent$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectContent2(props, forwardedRef) {
	const portalContext = usePortalContext$1(CONTENT_NAME$1, props.__scopeSelect);
	const { forceMount = portalContext.forceMount, ...contentProps } = props;
	const context = useSelectContext(CONTENT_NAME$1, props.__scopeSelect);
	const [fragment, setFragment] = React.useState();
	useLayoutEffect2$1(() => {
		setFragment(new DocumentFragment());
	}, []);
	return /* @__PURE__ */ jsx(Presence, {
		present: forceMount || context.open,
		children: ({ present }) => present ? /* @__PURE__ */ jsx(SelectContentImpl, {
			...contentProps,
			ref: forwardedRef
		}) : /* @__PURE__ */ jsx(SelectContentFragment, {
			...contentProps,
			fragment
		})
	});
}, "SelectContent"));
var SelectContentFragment = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectContentFragment2(props, forwardedRef) {
	const { __scopeSelect, children, fragment } = props;
	if (!fragment) return null;
	return ReactDOM.createPortal(/* @__PURE__ */ jsx(SelectContentProvider, {
		scope: __scopeSelect,
		children: /* @__PURE__ */ jsx(Collection.Slot, {
			scope: __scopeSelect,
			children: /* @__PURE__ */ jsx("div", {
				ref: forwardedRef,
				children
			})
		})
	}), fragment);
}, "SelectContentFragment"));
var CONTENT_MARGIN = 10;
var [SelectContentProvider, useSelectContentContext] = createSelectContext(CONTENT_NAME$1);
var Slot = /* @__PURE__ */ createSlot("SelectContent.RemoveScroll");
var SelectContentImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectContentImpl2(props, forwardedRef) {
	const { __scopeSelect } = props;
	const { position = Position.ItemAligned, onCloseAutoFocus, onEscapeKeyDown, onPointerDownOutside, side, sideOffset, align, alignOffset, arrowPadding, collisionBoundary, collisionPadding, collisionStrategy, sticky, hideWhenDetached, avoidCollisions, ...contentProps } = props;
	const context = useSelectContext(CONTENT_NAME$1, __scopeSelect);
	const [content, setContent] = React.useState(null);
	const [viewport, setViewport] = React.useState(null);
	const composedRefs = useComposedRefs(forwardedRef, setContent);
	const [selectedItem, setSelectedItem] = React.useState(null);
	const [selectedItemText, setSelectedItemText] = React.useState(null);
	const getItems = useCollection(__scopeSelect);
	const [placementCount, setPlacementCount] = React.useState(0);
	const isPositioned = placementCount > 0;
	const handlePlaced = React.useCallback(() => {
		setPlacementCount((count) => count + 1);
	}, []);
	const firstValidItemFoundRef = React.useRef(false);
	const firstItemFoundRef = React.useRef(false);
	const firstItemTextFoundRef = React.useRef(false);
	const portalRegistry = usePortalRegistry();
	useFocusGuards(content ? getOwnerDocument(content) : null);
	const focusFirst = React.useCallback((candidates) => {
		const [firstItem, ...restItems] = getItems().map((item) => item.ref.current);
		const [lastItem] = restItems.slice(-1);
		for (const candidate of candidates) {
			if (!candidate) continue;
			const PREVIOUSLY_FOCUSED_ELEMENT = getRootActiveElement(candidate);
			if (candidate === PREVIOUSLY_FOCUSED_ELEMENT) return;
			candidate.scrollIntoView({ block: "nearest" });
			if (candidate === firstItem && viewport) viewport.scrollTop = 0;
			if (candidate === lastItem && viewport) viewport.scrollTop = viewport.scrollHeight;
			candidate.focus();
			if (getRootActiveElement(candidate) !== PREVIOUSLY_FOCUSED_ELEMENT) return;
		}
	}, [getItems, viewport]);
	const focusSelectedItem = React.useCallback(() => focusFirst([selectedItem, content]), [
		focusFirst,
		selectedItem,
		content
	]);
	React.useEffect(() => {
		if (isPositioned) focusSelectedItem();
	}, [isPositioned, focusSelectedItem]);
	React.useEffect(() => {
		if (content && isPositioned) {
			const ownerDocument = getOwnerDocument(content);
			const portalledElements = [...portalRegistry.elements].filter((element) => getOwnerDocument(element) === ownerDocument);
			const hiddenOthers = hideOthers(/* @__PURE__ */ new Set([content, ...portalledElements]), ownerDocument.body);
			const unsubscribe = portalRegistry.subscribe((element) => {
				if (getOwnerDocument(element) === ownerDocument) return hiddenOthers.keep(element);
			});
			return () => {
				unsubscribe();
				hiddenOthers();
			};
		}
	}, [
		content,
		isPositioned,
		portalRegistry
	]);
	const { onOpenChange, trigger, triggerPointerDownPosRef } = context;
	React.useEffect(() => {
		if (content) {
			const ownerDocuments = /* @__PURE__ */ new Set([getOwnerDocument(content), getOwnerDocument(trigger)]);
			let pointerMoveDelta = {
				x: 0,
				y: 0
			};
			const handlePointerMove = /* @__PURE__ */ __name$1((event) => {
				pointerMoveDelta = {
					x: Math.abs(Math.round(event.pageX) - (triggerPointerDownPosRef.current?.x ?? 0)),
					y: Math.abs(Math.round(event.pageY) - (triggerPointerDownPosRef.current?.y ?? 0))
				};
			}, "handlePointerMove");
			const handlePointerUp = /* @__PURE__ */ __name$1((event) => {
				if (pointerMoveDelta.x <= 10 && pointerMoveDelta.y <= 10) event.preventDefault();
				else if (!event.composedPath().includes(content)) onOpenChange(false);
				for (const ownerDocument of ownerDocuments) {
					ownerDocument.removeEventListener("pointermove", handlePointerMove);
					ownerDocument.removeEventListener("pointerup", handlePointerUp, { capture: true });
				}
				triggerPointerDownPosRef.current = null;
			}, "handlePointerUp");
			if (triggerPointerDownPosRef.current !== null) for (const ownerDocument of ownerDocuments) {
				ownerDocument.addEventListener("pointermove", handlePointerMove);
				ownerDocument.addEventListener("pointerup", handlePointerUp, {
					capture: true,
					once: true
				});
			}
			return () => {
				for (const ownerDocument of ownerDocuments) {
					ownerDocument.removeEventListener("pointermove", handlePointerMove);
					ownerDocument.removeEventListener("pointerup", handlePointerUp, { capture: true });
				}
			};
		}
	}, [
		content,
		trigger,
		onOpenChange,
		triggerPointerDownPosRef
	]);
	React.useEffect(() => {
		const ownerWindow = getOwnerWindow(content);
		const close = /* @__PURE__ */ __name$1(() => onOpenChange(false), "close");
		ownerWindow.addEventListener("blur", close);
		ownerWindow.addEventListener("resize", close);
		return () => {
			ownerWindow.removeEventListener("blur", close);
			ownerWindow.removeEventListener("resize", close);
		};
	}, [content, onOpenChange]);
	const cancelPendingOutsidePressRef = React.useRef(null);
	React.useEffect(() => {
		return () => cancelPendingOutsidePressRef.current?.();
	}, []);
	const releasedInsidePointerIdRef = React.useRef(null);
	React.useEffect(() => {
		if (content) {
			const ownerDocument = getOwnerDocument(content);
			const handlePointerUp = /* @__PURE__ */ __name$1((event) => {
				releasedInsidePointerIdRef.current = isReleaseInsideContent(event, content) ? event.pointerId : null;
			}, "handlePointerUp");
			ownerDocument.addEventListener("pointerup", handlePointerUp, { capture: true });
			return () => {
				ownerDocument.removeEventListener("pointerup", handlePointerUp, { capture: true });
			};
		}
	}, [content]);
	const handlePointerDownOutside = /* @__PURE__ */ __name$1((event) => {
		onPointerDownOutside?.(event);
		if (event.defaultPrevented || !content) return;
		const pointerDownEvent = event.detail.originalEvent;
		if (pointerDownEvent.button !== 0) return;
		if (pointerDownEvent.pointerType === "touch" || pointerDownEvent.pointerType === "pen") {
			if (releasedInsidePointerIdRef.current === pointerDownEvent.pointerId) event.preventDefault();
			return;
		}
		event.preventDefault();
		cancelPendingOutsidePressRef.current?.();
		const ownerDocument = getOwnerDocument(content);
		const handlePointerUp = /* @__PURE__ */ __name$1((pointerUpEvent) => {
			if (pointerUpEvent.pointerId !== pointerDownEvent.pointerId) return;
			cancelPendingOutsidePress();
			if (isReleaseInsideContent(pointerUpEvent, content)) pointerUpEvent.preventDefault();
			else onOpenChange(false);
		}, "handlePointerUp");
		const handlePointerCancel = /* @__PURE__ */ __name$1((pointerCancelEvent) => {
			if (pointerCancelEvent.pointerId === pointerDownEvent.pointerId) cancelPendingOutsidePress();
		}, "handlePointerCancel");
		function cancelPendingOutsidePress() {
			ownerDocument.removeEventListener("pointerup", handlePointerUp, { capture: true });
			ownerDocument.removeEventListener("pointercancel", handlePointerCancel, { capture: true });
			cancelPendingOutsidePressRef.current = null;
		}
		__name$1(cancelPendingOutsidePress, "cancelPendingOutsidePress");
		ownerDocument.addEventListener("pointerup", handlePointerUp, { capture: true });
		ownerDocument.addEventListener("pointercancel", handlePointerCancel, { capture: true });
		cancelPendingOutsidePressRef.current = cancelPendingOutsidePress;
	}, "handlePointerDownOutside");
	const [searchRef, handleTypeaheadSearch] = useTypeaheadSearch((search) => {
		const enabledItems = getItems().filter((item) => !item.disabled);
		const activeElement = content ? getRootActiveElement(content) : null;
		const nextItem = findNextItem(enabledItems, search, enabledItems.find((item) => item.ref.current === activeElement));
		if (nextItem) setTimeout(() => nextItem.ref.current?.focus());
	});
	const itemRefCallback = React.useCallback((node, value, disabled) => {
		const isFirstItem = !firstItemFoundRef.current;
		if (isFirstItem) firstItemFoundRef.current = true;
		const isFirstValidItem = !firstValidItemFoundRef.current && !disabled;
		if (context.value !== void 0 && context.value === value || isFirstValidItem) {
			setSelectedItem(node);
			if (isFirstValidItem) firstValidItemFoundRef.current = true;
		} else if (isFirstItem) setSelectedItem(node);
	}, [context.value]);
	const handleItemLeave = React.useCallback(() => content?.focus(), [content]);
	const itemTextRefCallback = React.useCallback((node, value, disabled) => {
		if (!node) return;
		const isFirstItem = !firstItemTextFoundRef.current;
		if (isFirstItem) firstItemTextFoundRef.current = true;
		const isFirstValidItem = !firstValidItemFoundRef.current && !disabled;
		if (context.value !== void 0 && context.value === value || isFirstValidItem) setSelectedItemText(node);
		else if (isFirstItem) setSelectedItemText(node);
	}, [context.value]);
	const SelectPosition = position === Position.Popper ? SelectPopperPosition : SelectItemAlignedPosition;
	const popperContentProps = SelectPosition === SelectPopperPosition ? {
		side,
		sideOffset,
		align,
		alignOffset,
		arrowPadding,
		collisionBoundary,
		collisionPadding,
		collisionStrategy,
		sticky,
		hideWhenDetached,
		avoidCollisions
	} : {};
	return /* @__PURE__ */ jsx(SelectContentProvider, {
		scope: __scopeSelect,
		content,
		viewport,
		onViewportChange: setViewport,
		itemRefCallback,
		selectedItem,
		onItemLeave: handleItemLeave,
		itemTextRefCallback,
		focusSelectedItem,
		selectedItemText,
		position,
		isPositioned,
		placementCount,
		searchRef,
		children: /* @__PURE__ */ jsx(PortalRegistryProvider, {
			registry: portalRegistry,
			children: /* @__PURE__ */ jsx(ReactRemoveScroll, {
				as: Slot,
				allowPinchZoom: true,
				children: /* @__PURE__ */ jsx(FocusScope, {
					asChild: true,
					trapped: context.open,
					onMountAutoFocus: (event) => {
						event.preventDefault();
					},
					onUnmountAutoFocus: composeEventHandlers(onCloseAutoFocus, (event) => {
						context.trigger?.focus({ preventScroll: true });
						event.preventDefault();
					}),
					children: /* @__PURE__ */ jsx(DismissableLayer, {
						asChild: true,
						disableOutsidePointerEvents: true,
						onEscapeKeyDown,
						onPointerDownOutside: handlePointerDownOutside,
						onFocusOutside: (event) => event.preventDefault(),
						onDismiss: () => context.onOpenChange(false),
						children: /* @__PURE__ */ jsx(SelectPosition, {
							role: "listbox",
							id: context.contentId,
							"data-state": context.open ? "open" : "closed",
							dir: context.dir,
							onContextMenu: (event) => event.preventDefault(),
							...contentProps,
							...popperContentProps,
							onPlaced: handlePlaced,
							ref: composedRefs,
							style: {
								display: "flex",
								flexDirection: "column",
								outline: "none",
								...contentProps.style
							},
							onKeyDown: composeEventHandlers(contentProps.onKeyDown, (event) => {
								const isModifierKey = event.ctrlKey || event.altKey || event.metaKey;
								if (event.key === "Tab") event.preventDefault();
								if (!isModifierKey && event.key.length === 1) handleTypeaheadSearch(event.key);
								if ([
									"ArrowUp",
									"ArrowDown",
									"Home",
									"End"
								].includes(event.key)) {
									let candidateNodes = getItems().filter((item) => !item.disabled).map((item) => item.ref.current);
									if (["ArrowUp", "End"].includes(event.key)) candidateNodes = candidateNodes.slice().reverse();
									if (["ArrowUp", "ArrowDown"].includes(event.key)) {
										const currentElement = event.target;
										const currentIndex = candidateNodes.indexOf(currentElement);
										candidateNodes = candidateNodes.slice(currentIndex + 1);
									}
									setTimeout(() => focusFirst(candidateNodes));
									event.preventDefault();
								}
							})
						})
					})
				})
			})
		})
	});
}, "SelectContentImpl"));
var SelectItemAlignedPosition = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectItemAlignedPosition2(props, forwardedRef) {
	const { __scopeSelect, onPlaced, ...popperProps } = props;
	const context = useSelectContext(CONTENT_NAME$1, __scopeSelect);
	const contentContext = useSelectContentContext(CONTENT_NAME$1, __scopeSelect);
	const [contentWrapper, setContentWrapper] = React.useState(null);
	const [content, setContent] = React.useState(null);
	const composedRefs = useComposedRefs(forwardedRef, setContent);
	const getItems = useCollection(__scopeSelect);
	const shouldExpandOnScrollRef = React.useRef(false);
	const shouldRepositionRef = React.useRef(true);
	const { viewport, selectedItem, selectedItemText, focusSelectedItem } = contentContext;
	const position = React.useCallback(() => {
		if (context.trigger && context.valueNode && contentWrapper && content && viewport) {
			const ownerWindow = getOwnerWindow(content);
			const zoom = getCSSZoom(contentWrapper);
			const viewportWidth = ownerWindow.innerWidth / zoom;
			const triggerRect = context.trigger.getBoundingClientRect();
			const contentRect = content.getBoundingClientRect();
			const applyHorizontalPosition = /* @__PURE__ */ __name$1((leftOrRight, minContentWidth) => {
				const contentWidth = Math.max(minContentWidth, contentRect.width / zoom);
				const maxEdge = viewportWidth - CONTENT_MARGIN;
				const clamped = clamp(leftOrRight, [CONTENT_MARGIN, Math.max(CONTENT_MARGIN, maxEdge - contentWidth)]);
				contentWrapper.style.minWidth = minContentWidth + "px";
				if (context.dir !== Direction.RTL) contentWrapper.style.left = clamped + "px";
				else contentWrapper.style.right = clamped + "px";
			}, "applyHorizontalPosition");
			if (!selectedItem || !selectedItemText) {
				if (getItems().length === 0) {
					const minContentWidth = triggerRect.width / zoom;
					applyHorizontalPosition(context.dir !== Direction.RTL ? triggerRect.left / zoom : viewportWidth - triggerRect.right / zoom, minContentWidth);
					const availableHeight2 = ownerWindow.innerHeight / zoom - CONTENT_MARGIN * 2;
					const top = clamp(triggerRect.top / zoom - CONTENT_MARGIN, [0, Math.max(0, availableHeight2 - contentRect.height / zoom)]);
					contentWrapper.style.bottom = "";
					contentWrapper.style.top = top + "px";
					contentWrapper.style.height = "";
					contentWrapper.style.minHeight = "";
					contentWrapper.style.margin = `${CONTENT_MARGIN}px 0`;
					contentWrapper.style.maxHeight = availableHeight2 + "px";
					onPlaced?.();
				}
				return;
			}
			const valueNodeRect = context.valueNode.getBoundingClientRect();
			const itemTextRect = selectedItemText.getBoundingClientRect();
			if (context.dir !== Direction.RTL) {
				const itemTextOffset = itemTextRect.left - contentRect.left;
				const left = (valueNodeRect.left - itemTextOffset) / zoom;
				const leftDelta = triggerRect.left / zoom - left;
				applyHorizontalPosition(left, triggerRect.width / zoom + leftDelta);
			} else {
				const itemTextOffset = contentRect.right - itemTextRect.right;
				const right = viewportWidth - (valueNodeRect.right + itemTextOffset) / zoom;
				const rightDelta = viewportWidth - triggerRect.right / zoom - right;
				applyHorizontalPosition(right, triggerRect.width / zoom + rightDelta);
			}
			const items = getItems();
			const availableHeight = ownerWindow.innerHeight / zoom - CONTENT_MARGIN * 2;
			const itemsHeight = viewport.scrollHeight;
			const contentStyles = ownerWindow.getComputedStyle(content);
			const contentBorderTopWidth = parseFloat(contentStyles.borderTopWidth) || 0;
			const contentPaddingTop = parseFloat(contentStyles.paddingTop) || 0;
			const contentBorderBottomWidth = parseFloat(contentStyles.borderBottomWidth) || 0;
			const contentPaddingBottom = parseFloat(contentStyles.paddingBottom) || 0;
			const fullContentHeight = contentBorderTopWidth + contentPaddingTop + itemsHeight + contentPaddingBottom + contentBorderBottomWidth;
			const minContentHeight = Math.min(selectedItem.offsetHeight * 5, fullContentHeight);
			const viewportStyles = ownerWindow.getComputedStyle(viewport);
			const viewportPaddingTop = parseFloat(viewportStyles.paddingTop) || 0;
			const viewportPaddingBottom = parseFloat(viewportStyles.paddingBottom) || 0;
			const topEdgeToTriggerMiddle = (triggerRect.top + triggerRect.height / 2) / zoom - CONTENT_MARGIN;
			const triggerMiddleToBottomEdge = availableHeight - topEdgeToTriggerMiddle;
			const selectedItemHalfHeight = selectedItem.offsetHeight / 2;
			const itemOffsetMiddle = selectedItem.offsetTop + selectedItemHalfHeight;
			const contentTopToItemMiddle = contentBorderTopWidth + contentPaddingTop + itemOffsetMiddle;
			const itemMiddleToContentBottom = fullContentHeight - contentTopToItemMiddle;
			if (contentTopToItemMiddle <= topEdgeToTriggerMiddle) {
				const isLastItem = items.length > 0 && selectedItem === items[items.length - 1].ref.current;
				contentWrapper.style.top = "";
				contentWrapper.style.bottom = "0px";
				const viewportOffsetBottom = content.clientHeight - viewport.offsetTop - viewport.offsetHeight;
				const height = contentTopToItemMiddle + Math.max(triggerMiddleToBottomEdge, selectedItemHalfHeight + (isLastItem ? viewportPaddingBottom : 0) + viewportOffsetBottom + contentBorderBottomWidth);
				contentWrapper.style.height = height + "px";
			} else {
				const isFirstItem = items.length > 0 && selectedItem === items[0].ref.current;
				contentWrapper.style.bottom = "";
				contentWrapper.style.top = "0px";
				const height = Math.max(topEdgeToTriggerMiddle, contentBorderTopWidth + viewport.offsetTop + (isFirstItem ? viewportPaddingTop : 0) + selectedItemHalfHeight) + itemMiddleToContentBottom;
				contentWrapper.style.height = height + "px";
				viewport.scrollTop = contentTopToItemMiddle - topEdgeToTriggerMiddle + viewport.offsetTop;
			}
			contentWrapper.style.margin = `${CONTENT_MARGIN}px 0`;
			contentWrapper.style.minHeight = minContentHeight + "px";
			contentWrapper.style.maxHeight = availableHeight + "px";
			onPlaced?.();
			requestAnimationFrame(() => shouldExpandOnScrollRef.current = true);
		}
	}, [
		getItems,
		context.trigger,
		context.valueNode,
		contentWrapper,
		content,
		viewport,
		selectedItem,
		selectedItemText,
		context.dir,
		onPlaced
	]);
	useLayoutEffect2$1(() => position(), [position]);
	const [contentZIndex, setContentZIndex] = React.useState();
	useLayoutEffect2$1(() => {
		if (content) setContentZIndex(getOwnerWindow(content).getComputedStyle(content).zIndex);
	}, [content]);
	const handleScrollButtonChange = React.useCallback((node) => {
		if (node && shouldRepositionRef.current === true) {
			position();
			focusSelectedItem?.();
			shouldRepositionRef.current = false;
		}
	}, [position, focusSelectedItem]);
	return /* @__PURE__ */ jsx(SelectViewportProvider, {
		scope: __scopeSelect,
		contentWrapper,
		shouldExpandOnScrollRef,
		onScrollButtonChange: handleScrollButtonChange,
		children: /* @__PURE__ */ jsx("div", {
			ref: setContentWrapper,
			style: {
				display: "flex",
				flexDirection: "column",
				position: "fixed",
				zIndex: contentZIndex
			},
			children: /* @__PURE__ */ jsx(Primitive.div, {
				...popperProps,
				ref: composedRefs,
				style: {
					boxSizing: "border-box",
					maxHeight: "100%",
					...popperProps.style
				}
			})
		})
	});
}, "SelectItemAlignedPosition"));
var SelectPopperPosition = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectPopperPosition2(props, forwardedRef) {
	const { __scopeSelect, align = "start", collisionPadding = CONTENT_MARGIN, ...popperProps } = props;
	const popperScope = usePopperScope$1(__scopeSelect);
	return /* @__PURE__ */ jsx(PopperContent, {
		...popperScope,
		...popperProps,
		ref: forwardedRef,
		align,
		collisionPadding,
		style: {
			boxSizing: "border-box",
			...popperProps.style,
			"--radix-select-content-transform-origin": "var(--radix-popper-transform-origin)",
			"--radix-select-content-available-width": "var(--radix-popper-available-width)",
			"--radix-select-content-available-height": "var(--radix-popper-available-height)",
			"--radix-select-trigger-width": "var(--radix-popper-anchor-width)",
			"--radix-select-trigger-height": "var(--radix-popper-anchor-height)"
		}
	});
}, "SelectPopperPosition"));
var [SelectViewportProvider, useSelectViewportContext] = createSelectContext(CONTENT_NAME$1, {});
var VIEWPORT_NAME = "SelectViewport";
var SelectViewport = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectViewport2(props, forwardedRef) {
	const { __scopeSelect, nonce, ...viewportProps } = props;
	const contentContext = useSelectContentContext(VIEWPORT_NAME, __scopeSelect);
	const viewportContext = useSelectViewportContext(VIEWPORT_NAME, __scopeSelect);
	const composedRefs = useComposedRefs(forwardedRef, contentContext.onViewportChange);
	const prevScrollTopRef = React.useRef(0);
	return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("style", {
		dangerouslySetInnerHTML: { __html: `[data-radix-select-viewport]{scrollbar-width:none;-ms-overflow-style:none;-webkit-overflow-scrolling:touch;}[data-radix-select-viewport]::-webkit-scrollbar{display:none}` },
		nonce
	}), /* @__PURE__ */ jsx(Collection.Slot, {
		scope: __scopeSelect,
		children: /* @__PURE__ */ jsx(Primitive.div, {
			"data-radix-select-viewport": "",
			role: "presentation",
			...viewportProps,
			ref: composedRefs,
			style: {
				position: "relative",
				flex: 1,
				overflowX: "hidden",
				overflowY: "auto",
				...viewportProps.style
			},
			onScroll: composeEventHandlers(viewportProps.onScroll, (event) => {
				const viewport = event.currentTarget;
				const { contentWrapper, shouldExpandOnScrollRef } = viewportContext;
				if (shouldExpandOnScrollRef?.current && contentWrapper) {
					const scrolledBy = Math.abs(prevScrollTopRef.current - viewport.scrollTop);
					if (scrolledBy > 0) {
						const zoom = getCSSZoom(contentWrapper);
						const availableHeight = getOwnerWindow(contentWrapper).innerHeight / zoom - CONTENT_MARGIN * 2;
						const cssMinHeight = parseFloat(contentWrapper.style.minHeight);
						const cssHeight = parseFloat(contentWrapper.style.height);
						const prevHeight = Math.max(cssMinHeight, cssHeight);
						if (prevHeight < availableHeight) {
							const nextHeight = prevHeight + scrolledBy;
							const clampedNextHeight = Math.min(availableHeight, nextHeight);
							const heightDiff = nextHeight - clampedNextHeight;
							contentWrapper.style.height = clampedNextHeight + "px";
							if (contentWrapper.style.bottom === "0px") {
								viewport.scrollTop = heightDiff > 0 ? heightDiff : 0;
								contentWrapper.style.justifyContent = "flex-end";
							}
						}
					}
				}
				prevScrollTopRef.current = viewport.scrollTop;
			})
		})
	})] });
}, "SelectViewport"));
var [SelectGroupContextProvider, useSelectGroupContext] = createSelectContext("SelectGroup");
var SelectGroup$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectGroup2(props, forwardedRef) {
	const { __scopeSelect, ...groupProps } = props;
	const groupId = useId();
	return /* @__PURE__ */ jsx(SelectGroupContextProvider, {
		scope: __scopeSelect,
		id: groupId,
		children: /* @__PURE__ */ jsx(Primitive.div, {
			role: "group",
			"aria-labelledby": groupId,
			...groupProps,
			ref: forwardedRef
		})
	});
}, "SelectGroup"));
var LABEL_NAME = "SelectLabel";
var SelectLabel$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectLabel2(props, forwardedRef) {
	const { __scopeSelect, ...labelProps } = props;
	const groupContext = useSelectGroupContext(LABEL_NAME, __scopeSelect);
	return /* @__PURE__ */ jsx(Primitive.div, {
		id: groupContext.id,
		...labelProps,
		ref: forwardedRef
	});
}, "SelectLabel"));
var ITEM_NAME = "SelectItem";
var [SelectItemContextProvider, useSelectItemContext] = createSelectContext(ITEM_NAME);
var SelectItem$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectItem2(props, forwardedRef) {
	const { __scopeSelect, value, disabled: disabledProp = false, textValue: textValueProp, ...itemProps } = props;
	const context = useSelectContext(ITEM_NAME, __scopeSelect);
	const disabled = disabledProp || context.disabled === true;
	const contentContext = useSelectContentContext(ITEM_NAME, __scopeSelect);
	const isSelected = context.value === value;
	const [textValue, setTextValue] = React.useState(textValueProp ?? "");
	const [isFocused, setIsFocused] = React.useState(false);
	const composedRefs = useComposedRefs(forwardedRef, useCallbackRef$1((node) => contentContext.itemRefCallback?.(node, value, disabled)));
	const textId = useId();
	const pointerTypeRef = React.useRef("touch");
	function handleSelect(event) {
		context.hasConsumerStoppedPropagationRef.current = event.isPropagationStopped();
		context.onUserSelect(value);
		context.onOpenChange(false);
	}
	__name$1(handleSelect, "handleSelect");
	return /* @__PURE__ */ jsx(SelectItemContextProvider, {
		scope: __scopeSelect,
		value,
		disabled,
		textId,
		isSelected,
		onItemTextChange: React.useCallback((node) => {
			setTextValue((prevTextValue) => prevTextValue || (node?.textContent ?? "").trim());
		}, []),
		children: /* @__PURE__ */ jsx(Collection.ItemSlot, {
			scope: __scopeSelect,
			value,
			disabled,
			textValue,
			children: /* @__PURE__ */ jsx(Primitive.div, {
				role: "option",
				"aria-labelledby": textId,
				"data-highlighted": isFocused ? "" : void 0,
				"aria-selected": isSelected && isFocused,
				"data-state": isSelected ? "checked" : "unchecked",
				"aria-disabled": disabled || void 0,
				"data-disabled": disabled ? "" : void 0,
				tabIndex: disabled ? void 0 : -1,
				...itemProps,
				ref: composedRefs,
				onFocus: composeEventHandlers(itemProps.onFocus, () => setIsFocused(true)),
				onBlur: composeEventHandlers(itemProps.onBlur, () => setIsFocused(false)),
				onClick: composeEventHandlers(itemProps.onClick, (event) => {
					if (disabled) return;
					if (pointerTypeRef.current !== "mouse") handleSelect(event);
				}),
				onPointerUp: composeEventHandlers(itemProps.onPointerUp, (event) => {
					if (disabled) return;
					if (pointerTypeRef.current === "mouse") handleSelect(event);
				}),
				onPointerDown: composeEventHandlers(itemProps.onPointerDown, (event) => {
					pointerTypeRef.current = event.pointerType;
				}),
				onPointerMove: composeEventHandlers(itemProps.onPointerMove, (event) => {
					pointerTypeRef.current = event.pointerType;
					if (disabled) contentContext.onItemLeave?.();
					else if (pointerTypeRef.current === "mouse") event.currentTarget.focus({ preventScroll: true });
				}),
				onPointerLeave: composeEventHandlers(itemProps.onPointerLeave, (event) => {
					if (event.currentTarget === getRootActiveElement(event.currentTarget)) contentContext.onItemLeave?.();
				}),
				onKeyDown: composeEventHandlers(itemProps.onKeyDown, (event) => {
					if (disabled || event.target !== event.currentTarget) return;
					if (contentContext.searchRef?.current !== "" && event.key === " ") return;
					if (SELECTION_KEYS.includes(event.key)) handleSelect(event);
					if (event.key === " ") event.preventDefault();
				})
			})
		})
	});
}, "SelectItem"));
var ITEM_TEXT_NAME = "SelectItemText";
var SelectItemText = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectItemText2(props, forwardedRef) {
	const { __scopeSelect, className, style, ...itemTextProps } = props;
	const context = useSelectContext(ITEM_TEXT_NAME, __scopeSelect);
	const contentContext = useSelectContentContext(ITEM_TEXT_NAME, __scopeSelect);
	const itemContext = useSelectItemContext(ITEM_TEXT_NAME, __scopeSelect);
	const nativeOptionsContext = useSelectNativeOptionsContext(ITEM_TEXT_NAME, __scopeSelect);
	const [itemTextNode, setItemTextNode] = React.useState(null);
	const handleItemTextRefCallback = useCallbackRef$1((node) => contentContext.itemTextRefCallback?.(node, itemContext.value, itemContext.disabled));
	const composedRefs = useComposedRefs(forwardedRef, setItemTextNode, itemContext.onItemTextChange, handleItemTextRefCallback);
	const textContent = itemTextNode?.textContent;
	const nativeOption = React.useMemo(() => /* @__PURE__ */ jsx("option", {
		value: itemContext.value,
		disabled: itemContext.disabled,
		children: textContent
	}, itemContext.value), [
		itemContext.disabled,
		itemContext.value,
		textContent
	]);
	const { onNativeOptionAdd, onNativeOptionRemove } = nativeOptionsContext;
	useLayoutEffect2$1(() => {
		onNativeOptionAdd(nativeOption);
		return () => onNativeOptionRemove(nativeOption);
	}, [
		onNativeOptionAdd,
		onNativeOptionRemove,
		nativeOption
	]);
	return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Primitive.span, {
		id: itemContext.textId,
		...itemTextProps,
		ref: composedRefs
	}), itemContext.isSelected && context.valueNode && !context.valueNodeHasChildren && !shouldShowPlaceholder(context.value) ? ReactDOM.createPortal(itemTextProps.children, context.valueNode) : null] });
}, "SelectItemText"));
var ITEM_INDICATOR_NAME = "SelectItemIndicator";
var SelectItemIndicator = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectItemIndicator2(props, forwardedRef) {
	const { __scopeSelect, ...itemIndicatorProps } = props;
	return useSelectItemContext(ITEM_INDICATOR_NAME, __scopeSelect).isSelected ? /* @__PURE__ */ jsx(Primitive.span, {
		"aria-hidden": true,
		...itemIndicatorProps,
		ref: forwardedRef
	}) : null;
}, "SelectItemIndicator"));
var SCROLL_UP_BUTTON_NAME = "SelectScrollUpButton";
var SelectScrollUpButton$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectScrollUpButton2(props, forwardedRef) {
	const contentContext = useSelectContentContext(SCROLL_UP_BUTTON_NAME, props.__scopeSelect);
	const viewportContext = useSelectViewportContext(SCROLL_UP_BUTTON_NAME, props.__scopeSelect);
	const canScrollUp = useScrollButton(contentContext, props.__scopeSelect, "up");
	const composedRefs = useComposedRefs(forwardedRef, viewportContext.onScrollButtonChange);
	return canScrollUp ? /* @__PURE__ */ jsx(SelectScrollButtonImpl, {
		...props,
		ref: composedRefs,
		onAutoScroll: () => {
			const { viewport, selectedItem } = contentContext;
			if (viewport && selectedItem) viewport.scrollTop = viewport.scrollTop - selectedItem.offsetHeight;
		}
	}) : null;
}, "SelectScrollUpButton"));
var SCROLL_DOWN_BUTTON_NAME = "SelectScrollDownButton";
var SelectScrollDownButton$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectScrollDownButton2(props, forwardedRef) {
	const contentContext = useSelectContentContext(SCROLL_DOWN_BUTTON_NAME, props.__scopeSelect);
	const viewportContext = useSelectViewportContext(SCROLL_DOWN_BUTTON_NAME, props.__scopeSelect);
	const canScrollDown = useScrollButton(contentContext, props.__scopeSelect, "down");
	const composedRefs = useComposedRefs(forwardedRef, viewportContext.onScrollButtonChange);
	return canScrollDown ? /* @__PURE__ */ jsx(SelectScrollButtonImpl, {
		...props,
		ref: composedRefs,
		onAutoScroll: () => {
			const { viewport, selectedItem } = contentContext;
			if (viewport && selectedItem) viewport.scrollTop = viewport.scrollTop + selectedItem.offsetHeight;
		}
	}) : null;
}, "SelectScrollDownButton"));
function useScrollButton({ viewport, isPositioned, placementCount }, scope, direction) {
	const [canScroll, setCanScroll] = React.useState(false);
	const previousHeightRef = React.useRef(0);
	const getItems = useCollection(scope);
	useLayoutEffect2$1(() => {
		if (viewport && isPositioned) {
			let wasScrollable = false;
			const handleScroll = /* @__PURE__ */ __name$1(() => {
				const scrollable = direction === "up" ? viewport.scrollTop > 0 : Math.ceil(viewport.scrollTop) < viewport.scrollHeight - viewport.clientHeight;
				if (scrollable && !wasScrollable) previousHeightRef.current = viewport.getBoundingClientRect().height;
				wasScrollable = scrollable;
				setCanScroll(scrollable);
			}, "handleScroll");
			handleScroll();
			viewport.addEventListener("scroll", handleScroll);
			return () => viewport.removeEventListener("scroll", handleScroll);
		}
	}, [
		viewport,
		isPositioned,
		placementCount,
		direction
	]);
	useLayoutEffect2$1(() => {
		if (canScroll && viewport) {
			const activeElement = getRootActiveElement(viewport);
			const item = getItems().find((item2) => item2.ref.current === activeElement)?.ref.current;
			if (item) {
				const itemBottom = item.getBoundingClientRect().bottom;
				const viewportRect = viewport.getBoundingClientRect();
				const previousBottom = viewportRect.top + previousHeightRef.current;
				if (itemBottom > viewportRect.bottom && itemBottom < previousBottom + 1) item.scrollIntoView({ block: "nearest" });
			}
		}
	}, [
		canScroll,
		viewport,
		getItems
	]);
	return canScroll;
}
__name$1(useScrollButton, "useScrollButton");
var SelectScrollButtonImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectScrollButtonImpl2(props, forwardedRef) {
	const { __scopeSelect, onAutoScroll, ...scrollIndicatorProps } = props;
	const contentContext = useSelectContentContext("SelectScrollButton", __scopeSelect);
	const autoScrollTimerRef = React.useRef(null);
	const clearAutoScrollTimer = React.useCallback(() => {
		if (autoScrollTimerRef.current !== null) {
			window.clearInterval(autoScrollTimerRef.current);
			autoScrollTimerRef.current = null;
		}
	}, []);
	React.useEffect(() => {
		return () => clearAutoScrollTimer();
	}, [clearAutoScrollTimer]);
	return /* @__PURE__ */ jsx(Primitive.div, {
		"aria-hidden": true,
		...scrollIndicatorProps,
		ref: forwardedRef,
		style: {
			flexShrink: 0,
			...scrollIndicatorProps.style
		},
		onPointerDown: composeEventHandlers(scrollIndicatorProps.onPointerDown, () => {
			if (autoScrollTimerRef.current === null) autoScrollTimerRef.current = window.setInterval(onAutoScroll, 50);
		}),
		onPointerMove: composeEventHandlers(scrollIndicatorProps.onPointerMove, () => {
			contentContext.onItemLeave?.();
			if (autoScrollTimerRef.current === null) autoScrollTimerRef.current = window.setInterval(onAutoScroll, 50);
		}),
		onPointerLeave: composeEventHandlers(scrollIndicatorProps.onPointerLeave, () => {
			clearAutoScrollTimer();
		})
	});
}, "SelectScrollButtonImpl"));
var BUBBLE_INPUT_NAME = "SelectBubbleInput";
var SelectBubbleInput = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name$1(function SelectBubbleInput2({ __scopeSelect, ...props }, forwardedRef) {
	const context = useSelectContext(BUBBLE_INPUT_NAME, __scopeSelect);
	const { value, onValueChange, required, disabled, name, autoComplete, form, userSelection } = context;
	const { resetValue, nativeOptions, nativeSelectKey } = context;
	const ref = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	const selectValue = value ?? "";
	const prevValueRef = React.useRef(selectValue);
	const handleReset = useCallbackRef$1(() => {
		const select = ref.current;
		if (!select) return;
		const resetSelectValue = resetValue ?? "";
		for (const option of Array.from(select.options)) option.defaultSelected = option.value === resetSelectValue;
	});
	React.useEffect(() => {
		const associatedForm = ref.current?.form;
		if (!associatedForm) return;
		return addFormResetListener(associatedForm, handleReset);
	}, [form, handleReset]);
	useSyncAfterFormReset(ref, form, useCallbackRef$1(() => {
		const select = ref.current;
		if (select) select.value = selectValue;
	}));
	const handledUserSelectionRef = React.useRef(userSelection);
	const isDispatchingUserSelectionRef = React.useRef(false);
	const hasEmptyValueOption = Array.from(nativeOptions).some((option) => (option.props.value ?? "") === "");
	React.useEffect(() => {
		const select = ref.current;
		if (!select) return;
		const selectProto = getOwnerWindow(select).HTMLSelectElement.prototype;
		const setValue = Object.getOwnPropertyDescriptor(selectProto, "value").set;
		const isNewUserSelection = userSelection !== null && userSelection !== handledUserSelectionRef.current;
		handledUserSelectionRef.current = userSelection;
		const valueChanged = prevValueRef.current !== selectValue;
		prevValueRef.current = selectValue;
		const isUserInteraction = isNewUserSelection && valueChanged;
		if (isNewUserSelection && !valueChanged && userSelection.value !== selectValue && !userSelection.hasConsumerStoppedPropagation && setValue) {
			isDispatchingUserSelectionRef.current = true;
			try {
				setValue.call(select, userSelection.value);
				select.dispatchEvent(new Event("change", { bubbles: true }));
			} finally {
				isDispatchingUserSelectionRef.current = false;
				setValue.call(select, selectValue);
			}
			return;
		}
		const bubbles = isUserInteraction && !userSelection.hasConsumerStoppedPropagation;
		if (valueChanged && setValue) {
			const event = new Event("change", { bubbles });
			setValue.call(select, selectValue);
			select.dispatchEvent(event);
		}
	}, [selectValue, userSelection]);
	return /* @__PURE__ */ jsxs(Primitive.select, {
		"aria-hidden": true,
		required,
		tabIndex: -1,
		name,
		autoComplete,
		disabled,
		form,
		onChange: (event) => {
			if (!isDispatchingUserSelectionRef.current) onValueChange(event.target.value);
		},
		...props,
		style: {
			...VISUALLY_HIDDEN_STYLES,
			...props.style
		},
		ref: composedRefs,
		defaultValue: selectValue,
		children: [shouldShowPlaceholder(value) && !hasEmptyValueOption ? /* @__PURE__ */ jsx("option", { value: "" }) : null, Array.from(nativeOptions)]
	}, nativeSelectKey);
}, "SelectBubbleInput"));
function isFunction(value) {
	return typeof value === "function";
}
__name$1(isFunction, "isFunction");
function shouldShowPlaceholder(value) {
	return value === "" || value === void 0;
}
__name$1(shouldShowPlaceholder, "shouldShowPlaceholder");
function isReleaseInsideContent(event, content) {
	if (event.composedPath().includes(content)) return true;
	let root = getOwnerDocument(content);
	let previousHit = null;
	while (root && typeof root.elementFromPoint === "function") {
		const hit = root.elementFromPoint(event.clientX, event.clientY);
		if (!hit || hit === previousHit) break;
		if (content.contains(hit)) return true;
		previousHit = hit;
		root = hit.shadowRoot;
	}
	return false;
}
__name$1(isReleaseInsideContent, "isReleaseInsideContent");
function useTypeaheadSearch(onSearchChange) {
	const handleSearchChange = useCallbackRef$1(onSearchChange);
	const searchRef = React.useRef("");
	const timerRef = React.useRef(0);
	const handleTypeaheadSearch = React.useCallback((key) => {
		const search = searchRef.current + key;
		handleSearchChange(search);
		function updateSearch(value) {
			searchRef.current = value;
			window.clearTimeout(timerRef.current);
			if (value !== "") timerRef.current = window.setTimeout(() => updateSearch(""), 1e3);
		}
		__name$1(updateSearch, "updateSearch");
		updateSearch(search);
	}, [handleSearchChange]);
	const resetTypeahead = React.useCallback(() => {
		searchRef.current = "";
		window.clearTimeout(timerRef.current);
	}, []);
	React.useEffect(() => {
		return () => window.clearTimeout(timerRef.current);
	}, []);
	return [
		searchRef,
		handleTypeaheadSearch,
		resetTypeahead
	];
}
__name$1(useTypeaheadSearch, "useTypeaheadSearch");
function findNextItem(items, search, currentItem) {
	const normalizedSearch = search.length > 1 && Array.from(search).every((char) => char === search[0]) ? search[0] : search;
	const currentItemIndex = currentItem ? items.indexOf(currentItem) : -1;
	let wrappedItems = wrapArray(items, Math.max(currentItemIndex, 0));
	if (normalizedSearch.length === 1) wrappedItems = wrappedItems.filter((v) => v !== currentItem);
	const nextItem = wrappedItems.find((item) => item.textValue.toLowerCase().startsWith(normalizedSearch.toLowerCase()));
	return nextItem !== currentItem ? nextItem : void 0;
}
__name$1(findNextItem, "findNextItem");
function getCSSZoom(element) {
	if (typeof element.currentCSSZoom === "number" && element.currentCSSZoom > 0) return element.currentCSSZoom;
	let zoom = 1;
	let current = element;
	while (current) {
		const rawZoom = getOwnerWindow(current).getComputedStyle(current).zoom;
		if (rawZoom && rawZoom !== "normal") {
			const parsed = parseFloat(rawZoom);
			if (Number.isFinite(parsed) && parsed > 0) zoom *= rawZoom.trim().endsWith("%") ? parsed / 100 : parsed;
		}
		if (current.parentElement) current = current.parentElement;
		else {
			const root = current.getRootNode();
			current = isShadowRoot$1(root) ? root.host : null;
		}
	}
	return zoom;
}
__name$1(getCSSZoom, "getCSSZoom");
// node_modules/@radix-ui/react-tooltip/dist/index.mjs
var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", {
	value,
	configurable: true
});
var [createTooltipContext, createTooltipScope] = /* @__PURE__ */ createContextScope("Tooltip", [createPopperScope]);
var usePopperScope = createPopperScope();
var PROVIDER_NAME = "TooltipProvider";
var DEFAULT_DELAY_DURATION = 700;
var TOOLTIP_OPEN = "tooltip.open";
var [TooltipProviderContextProvider, useTooltipProviderContext] = createTooltipContext(PROVIDER_NAME);
var interactionTrackers = /* @__PURE__ */ new WeakMap();
function trackInteractions(ownerDocument) {
	let tracker = interactionTrackers.get(ownerDocument);
	if (!tracker) {
		const newTracker = {
			isPointer: false,
			users: 0,
			handlePointerDown: /* @__PURE__ */ __name(() => newTracker.isPointer = true, "handlePointerDown"),
			handleKeyDown: /* @__PURE__ */ __name(() => newTracker.isPointer = false, "handleKeyDown")
		};
		ownerDocument.addEventListener("pointerdown", newTracker.handlePointerDown, true);
		ownerDocument.addEventListener("keydown", newTracker.handleKeyDown, true);
		interactionTrackers.set(ownerDocument, newTracker);
		tracker = newTracker;
	}
	const current = tracker;
	current.users++;
	return () => {
		current.users--;
		if (current.users > 0) return;
		ownerDocument.removeEventListener("pointerdown", current.handlePointerDown, true);
		ownerDocument.removeEventListener("keydown", current.handleKeyDown, true);
		interactionTrackers.delete(ownerDocument);
	};
}
__name(trackInteractions, "trackInteractions");
var isLastInteractionPointer = /* @__PURE__ */ __name((ownerDocument) => interactionTrackers.get(ownerDocument)?.isPointer ?? false, "isLastInteractionPointer");
var TooltipProvider$1 = /* @__PURE__ */ __name((props) => {
	const { __scopeTooltip, delayDuration = DEFAULT_DELAY_DURATION, skipDelayDuration = 300, disableHoverableContent = false, children } = props;
	const isOpenDelayedRef = React.useRef(true);
	const isPointerInTransitRef = React.useRef(false);
	const skipDelayTimerRef = React.useRef(0);
	const skipDelayDurationRef = React.useRef(skipDelayDuration);
	useLayoutEffect2$1(() => {
		skipDelayDurationRef.current = skipDelayDuration;
	}, [skipDelayDuration]);
	React.useEffect(() => {
		return () => window.clearTimeout(skipDelayTimerRef.current);
	}, []);
	React.useEffect(() => trackInteractions(getOwnerDocument(null)), []);
	return /* @__PURE__ */ jsx(TooltipProviderContextProvider, {
		scope: __scopeTooltip,
		isOpenDelayedRef,
		delayDuration,
		onOpen: React.useCallback(() => {
			if (skipDelayDurationRef.current <= 0) return;
			window.clearTimeout(skipDelayTimerRef.current);
			isOpenDelayedRef.current = false;
		}, []),
		onClose: React.useCallback(() => {
			if (skipDelayDurationRef.current <= 0) return;
			window.clearTimeout(skipDelayTimerRef.current);
			skipDelayTimerRef.current = window.setTimeout(() => isOpenDelayedRef.current = true, skipDelayDurationRef.current);
		}, []),
		isPointerInTransitRef,
		onPointerInTransitChange: React.useCallback((inTransit) => {
			isPointerInTransitRef.current = inTransit;
		}, []),
		disableHoverableContent,
		children
	});
}, "TooltipProvider");
var TOOLTIP_NAME = "Tooltip";
var [TooltipContextProvider, useTooltipContext] = createTooltipContext(TOOLTIP_NAME);
var Tooltip$1 = /* @__PURE__ */ __name((props) => {
	const { __scopeTooltip, children, open: openProp, defaultOpen, onOpenChange, disableHoverableContent: disableHoverableContentProp, delayDuration: delayDurationProp } = props;
	const providerContext = useTooltipProviderContext(TOOLTIP_NAME, props.__scopeTooltip);
	const popperScope = usePopperScope(__scopeTooltip);
	const triggerRef = React.useRef(null);
	const [triggerChangeListeners] = React.useState(() => /* @__PURE__ */ new Set());
	const onTriggerChange = React.useCallback((trigger) => {
		triggerRef.current = trigger;
		for (const listener of triggerChangeListeners) listener(trigger);
	}, [triggerChangeListeners]);
	const subscribeToTriggerChange = React.useCallback((listener) => {
		triggerChangeListeners.add(listener);
		return () => {
			triggerChangeListeners.delete(listener);
		};
	}, [triggerChangeListeners]);
	const [contentIdState, setContentId] = React.useState(void 0);
	const generatedContentId = useId();
	const openTimerRef = React.useRef(0);
	const disableHoverableContent = disableHoverableContentProp ?? providerContext.disableHoverableContent;
	const delayDuration = delayDurationProp ?? providerContext.delayDuration;
	const wasOpenDelayedRef = React.useRef(false);
	const contentId = contentIdState ?? generatedContentId;
	const [open, setOpen] = useControllableState({
		prop: openProp,
		defaultProp: defaultOpen ?? false,
		onChange: onOpenChange,
		caller: TOOLTIP_NAME
	});
	const isOpenRequestedRef = React.useRef(false);
	const contentIdRef = React.useRef(contentId);
	useLayoutEffect2$1(() => {
		contentIdRef.current = contentId;
	}, [contentId]);
	const { onOpen: onProviderOpen, onClose: onProviderClose } = providerContext;
	useLayoutEffect2$1(() => {
		if (!open || !isOpenRequestedRef.current) return;
		isOpenRequestedRef.current = false;
		onProviderOpen();
		document.dispatchEvent(new CustomEvent(TOOLTIP_OPEN, { detail: contentIdRef.current }));
		return () => onProviderClose();
	}, [
		open,
		onProviderOpen,
		onProviderClose
	]);
	const stateAttribute = React.useMemo(() => {
		return open ? wasOpenDelayedRef.current ? "delayed-open" : "instant-open" : "closed";
	}, [open]);
	const handleOpen = React.useCallback(() => {
		window.clearTimeout(openTimerRef.current);
		openTimerRef.current = 0;
		wasOpenDelayedRef.current = false;
		isOpenRequestedRef.current = true;
		setOpen(true);
	}, [setOpen]);
	const cancelOpen = React.useCallback(() => {
		window.clearTimeout(openTimerRef.current);
		openTimerRef.current = 0;
		if (isOpenRequestedRef.current) openTimerRef.current = window.setTimeout(() => {
			isOpenRequestedRef.current = false;
			openTimerRef.current = 0;
		}, 0);
	}, []);
	const handleClose = React.useCallback(() => {
		cancelOpen();
		setOpen(false);
	}, [cancelOpen, setOpen]);
	const handleDelayedOpen = React.useCallback(() => {
		window.clearTimeout(openTimerRef.current);
		openTimerRef.current = window.setTimeout(() => {
			wasOpenDelayedRef.current = true;
			isOpenRequestedRef.current = true;
			setOpen(true);
			openTimerRef.current = 0;
		}, delayDuration);
	}, [delayDuration, setOpen]);
	React.useEffect(() => {
		return () => {
			if (openTimerRef.current) {
				window.clearTimeout(openTimerRef.current);
				openTimerRef.current = 0;
			}
		};
	}, []);
	return /* @__PURE__ */ jsx(Popper, {
		...popperScope,
		children: /* @__PURE__ */ jsx(TooltipContextProvider, {
			scope: __scopeTooltip,
			contentId,
			setContentId,
			open,
			stateAttribute,
			triggerRef,
			onTriggerChange,
			subscribeToTriggerChange,
			onTriggerEnter: React.useCallback(() => {
				if (providerContext.isOpenDelayedRef.current) handleDelayedOpen();
				else handleOpen();
			}, [
				providerContext.isOpenDelayedRef,
				handleDelayedOpen,
				handleOpen
			]),
			onTriggerLeave: React.useCallback(() => {
				if (disableHoverableContent) handleClose();
				else cancelOpen();
			}, [
				cancelOpen,
				handleClose,
				disableHoverableContent
			]),
			onOpen: handleOpen,
			onClose: handleClose,
			disableHoverableContent,
			children
		})
	});
}, "Tooltip");
var TRIGGER_NAME = "TooltipTrigger";
var TooltipTrigger$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name(function TooltipTrigger2(props, forwardedRef) {
	const { __scopeTooltip, "aria-describedby": ariaDescribedby, ...triggerProps } = props;
	const context = useTooltipContext(TRIGGER_NAME, __scopeTooltip);
	const providerContext = useTooltipProviderContext(TRIGGER_NAME, __scopeTooltip);
	const popperScope = usePopperScope(__scopeTooltip);
	const onTriggerChange = context.onTriggerChange;
	const triggerElementRef = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, React.useCallback((node) => {
		triggerElementRef.current = node;
		if (node) onTriggerChange(node);
	}, [onTriggerChange]));
	const isPointerDownRef = React.useRef(false);
	const hasPointerMoveOpenedRef = React.useRef(false);
	const isWindowBlurredRef = React.useRef(false);
	const handlePointerUp = React.useCallback(() => isPointerDownRef.current = false, []);
	React.useEffect(() => {
		const ownerDocument = getOwnerDocument(triggerElementRef.current);
		return () => ownerDocument.removeEventListener("pointerup", handlePointerUp);
	}, [handlePointerUp]);
	React.useEffect(() => trackInteractions(getOwnerDocument(triggerElementRef.current)), []);
	const { open, onClose } = context;
	const handleBlur = React.useCallback(/* @__PURE__ */ __name(function handleBlur2() {
		getOwnerWindow(triggerElementRef.current).removeEventListener("blur", handleBlur2);
		hasPointerMoveOpenedRef.current = false;
		onClose();
	}, "handleBlur"), [onClose]);
	React.useEffect(() => {
		const ownerWindow = getOwnerWindow(triggerElementRef.current);
		if (open && hasPointerMoveOpenedRef.current) ownerWindow.addEventListener("blur", handleBlur);
		return () => ownerWindow.removeEventListener("blur", handleBlur);
	}, [open, handleBlur]);
	React.useEffect(() => {
		const ownerWindow = getOwnerWindow(triggerElementRef.current);
		let resetFrame;
		const cancelReset = /* @__PURE__ */ __name(() => {
			if (resetFrame !== void 0) {
				ownerWindow.cancelAnimationFrame(resetFrame);
				resetFrame = void 0;
			}
		}, "cancelReset");
		const handleWindowBlur = /* @__PURE__ */ __name(() => {
			cancelReset();
			const trigger = triggerElementRef.current;
			isWindowBlurredRef.current = trigger !== null && getRootActiveElement(trigger) === trigger;
		}, "handleWindowBlur");
		const handleWindowFocus = /* @__PURE__ */ __name(() => {
			cancelReset();
			if (isWindowBlurredRef.current) resetFrame = ownerWindow.requestAnimationFrame(() => {
				isWindowBlurredRef.current = false;
				resetFrame = void 0;
			});
		}, "handleWindowFocus");
		ownerWindow.addEventListener("blur", handleWindowBlur);
		ownerWindow.addEventListener("focus", handleWindowFocus);
		return () => {
			ownerWindow.removeEventListener("blur", handleWindowBlur);
			ownerWindow.removeEventListener("focus", handleWindowFocus);
			cancelReset();
		};
	}, []);
	return /* @__PURE__ */ jsx(PopperAnchor, {
		asChild: true,
		...popperScope,
		children: /* @__PURE__ */ jsx(Primitive.button, {
			"aria-describedby": context.open ? concatAriaDescribedby(ariaDescribedby, context.contentId) : ariaDescribedby,
			"data-state": context.stateAttribute,
			...triggerProps,
			ref: composedRefs,
			onPointerMove: composeEventHandlers(props.onPointerMove, (event) => {
				if (event.pointerType === "touch") return;
				if (!hasPointerMoveOpenedRef.current && !providerContext.isPointerInTransitRef.current) {
					context.onTriggerEnter();
					hasPointerMoveOpenedRef.current = true;
					getOwnerWindow(triggerElementRef.current).addEventListener("blur", handleBlur);
				}
			}),
			onPointerLeave: composeEventHandlers(props.onPointerLeave, () => {
				context.onTriggerLeave();
				hasPointerMoveOpenedRef.current = false;
				if (!open) getOwnerWindow(triggerElementRef.current).removeEventListener("blur", handleBlur);
			}),
			onPointerDown: composeEventHandlers(props.onPointerDown, () => {
				if (context.open) context.onClose();
				isPointerDownRef.current = true;
				getOwnerDocument(triggerElementRef.current).addEventListener("pointerup", handlePointerUp, { once: true });
			}),
			onFocus: composeEventHandlers(props.onFocus, () => {
				if (isWindowBlurredRef.current) {
					isWindowBlurredRef.current = false;
					return;
				}
				if (isPointerDownRef.current || isLastInteractionPointer(getOwnerDocument(triggerElementRef.current))) return;
				context.onOpen();
			}),
			onBlur: composeEventHandlers(props.onBlur, handleBlur),
			onClick: composeEventHandlers(props.onClick, context.onClose)
		})
	});
}, "TooltipTrigger"));
var PORTAL_NAME = "TooltipPortal";
var [PortalProvider, usePortalContext] = createTooltipContext(PORTAL_NAME, { forceMount: void 0 });
var TooltipPortal = /* @__PURE__ */ __name((props) => {
	const { __scopeTooltip, forceMount, children, container } = props;
	const context = useTooltipContext(PORTAL_NAME, __scopeTooltip);
	return /* @__PURE__ */ jsx(PortalProvider, {
		scope: __scopeTooltip,
		forceMount,
		children: /* @__PURE__ */ jsx(Presence, {
			present: forceMount || context.open,
			children: /* @__PURE__ */ jsx(Portal, {
				asChild: true,
				container,
				children
			})
		})
	});
}, "TooltipPortal");
var CONTENT_NAME = "TooltipContent";
var TooltipContent$1 = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name(function TooltipContent2(props, forwardedRef) {
	const portalContext = usePortalContext(CONTENT_NAME, props.__scopeTooltip);
	const { forceMount = portalContext.forceMount, side = "top", ...contentProps } = props;
	const context = useTooltipContext(CONTENT_NAME, props.__scopeTooltip);
	return /* @__PURE__ */ jsx(Presence, {
		present: forceMount || context.open,
		children: context.disableHoverableContent ? /* @__PURE__ */ jsx(TooltipContentImpl, {
			side,
			...contentProps,
			ref: forwardedRef
		}) : /* @__PURE__ */ jsx(TooltipContentHoverable, {
			side,
			...contentProps,
			ref: forwardedRef
		})
	});
}, "TooltipContent"));
var TooltipContentHoverable = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name(function TooltipContentHoverable2(props, forwardedRef) {
	const context = useTooltipContext(CONTENT_NAME, props.__scopeTooltip);
	const providerContext = useTooltipProviderContext(CONTENT_NAME, props.__scopeTooltip);
	const ref = React.useRef(null);
	const composedRefs = useComposedRefs(forwardedRef, ref);
	const [pointerGraceArea, setPointerGraceArea] = React.useState(null);
	const { triggerRef, subscribeToTriggerChange, onClose } = context;
	const content = ref.current;
	const [trigger, setTrigger] = React.useState(null);
	useLayoutEffect2$1(() => {
		setTrigger(triggerRef.current);
		return subscribeToTriggerChange(setTrigger);
	}, [triggerRef, subscribeToTriggerChange]);
	const { onPointerInTransitChange } = providerContext;
	const handleRemoveGraceArea = React.useCallback(() => {
		setPointerGraceArea(null);
		onPointerInTransitChange(false);
	}, [onPointerInTransitChange]);
	const handleCreateGraceArea = React.useCallback((event, hoverTarget) => {
		const currentTarget = event.currentTarget;
		const isCrossDocument = getOwnerDocument(currentTarget) !== getOwnerDocument(hoverTarget);
		const currentOffset = isCrossDocument ? getFrameOffset(currentTarget) : {
			x: 0,
			y: 0
		};
		const targetOffset = isCrossDocument ? getFrameOffset(hoverTarget) : {
			x: 0,
			y: 0
		};
		const exitPoint = {
			x: event.clientX + currentOffset.x,
			y: event.clientY + currentOffset.y
		};
		const paddedExitPoints = getPaddedExitPoints(exitPoint, getExitSideFromRect(exitPoint, offsetRect(currentTarget.getBoundingClientRect(), currentOffset)));
		const hoverTargetPoints = getPointsFromRect(offsetRect(hoverTarget.getBoundingClientRect(), targetOffset));
		const graceArea = getHull([...paddedExitPoints, ...hoverTargetPoints]);
		setPointerGraceArea(graceArea);
		onPointerInTransitChange(true);
	}, [onPointerInTransitChange]);
	React.useEffect(() => {
		return () => handleRemoveGraceArea();
	}, [handleRemoveGraceArea]);
	React.useEffect(() => {
		if (trigger && content) {
			const handleTriggerLeave = /* @__PURE__ */ __name((event) => handleCreateGraceArea(event, content), "handleTriggerLeave");
			const handleContentLeave = /* @__PURE__ */ __name((event) => handleCreateGraceArea(event, trigger), "handleContentLeave");
			trigger.addEventListener("pointerleave", handleTriggerLeave);
			content.addEventListener("pointerleave", handleContentLeave);
			return () => {
				trigger.removeEventListener("pointerleave", handleTriggerLeave);
				content.removeEventListener("pointerleave", handleContentLeave);
			};
		}
	}, [
		trigger,
		content,
		handleCreateGraceArea,
		handleRemoveGraceArea
	]);
	React.useEffect(() => {
		if (pointerGraceArea) {
			const ownerDocuments = /* @__PURE__ */ new Set([getOwnerDocument(content), getOwnerDocument(triggerRef.current)]);
			const isCrossDocument = ownerDocuments.size > 1;
			const handleTrackPointerGrace = /* @__PURE__ */ __name((event) => {
				const target = event.target;
				const offset = isCrossDocument ? getFrameOffset(target) : {
					x: 0,
					y: 0
				};
				const pointerPosition = {
					x: event.clientX + offset.x,
					y: event.clientY + offset.y
				};
				const hasEnteredTarget = triggerRef.current?.contains(target) || content?.contains(target);
				const isPointerOutsideGraceArea = !isPointInPolygon(pointerPosition, pointerGraceArea);
				if (hasEnteredTarget) handleRemoveGraceArea();
				else if (isPointerOutsideGraceArea) {
					handleRemoveGraceArea();
					onClose();
				}
			}, "handleTrackPointerGrace");
			for (const ownerDocument of ownerDocuments) ownerDocument.addEventListener("pointermove", handleTrackPointerGrace);
			return () => {
				for (const ownerDocument of ownerDocuments) ownerDocument.removeEventListener("pointermove", handleTrackPointerGrace);
			};
		}
	}, [
		triggerRef,
		content,
		pointerGraceArea,
		onClose,
		handleRemoveGraceArea
	]);
	return /* @__PURE__ */ jsx(TooltipContentImpl, {
		...props,
		ref: composedRefs
	});
}, "TooltipContentHoverable"));
var Slottable = /* @__PURE__ */ createSlottable("TooltipContent");
var TooltipContentImpl = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name(function TooltipContentImpl2(props, forwardedRef) {
	const { __scopeTooltip, children, "aria-label": ariaLabel, id: idProp, onEscapeKeyDown, onPointerDownOutside, ...contentProps } = props;
	const context = useTooltipContext(CONTENT_NAME, __scopeTooltip);
	const popperScope = usePopperScope(__scopeTooltip);
	const hasIntersectedOnceRef = React.useRef(false);
	const { onClose, triggerRef, subscribeToTriggerChange, open } = context;
	const [contentNode, setContentNode] = React.useState(null);
	const composedRefs = useComposedRefs(forwardedRef, setContentNode);
	useFocusScopeBranch(contentNode);
	React.useEffect(() => {
		hasIntersectedOnceRef.current = false;
		if (!open) return;
		if (typeof IntersectionObserver === "undefined") {
			hasIntersectedOnceRef.current = true;
			return;
		}
		let observer;
		const observeTrigger = /* @__PURE__ */ __name((trigger) => {
			observer?.disconnect();
			hasIntersectedOnceRef.current = false;
			if (!trigger) return;
			observer = new IntersectionObserver(([entry]) => {
				if (entry?.isIntersecting) {
					hasIntersectedOnceRef.current = true;
					observer?.disconnect();
				}
			}, {
				root: null,
				rootMargin: "0px",
				threshold: .1
			});
			observer.observe(trigger);
		}, "observeTrigger");
		observeTrigger(triggerRef.current);
		const unsubscribe = subscribeToTriggerChange(observeTrigger);
		return () => {
			unsubscribe();
			observer?.disconnect();
		};
	}, [
		open,
		triggerRef,
		subscribeToTriggerChange
	]);
	React.useEffect(() => {
		const handleTooltipOpen = /* @__PURE__ */ __name((event) => {
			if (event.detail === context.contentId) return;
			onClose();
		}, "handleTooltipOpen");
		document.addEventListener(TOOLTIP_OPEN, handleTooltipOpen);
		return () => document.removeEventListener(TOOLTIP_OPEN, handleTooltipOpen);
	}, [context.contentId, onClose]);
	React.useEffect(() => {
		if (!open) return;
		const handleScroll = /* @__PURE__ */ __name((event) => {
			const trigger = triggerRef.current;
			if (trigger && isNode$1(event.target) && event.target.contains(trigger) && hasIntersectedOnceRef.current) onClose();
		}, "handleScroll");
		const ownerWindow = getOwnerWindow(triggerRef.current);
		ownerWindow.addEventListener("scroll", handleScroll, { capture: true });
		return () => ownerWindow.removeEventListener("scroll", handleScroll, { capture: true });
	}, [
		open,
		triggerRef,
		onClose
	]);
	const { setContentId } = context;
	useLayoutEffect2$1(() => {
		setContentId(idProp);
		return () => {
			setContentId(void 0);
		};
	}, [idProp, setContentId]);
	return /* @__PURE__ */ jsx(DismissableLayer, {
		asChild: true,
		disableOutsidePointerEvents: false,
		onEscapeKeyDown,
		onPointerDownOutside,
		onFocusOutside: (event) => event.preventDefault(),
		onDismiss: onClose,
		children: /* @__PURE__ */ jsxs(PopperContent, {
			"data-state": context.stateAttribute,
			role: ariaLabel ? void 0 : "tooltip",
			id: ariaLabel ? void 0 : context.contentId,
			...popperScope,
			...contentProps,
			ref: composedRefs,
			style: {
				...contentProps.style,
				"--radix-tooltip-content-transform-origin": "var(--radix-popper-transform-origin)",
				"--radix-tooltip-content-available-width": "var(--radix-popper-available-width)",
				"--radix-tooltip-content-available-height": "var(--radix-popper-available-height)",
				"--radix-tooltip-trigger-width": "var(--radix-popper-anchor-width)",
				"--radix-tooltip-trigger-height": "var(--radix-popper-anchor-height)"
			},
			children: [/* @__PURE__ */ jsx(Slottable, { children }), ariaLabel ? /* @__PURE__ */ jsx(VisuallyHidden, {
				id: context.contentId,
				role: "tooltip",
				children: ariaLabel
			}) : null]
		})
	});
}, "TooltipContentImpl"));
var TooltipArrow = /* @__PURE__ */ React.forwardRef(/* @__PURE__ */ __name(function TooltipArrow2(props, forwardedRef) {
	const { __scopeTooltip, ...arrowProps } = props;
	const popperScope = usePopperScope(__scopeTooltip);
	return /* @__PURE__ */ jsx(PopperArrow, {
		...popperScope,
		...arrowProps,
		ref: forwardedRef
	});
}, "TooltipArrow"));
function getFrameOffset(node) {
	let x = 0;
	let y = 0;
	let currentWindow = getOwnerWindow(node);
	while (currentWindow && currentWindow.frameElement) try {
		const frameRect = currentWindow.frameElement.getBoundingClientRect();
		x += frameRect.left;
		y += frameRect.top;
		currentWindow = currentWindow.parent;
	} catch {
		break;
	}
	return {
		x,
		y
	};
}
__name(getFrameOffset, "getFrameOffset");
function offsetRect(rect, offset) {
	return {
		top: rect.top + offset.y,
		right: rect.right + offset.x,
		bottom: rect.bottom + offset.y,
		left: rect.left + offset.x
	};
}
__name(offsetRect, "offsetRect");
function getExitSideFromRect(point, rect) {
	const top = Math.abs(rect.top - point.y);
	const bottom = Math.abs(rect.bottom - point.y);
	const right = Math.abs(rect.right - point.x);
	const left = Math.abs(rect.left - point.x);
	switch (Math.min(top, bottom, right, left)) {
		case left: return "left";
		case right: return "right";
		case top: return "top";
		case bottom: return "bottom";
		default: throw new Error("unreachable");
	}
}
__name(getExitSideFromRect, "getExitSideFromRect");
function getPaddedExitPoints(exitPoint, exitSide, padding = 5) {
	const paddedExitPoints = [];
	switch (exitSide) {
		case "top":
			paddedExitPoints.push({
				x: exitPoint.x - padding,
				y: exitPoint.y + padding
			}, {
				x: exitPoint.x + padding,
				y: exitPoint.y + padding
			});
			break;
		case "bottom":
			paddedExitPoints.push({
				x: exitPoint.x - padding,
				y: exitPoint.y - padding
			}, {
				x: exitPoint.x + padding,
				y: exitPoint.y - padding
			});
			break;
		case "left":
			paddedExitPoints.push({
				x: exitPoint.x + padding,
				y: exitPoint.y - padding
			}, {
				x: exitPoint.x + padding,
				y: exitPoint.y + padding
			});
			break;
		case "right": paddedExitPoints.push({
			x: exitPoint.x - padding,
			y: exitPoint.y - padding
		}, {
			x: exitPoint.x - padding,
			y: exitPoint.y + padding
		});
	}
	return paddedExitPoints;
}
__name(getPaddedExitPoints, "getPaddedExitPoints");
function getPointsFromRect(rect) {
	const { top, right, bottom, left } = rect;
	return [
		{
			x: left,
			y: top
		},
		{
			x: right,
			y: top
		},
		{
			x: right,
			y: bottom
		},
		{
			x: left,
			y: bottom
		}
	];
}
__name(getPointsFromRect, "getPointsFromRect");
function isPointInPolygon(point, polygon) {
	const { x, y } = point;
	let inside = false;
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const ii = polygon[i];
		const jj = polygon[j];
		const xi = ii.x;
		const yi = ii.y;
		const xj = jj.x;
		const yj = jj.y;
		if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}
__name(isPointInPolygon, "isPointInPolygon");
function getHull(points) {
	const newPoints = points.slice();
	newPoints.sort((a, b) => {
		if (a.x < b.x) return -1;
		else if (a.x > b.x) return 1;
		else if (a.y < b.y) return -1;
		else if (a.y > b.y) return 1;
		else return 0;
	});
	return getHullPresorted(newPoints);
}
__name(getHull, "getHull");
function getHullPresorted(points) {
	if (points.length <= 1) return points.slice();
	const upperHull = [];
	for (let i = 0; i < points.length; i++) {
		const p = points[i];
		while (upperHull.length >= 2) {
			const q = upperHull[upperHull.length - 1];
			const r = upperHull[upperHull.length - 2];
			if ((q.x - r.x) * (p.y - r.y) >= (q.y - r.y) * (p.x - r.x)) upperHull.pop();
			else break;
		}
		upperHull.push(p);
	}
	upperHull.pop();
	const lowerHull = [];
	for (let i = points.length - 1; i >= 0; i--) {
		const p = points[i];
		while (lowerHull.length >= 2) {
			const q = lowerHull[lowerHull.length - 1];
			const r = lowerHull[lowerHull.length - 2];
			if ((q.x - r.x) * (p.y - r.y) >= (q.y - r.y) * (p.x - r.x)) lowerHull.pop();
			else break;
		}
		lowerHull.push(p);
	}
	lowerHull.pop();
	if (upperHull.length === 1 && lowerHull.length === 1 && upperHull[0].x === lowerHull[0].x && upperHull[0].y === lowerHull[0].y) return upperHull;
	else return upperHull.concat(lowerHull);
}
__name(getHullPresorted, "getHullPresorted");
// ../pi-web/web/src/components/ui/avatar.tsx
function Avatar({ className, size = "default", ...props }) {
	return /* @__PURE__ */ jsx(Avatar$1, {
		"data-slot": "avatar",
		"data-size": size,
		className: cn("group/avatar relative flex size-8 shrink-0 rounded-full select-none after:absolute after:inset-0 after:rounded-full after:border after:border-border after:mix-blend-darken data-[size=lg]:size-10 data-[size=sm]:size-6 dark:after:mix-blend-lighten", className),
		...props
	});
}
function AvatarFallback({ className, ...props }) {
	return /* @__PURE__ */ jsx(AvatarFallback$1, {
		"data-slot": "avatar-fallback",
		className: cn("flex size-full items-center justify-center rounded-full bg-muted text-sm text-muted-foreground group-data-[size=sm]/avatar:text-xs", className),
		...props
	});
}
// node_modules/clsx/dist/clsx.mjs
function r(e) {
	var t, f, n = "";
	if ("string" == typeof e || "number" == typeof e) n += e;
	else if ("object" == typeof e) if (Array.isArray(e)) {
		var o = e.length;
		for (t = 0; t < o; t++) e[t] && (f = r(e[t])) && (n && (n += " "), n += f);
	} else for (f in e) e[f] && (n && (n += " "), n += f);
	return n;
}
function clsx() {
	for (var e, t, f = 0, n = "", o = arguments.length; f < o; f++) (e = arguments[f]) && (t = r(e)) && (n && (n += " "), n += t);
	return n;
}
// node_modules/class-variance-authority/dist/index.mjs
/**
* Copyright 2022 Joe Bell. All rights reserved.
*
* This file is licensed to you under the Apache License, Version 2.0
* (the "License"); you may not use this file except in compliance with the
* License. You may obtain a copy of the License at
*
*   http://www.apache.org/licenses/LICENSE-2.0
*
* Unless required by applicable law or agreed to in writing, software
* distributed under the License is distributed on an "AS IS" BASIS, WITHOUT
* WARRANTIES OR REPRESENTATIONS OF ANY KIND, either express or implied. See the
* License for the specific language governing permissions and limitations under
* the License.
*/ const falsyToString = (value) => typeof value === "boolean" ? `${value}` : value === 0 ? "0" : value;
const cx = clsx;
const cva = (base, config) => (props) => {
	var _config_compoundVariants;
	if ((config === null || config === void 0 ? void 0 : config.variants) == null) return cx(base, props === null || props === void 0 ? void 0 : props.class, props === null || props === void 0 ? void 0 : props.className);
	const { variants, defaultVariants } = config;
	const getVariantClassNames = Object.keys(variants).map((variant) => {
		const variantProp = props === null || props === void 0 ? void 0 : props[variant];
		const defaultVariantProp = defaultVariants === null || defaultVariants === void 0 ? void 0 : defaultVariants[variant];
		if (variantProp === null) return null;
		const variantKey = falsyToString(variantProp) || falsyToString(defaultVariantProp);
		return variants[variant][variantKey];
	});
	const propsWithoutUndefined = props && Object.entries(props).reduce((acc, param) => {
		let [key, value] = param;
		if (value === void 0) return acc;
		acc[key] = value;
		return acc;
	}, {});
	const getCompoundVariantClassNames = config === null || config === void 0 ? void 0 : (_config_compoundVariants = config.compoundVariants) === null || _config_compoundVariants === void 0 ? void 0 : _config_compoundVariants.reduce((acc, param) => {
		let { class: cvClass, className: cvClassName, ...compoundVariantOptions } = param;
		return Object.entries(compoundVariantOptions).every((param) => {
			let [key, value] = param;
			return Array.isArray(value) ? value.includes({
				...defaultVariants,
				...propsWithoutUndefined
			}[key]) : {
				...defaultVariants,
				...propsWithoutUndefined
			}[key] === value;
		}) ? [
			...acc,
			cvClass,
			cvClassName
		] : acc;
	}, []);
	return cx(base, getVariantClassNames, getCompoundVariantClassNames, props === null || props === void 0 ? void 0 : props.class, props === null || props === void 0 ? void 0 : props.className);
};
// ../pi-web/web/src/components/ui/badge.tsx
const badgeVariants = cva("group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-[0.625rem] font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-2.5!", {
	variants: { variant: {
		default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
		secondary: "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
		destructive: "bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
		outline: "border-border bg-input/20 text-foreground dark:bg-input/30 [a]:hover:bg-muted [a]:hover:text-muted-foreground",
		ghost: "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
		link: "text-primary underline-offset-4 hover:underline"
	} },
	defaultVariants: { variant: "default" }
});
function Badge({ className, variant = "default", asChild = false, ...props }) {
	return /* @__PURE__ */ jsx(asChild ? Slot$4 : "span", {
		"data-slot": "badge",
		"data-variant": variant,
		className: cn(badgeVariants({ variant }), className),
		...props
	});
}
// ../pi-web/web/src/components/ui/button.tsx
const buttonVariants = cva("group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-xs/relaxed font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4", {
	variants: {
		variant: {
			default: "bg-primary text-primary-foreground hover:bg-primary/80",
			outline: "border-border hover:bg-input/50 hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:bg-input/30",
			secondary: "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
			ghost: "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
			destructive: "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
			link: "text-primary underline-offset-4 hover:underline"
		},
		size: {
			default: "h-7 gap-1 px-2 text-xs/relaxed has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
			xs: "h-5 gap-1 rounded-sm px-2 text-[0.625rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-2.5",
			sm: "h-6 gap-1 px-2 text-xs/relaxed has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
			lg: "h-8 gap-1 px-2.5 text-xs/relaxed has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-4",
			icon: "size-7 [&_svg:not([class*='size-'])]:size-3.5",
			"icon-xs": "size-5 rounded-sm [&_svg:not([class*='size-'])]:size-2.5",
			"icon-sm": "size-6 [&_svg:not([class*='size-'])]:size-3",
			"icon-lg": "size-8 [&_svg:not([class*='size-'])]:size-4"
		}
	},
	defaultVariants: {
		variant: "default",
		size: "default"
	}
});
function Button({ className, variant = "default", size = "default", asChild = false, ...props }) {
	return /* @__PURE__ */ jsx(asChild ? Slot$4 : "button", {
		"data-slot": "button",
		"data-variant": variant,
		"data-size": size,
		className: cn(buttonVariants({
			variant,
			size,
			className
		})),
		...props
	});
}
// ../pi-web/web/src/components/ui/card.tsx
function Card({ className, size = "default", ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "card",
		"data-size": size,
		className: cn("group/card flex flex-col gap-(--card-spacing) overflow-hidden rounded-lg bg-card py-(--card-spacing) text-xs/relaxed text-card-foreground ring-1 ring-foreground/10 [--card-spacing:--spacing(4)] has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] *:[img:first-child]:rounded-t-lg *:[img:last-child]:rounded-b-lg", className),
		...props
	});
}
// ../pi-web/web/src/components/ui/checkbox.tsx
function Checkbox({ className, ...props }) {
	return /* @__PURE__ */ jsx(Checkbox$1, {
		"data-slot": "checkbox",
		className: cn("peer relative flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input transition-shadow outline-none group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary", className),
		...props,
		children: /* @__PURE__ */ jsx(CheckboxIndicator, {
			"data-slot": "checkbox-indicator",
			className: "grid place-content-center text-current transition-none [&>svg]:size-3.5",
			children: /* @__PURE__ */ jsx(Check, {})
		})
	});
}
// ../pi-web/web/src/components/ui/collapsible.tsx
function Collapsible({ ...props }) {
	return /* @__PURE__ */ jsx(Collapsible$1, {
		"data-slot": "collapsible",
		...props
	});
}
function CollapsibleTrigger({ ...props }) {
	return /* @__PURE__ */ jsx(CollapsibleTrigger$1, {
		"data-slot": "collapsible-trigger",
		...props
	});
}
function CollapsibleContent({ ...props }) {
	return /* @__PURE__ */ jsx(CollapsibleContent$1, {
		"data-slot": "collapsible-content",
		...props
	});
}
// node_modules/cmdk/dist/chunk-NZJY6EH4.mjs
var U = 1, Y$1 = .9, H = .8, J = .17, p = .1, u = .999, $ = .9999;
var k$1 = .99, m = /[\\\/_+.#"@\[\(\{&]/, B$1 = /[\\\/_+.#"@\[\(\{&]/g, K$1 = /[\s-]/, X = /[\s-]/g;
function G(_, C, h, P, A, f, O) {
	if (f === C.length) return A === _.length ? U : k$1;
	var T = `${A},${f}`;
	if (O[T] !== void 0) return O[T];
	for (var L = P.charAt(f), c = h.indexOf(L, A), S = 0, E, N, R, M; c >= 0;) E = G(_, C, h, P, c + 1, f + 1, O), E > S && (c === A ? E *= U : m.test(_.charAt(c - 1)) ? (E *= H, R = _.slice(A, c - 1).match(B$1), R && A > 0 && (E *= Math.pow(u, R.length))) : K$1.test(_.charAt(c - 1)) ? (E *= Y$1, M = _.slice(A, c - 1).match(X), M && A > 0 && (E *= Math.pow(u, M.length))) : (E *= J, A > 0 && (E *= Math.pow(u, c - A))), _.charAt(c) !== C.charAt(f) && (E *= $)), (E < p && h.charAt(c - 1) === P.charAt(f + 1) || P.charAt(f + 1) === P.charAt(f) && h.charAt(c - 1) !== P.charAt(f)) && (N = G(_, C, h, P, c + 1, f + 2, O), N * p > E && (E = N * p)), E > S && (S = E), c = h.indexOf(L, c + 1);
	return O[T] = S, S;
}
function D(_) {
	return _.toLowerCase().replace(X, " ");
}
function W(_, C, h) {
	return _ = h && h.length > 0 ? `${_ + " " + h.join(" ")}` : _, G(_, C, D(_), D(C), 0, 0, {});
}
// node_modules/cmdk/dist/index.mjs
var N = "[cmdk-group=\"\"]", Y = "[cmdk-group-items=\"\"]", be = "[cmdk-group-heading=\"\"]", le = "[cmdk-item=\"\"]", ce = `${le}:not([aria-disabled="true"])`, Z = "cmdk-item-select", T = "data-value", Re = (r, o, n) => W(r, o, n), ue = React.createContext(void 0), K = () => React.useContext(ue), de = React.createContext(void 0), ee = () => React.useContext(de), fe = React.createContext(void 0), me = React.forwardRef((r, o) => {
	let n = L(() => {
		var e, a;
		return {
			search: "",
			value: (a = (e = r.value) != null ? e : r.defaultValue) != null ? a : "",
			selectedItemId: void 0,
			filtered: {
				count: 0,
				items: /* @__PURE__ */ new Map(),
				groups: /* @__PURE__ */ new Set()
			}
		};
	}), u = L(() => /* @__PURE__ */ new Set()), c = L(() => /* @__PURE__ */ new Map()), d = L(() => /* @__PURE__ */ new Map()), f = L(() => /* @__PURE__ */ new Set()), p = pe(r), { label: b, children: m, value: R, onValueChange: x, filter: C, shouldFilter: S, loop: A, disablePointerSelection: ge = !1, vimBindings: j = !0, ...O } = r, $ = useId(), q = useId(), _ = useId(), I = React.useRef(null), v = ke();
	k(() => {
		if (R !== void 0) {
			let e = R.trim();
			n.current.value = e, E.emit();
		}
	}, [R]), k(() => {
		v(6, ne);
	}, []);
	let E = React.useMemo(() => ({
		subscribe: (e) => (f.current.add(e), () => f.current.delete(e)),
		snapshot: () => n.current,
		setState: (e, a, s) => {
			var i, l, g, y;
			if (!Object.is(n.current[e], a)) {
				if (n.current[e] = a, e === "search") J(), z(), v(1, W);
				else if (e === "value") {
					if (document.activeElement.hasAttribute("cmdk-input") || document.activeElement.hasAttribute("cmdk-root")) {
						let h = document.getElementById(_);
						h ? h.focus() : (i = document.getElementById($)) == null || i.focus();
					}
					if (v(7, () => {
						var h;
						n.current.selectedItemId = (h = M()) == null ? void 0 : h.id, E.emit();
					}), s || v(5, ne), ((l = p.current) == null ? void 0 : l.value) !== void 0) {
						let h = a != null ? a : "";
						(y = (g = p.current).onValueChange) == null || y.call(g, h);
						return;
					}
				}
				E.emit();
			}
		},
		emit: () => {
			f.current.forEach((e) => e());
		}
	}), []), U = React.useMemo(() => ({
		value: (e, a, s) => {
			var i;
			a !== ((i = d.current.get(e)) == null ? void 0 : i.value) && (d.current.set(e, {
				value: a,
				keywords: s
			}), n.current.filtered.items.set(e, te(a, s)), v(2, () => {
				z(), E.emit();
			}));
		},
		item: (e, a) => (u.current.add(e), a && (c.current.has(a) ? c.current.get(a).add(e) : c.current.set(a, /* @__PURE__ */ new Set([e]))), v(3, () => {
			J(), z(), n.current.value || W(), E.emit();
		}), () => {
			d.current.delete(e), u.current.delete(e), n.current.filtered.items.delete(e);
			let s = M();
			v(4, () => {
				J(), (s == null ? void 0 : s.getAttribute("id")) === e && W(), E.emit();
			});
		}),
		group: (e) => (c.current.has(e) || c.current.set(e, /* @__PURE__ */ new Set()), () => {
			d.current.delete(e), c.current.delete(e);
		}),
		filter: () => p.current.shouldFilter,
		label: b || r["aria-label"],
		getDisablePointerSelection: () => p.current.disablePointerSelection,
		listId: $,
		inputId: _,
		labelId: q,
		listInnerRef: I
	}), []);
	function te(e, a) {
		var i, l;
		let s = (l = (i = p.current) == null ? void 0 : i.filter) != null ? l : Re;
		return e ? s(e, n.current.search, a) : 0;
	}
	function z() {
		if (!n.current.search || p.current.shouldFilter === !1) return;
		let e = n.current.filtered.items, a = [];
		n.current.filtered.groups.forEach((i) => {
			let l = c.current.get(i), g = 0;
			l.forEach((y) => {
				let h = e.get(y);
				g = Math.max(h, g);
			}), a.push([i, g]);
		});
		let s = I.current;
		V().sort((i, l) => {
			var h, F;
			let g = i.getAttribute("id"), y = l.getAttribute("id");
			return ((h = e.get(y)) != null ? h : 0) - ((F = e.get(g)) != null ? F : 0);
		}).forEach((i) => {
			let l = i.closest(Y);
			l ? l.appendChild(i.parentElement === l ? i : i.closest(`${Y} > *`)) : s.appendChild(i.parentElement === s ? i : i.closest(`${Y} > *`));
		}), a.sort((i, l) => l[1] - i[1]).forEach((i) => {
			var g;
			let l = (g = I.current) == null ? void 0 : g.querySelector(`${N}[${T}="${encodeURIComponent(i[0])}"]`);
			l?.parentElement.appendChild(l);
		});
	}
	function W() {
		let e = V().find((s) => s.getAttribute("aria-disabled") !== "true"), a = e == null ? void 0 : e.getAttribute(T);
		E.setState("value", a || void 0);
	}
	function J() {
		var a, s, i, l;
		if (!n.current.search || p.current.shouldFilter === !1) {
			n.current.filtered.count = u.current.size;
			return;
		}
		n.current.filtered.groups = /* @__PURE__ */ new Set();
		let e = 0;
		for (let g of u.current) {
			let F = te((s = (a = d.current.get(g)) == null ? void 0 : a.value) != null ? s : "", (l = (i = d.current.get(g)) == null ? void 0 : i.keywords) != null ? l : []);
			n.current.filtered.items.set(g, F), F > 0 && e++;
		}
		for (let [g, y] of c.current) for (let h of y) if (n.current.filtered.items.get(h) > 0) {
			n.current.filtered.groups.add(g);
			break;
		}
		n.current.filtered.count = e;
	}
	function ne() {
		var a, s, i;
		let e = M();
		e && (((a = e.parentElement) == null ? void 0 : a.firstChild) === e && ((i = (s = e.closest(N)) == null ? void 0 : s.querySelector(be)) == null || i.scrollIntoView({ block: "nearest" })), e.scrollIntoView({ block: "nearest" }));
	}
	function M() {
		var e;
		return (e = I.current) == null ? void 0 : e.querySelector(`${le}[aria-selected="true"]`);
	}
	function V() {
		var e;
		return Array.from(((e = I.current) == null ? void 0 : e.querySelectorAll(ce)) || []);
	}
	function X(e) {
		let s = V()[e];
		s && E.setState("value", s.getAttribute(T));
	}
	function Q(e) {
		var g;
		let a = M(), s = V(), i = s.findIndex((y) => y === a), l = s[i + e];
		(g = p.current) != null && g.loop && (l = i + e < 0 ? s[s.length - 1] : i + e === s.length ? s[0] : s[i + e]), l && E.setState("value", l.getAttribute(T));
	}
	function re(e) {
		let a = M(), s = a == null ? void 0 : a.closest(N), i;
		for (; s && !i;) s = e > 0 ? we(s, N) : De(s, N), i = s == null ? void 0 : s.querySelector(ce);
		i ? E.setState("value", i.getAttribute(T)) : Q(e);
	}
	let oe = () => X(V().length - 1), ie = (e) => {
		e.preventDefault(), e.metaKey ? oe() : e.altKey ? re(1) : Q(1);
	}, se = (e) => {
		e.preventDefault(), e.metaKey ? X(0) : e.altKey ? re(-1) : Q(-1);
	};
	return React.createElement(Primitive.div, {
		ref: o,
		tabIndex: -1,
		...O,
		"cmdk-root": "",
		onKeyDown: (e) => {
			var s;
			(s = O.onKeyDown) == null || s.call(O, e);
			let a = e.nativeEvent.isComposing || e.keyCode === 229;
			if (!(e.defaultPrevented || a)) switch (e.key) {
				case "n":
				case "j":
					j && e.ctrlKey && ie(e);
					break;
				case "ArrowDown":
					ie(e);
					break;
				case "p":
				case "k":
					j && e.ctrlKey && se(e);
					break;
				case "ArrowUp":
					se(e);
					break;
				case "Home":
					e.preventDefault(), X(0);
					break;
				case "End":
					e.preventDefault(), oe();
					break;
				case "Enter": {
					e.preventDefault();
					let i = M();
					if (i) {
						let l = new Event(Z);
						i.dispatchEvent(l);
					}
				}
			}
		}
	}, React.createElement("label", {
		"cmdk-label": "",
		htmlFor: U.inputId,
		id: U.labelId,
		style: Te
	}, b), B(r, (e) => React.createElement(de.Provider, { value: E }, React.createElement(ue.Provider, { value: U }, e))));
}), he = React.forwardRef((r, o) => {
	var _, I;
	let n = useId(), u = React.useRef(null), c = React.useContext(fe), d = K(), f = pe(r), p = (I = (_ = f.current) == null ? void 0 : _.forceMount) != null ? I : c == null ? void 0 : c.forceMount;
	k(() => {
		if (!p) return d.item(n, c == null ? void 0 : c.id);
	}, [p]);
	let b = ve(n, u, [
		r.value,
		r.children,
		u
	], r.keywords), m = ee(), R = P((v) => v.value && v.value === b.current), x = P((v) => p || d.filter() === !1 ? !0 : v.search ? v.filtered.items.get(n) > 0 : !0);
	React.useEffect(() => {
		let v = u.current;
		if (!(!v || r.disabled)) return v.addEventListener(Z, C), () => v.removeEventListener(Z, C);
	}, [
		x,
		r.onSelect,
		r.disabled
	]);
	function C() {
		var v, E;
		S(), (E = (v = f.current).onSelect) == null || E.call(v, b.current);
	}
	function S() {
		m.setState("value", b.current, !0);
	}
	if (!x) return null;
	let { disabled: A, value: ge, onSelect: j, forceMount: O, keywords: $, ...q } = r;
	return React.createElement(Primitive.div, {
		ref: composeRefs(u, o),
		...q,
		id: n,
		"cmdk-item": "",
		role: "option",
		"aria-disabled": !!A,
		"aria-selected": !!R,
		"data-disabled": !!A,
		"data-selected": !!R,
		onPointerMove: A || d.getDisablePointerSelection() ? void 0 : S,
		onClick: A ? void 0 : C
	}, r.children);
}), Ee = React.forwardRef((r, o) => {
	let { heading: n, children: u, forceMount: c, ...d } = r, f = useId(), p = React.useRef(null), b = React.useRef(null), m = useId(), R = K(), x = P((S) => c || R.filter() === !1 ? !0 : S.search ? S.filtered.groups.has(f) : !0);
	k(() => R.group(f), []), ve(f, p, [
		r.value,
		r.heading,
		b
	]);
	let C = React.useMemo(() => ({
		id: f,
		forceMount: c
	}), [c]);
	return React.createElement(Primitive.div, {
		ref: composeRefs(p, o),
		...d,
		"cmdk-group": "",
		role: "presentation",
		hidden: x ? void 0 : !0
	}, n && React.createElement("div", {
		ref: b,
		"cmdk-group-heading": "",
		"aria-hidden": !0,
		id: m
	}, n), B(r, (S) => React.createElement("div", {
		"cmdk-group-items": "",
		role: "group",
		"aria-labelledby": n ? m : void 0
	}, React.createElement(fe.Provider, { value: C }, S))));
}), ye = React.forwardRef((r, o) => {
	let { alwaysRender: n, ...u } = r, c = React.useRef(null), d = P((f) => !f.search);
	return !n && !d ? null : React.createElement(Primitive.div, {
		ref: composeRefs(c, o),
		...u,
		"cmdk-separator": "",
		role: "separator"
	});
}), Se = React.forwardRef((r, o) => {
	let { onValueChange: n, ...u } = r, c = r.value != null, d = ee(), f = P((m) => m.search), p = P((m) => m.selectedItemId), b = K();
	return React.useEffect(() => {
		r.value != null && d.setState("search", r.value);
	}, [r.value]), React.createElement(Primitive.input, {
		ref: o,
		...u,
		"cmdk-input": "",
		autoComplete: "off",
		autoCorrect: "off",
		spellCheck: !1,
		"aria-autocomplete": "list",
		role: "combobox",
		"aria-expanded": !0,
		"aria-controls": b.listId,
		"aria-labelledby": b.labelId,
		"aria-activedescendant": p,
		id: b.inputId,
		type: "text",
		value: c ? r.value : f,
		onChange: (m) => {
			c || d.setState("search", m.target.value), n?.(m.target.value);
		}
	});
}), Ce = React.forwardRef((r, o) => {
	let { children: n, label: u = "Suggestions", ...c } = r, d = React.useRef(null), f = React.useRef(null), p = P((m) => m.selectedItemId), b = K();
	return React.useEffect(() => {
		if (f.current && d.current) {
			let m = f.current, R = d.current, x, C = new ResizeObserver(() => {
				x = requestAnimationFrame(() => {
					let S = m.offsetHeight;
					R.style.setProperty("--cmdk-list-height", S.toFixed(1) + "px");
				});
			});
			return C.observe(m), () => {
				cancelAnimationFrame(x), C.unobserve(m);
			};
		}
	}, []), React.createElement(Primitive.div, {
		ref: composeRefs(d, o),
		...c,
		"cmdk-list": "",
		role: "listbox",
		tabIndex: -1,
		"aria-activedescendant": p,
		"aria-label": u,
		id: b.listId
	}, B(r, (m) => React.createElement("div", {
		ref: composeRefs(f, b.listInnerRef),
		"cmdk-list-sizer": ""
	}, m)));
}), xe = React.forwardRef((r, o) => {
	let { open: n, onOpenChange: u, overlayClassName: c, contentClassName: d, container: f, ...p } = r;
	return React.createElement(Dialog$1, {
		open: n,
		onOpenChange: u
	}, React.createElement(DialogPortal$1, { container: f }, React.createElement(DialogOverlay$1, {
		"cmdk-overlay": "",
		className: c
	}), React.createElement(DialogContent$1, {
		"aria-label": r.label,
		"cmdk-dialog": "",
		className: d
	}, React.createElement(me, {
		ref: o,
		...p
	}))));
}), Ie = React.forwardRef((r, o) => P((u) => u.filtered.count === 0) ? React.createElement(Primitive.div, {
	ref: o,
	...r,
	"cmdk-empty": "",
	role: "presentation"
}) : null), Pe = React.forwardRef((r, o) => {
	let { progress: n, children: u, label: c = "Loading...", ...d } = r;
	return React.createElement(Primitive.div, {
		ref: o,
		...d,
		"cmdk-loading": "",
		role: "progressbar",
		"aria-valuenow": n,
		"aria-valuemin": 0,
		"aria-valuemax": 100,
		"aria-label": c
	}, B(r, (f) => React.createElement("div", { "aria-hidden": !0 }, f)));
}), _e = Object.assign(me, {
	List: Ce,
	Item: he,
	Input: Se,
	Group: Ee,
	Separator: ye,
	Dialog: xe,
	Empty: Ie,
	Loading: Pe
});
function we(r, o) {
	let n = r.nextElementSibling;
	for (; n;) {
		if (n.matches(o)) return n;
		n = n.nextElementSibling;
	}
}
function De(r, o) {
	let n = r.previousElementSibling;
	for (; n;) {
		if (n.matches(o)) return n;
		n = n.previousElementSibling;
	}
}
function pe(r) {
	let o = React.useRef(r);
	return k(() => {
		o.current = r;
	}), o;
}
var k = typeof window == "undefined" ? React.useEffect : React.useLayoutEffect;
function L(r) {
	let o = React.useRef();
	return o.current === void 0 && (o.current = r()), o;
}
function P(r) {
	let o = ee(), n = () => r(o.snapshot());
	return React.useSyncExternalStore(o.subscribe, n, n);
}
function ve(r, o, n, u = []) {
	let c = React.useRef(), d = K();
	return k(() => {
		var b;
		let f = (() => {
			var m;
			for (let R of n) {
				if (typeof R == "string") return R.trim();
				if (typeof R == "object" && "current" in R) return R.current ? (m = R.current.textContent) == null ? void 0 : m.trim() : c.current;
			}
		})(), p = u.map((m) => m.trim());
		d.value(r, f, p), (b = o.current) == null || b.setAttribute(T, f), c.current = f;
	}), c;
}
var ke = () => {
	let [r, o] = React.useState(), n = L(() => /* @__PURE__ */ new Map());
	return k(() => {
		n.current.forEach((u) => u()), n.current = /* @__PURE__ */ new Map();
	}, [r]), (u, c) => {
		n.current.set(u, c), o({});
	};
};
function Me(r) {
	let o = r.type;
	return typeof o == "function" ? o(r.props) : "render" in o ? o.render(r.props) : r;
}
function B({ asChild: r, children: o }, n) {
	return r && React.isValidElement(o) ? React.cloneElement(Me(o), { ref: o.ref }, n(o.props.children)) : n(o);
}
var Te = {
	position: "absolute",
	width: "1px",
	height: "1px",
	padding: "0",
	margin: "-1px",
	overflow: "hidden",
	clip: "rect(0, 0, 0, 0)",
	whiteSpace: "nowrap",
	borderWidth: "0"
};
// ../pi-web/web/src/components/ui/dialog.tsx
function Dialog({ ...props }) {
	return /* @__PURE__ */ jsx(Dialog$1, {
		"data-slot": "dialog",
		...props
	});
}
function DialogPortal({ ...props }) {
	return /* @__PURE__ */ jsx(DialogPortal$1, {
		"data-slot": "dialog-portal",
		...props
	});
}
function DialogOverlay({ className, ...props }) {
	return /* @__PURE__ */ jsx(DialogOverlay$1, {
		"data-slot": "dialog-overlay",
		className: cn("fixed inset-0 isolate z-50 bg-black/80 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0", className),
		...props
	});
}
function DialogContent({ className, children, showCloseButton = true, ...props }) {
	return /* @__PURE__ */ jsxs(DialogPortal, { children: [/* @__PURE__ */ jsx(DialogOverlay, {}), /* @__PURE__ */ jsxs(DialogContent$1, {
		"data-slot": "dialog-content",
		className: cn("fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-xs/relaxed text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", className),
		...props,
		children: [children, showCloseButton && /* @__PURE__ */ jsx(DialogClose, {
			"data-slot": "dialog-close",
			asChild: true,
			children: /* @__PURE__ */ jsxs(Button, {
				variant: "ghost",
				className: "absolute top-2 right-2",
				size: "icon-sm",
				children: [/* @__PURE__ */ jsx(X$1, {}), /* @__PURE__ */ jsx("span", {
					className: "sr-only",
					children: "Close"
				})]
			})
		})]
	})] });
}
function DialogHeader({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "dialog-header",
		className: cn("flex flex-col gap-1", className),
		...props
	});
}
function DialogFooter({ className, showCloseButton = false, children, ...props }) {
	return /* @__PURE__ */ jsxs("div", {
		"data-slot": "dialog-footer",
		className: cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className),
		...props,
		children: [children, showCloseButton && /* @__PURE__ */ jsx(DialogClose, {
			asChild: true,
			children: /* @__PURE__ */ jsx(Button, {
				variant: "outline",
				children: "Close"
			})
		})]
	});
}
function DialogTitle({ className, ...props }) {
	return /* @__PURE__ */ jsx(DialogTitle$1, {
		"data-slot": "dialog-title",
		className: cn("font-heading text-sm font-medium", className),
		...props
	});
}
function DialogDescription({ className, ...props }) {
	return /* @__PURE__ */ jsx(DialogDescription$1, {
		"data-slot": "dialog-description",
		className: cn("text-xs/relaxed text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground", className),
		...props
	});
}
// ../pi-web/web/src/components/ui/input.tsx
function Input({ className, type, ...props }) {
	return /* @__PURE__ */ jsx("input", {
		type,
		"data-slot": "input",
		className: cn("h-7 w-full min-w-0 rounded-md border border-input bg-input/20 px-2 py-0.5 text-sm transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-xs/relaxed file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:text-xs/relaxed dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40", className),
		...props
	});
}
// ../pi-web/web/src/components/ui/textarea.tsx
function Textarea({ className, ...props }) {
	return /* @__PURE__ */ jsx("textarea", {
		"data-slot": "textarea",
		className: cn("flex field-sizing-content min-h-16 w-full resize-none rounded-md border border-input bg-input/20 px-2 py-2 text-sm transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 md:text-xs/relaxed dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40", className),
		...props
	});
}
// ../pi-web/web/src/components/ui/input-group.tsx
function InputGroup({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "input-group",
		role: "group",
		className: cn("group/input-group relative flex h-7 w-full min-w-0 items-center rounded-md border border-input bg-input/20 transition-colors outline-none in-data-[slot=combobox-content]:focus-within:border-inherit in-data-[slot=combobox-content]:focus-within:ring-0 has-data-[align=block-end]:rounded-md has-data-[align=block-start]:rounded-md has-[textarea]:rounded-md has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>textarea]:h-auto dark:bg-input/30 has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:border-ring has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:ring-2 has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:ring-ring/30 has-[[data-slot][aria-invalid=true]]:[&:not(:has([popover]_[data-slot][aria-invalid=true]))]:border-destructive has-[[data-slot][aria-invalid=true]]:[&:not(:has([popover]_[data-slot][aria-invalid=true]))]:ring-2 has-[[data-slot][aria-invalid=true]]:[&:not(:has([popover]_[data-slot][aria-invalid=true]))]:ring-destructive/20 dark:has-[[data-slot][aria-invalid=true]]:[&:not(:has([popover]_[data-slot][aria-invalid=true]))]:ring-destructive/40 has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-1.5 has-[>[data-align=inline-start]]:[&>input]:pl-1.5", className),
		...props
	});
}
const inputGroupAddonVariants = cva("flex h-auto cursor-text items-center justify-center gap-1 py-2 text-xs/relaxed font-medium text-muted-foreground select-none group-data-[disabled=true]/input-group:opacity-50 **:data-[slot=kbd]:rounded-[calc(var(--radius-sm)-2px)] **:data-[slot=kbd]:bg-muted-foreground/10 **:data-[slot=kbd]:px-1 **:data-[slot=kbd]:text-[0.625rem] [&>svg:not([class*='size-'])]:size-3.5", {
	variants: { align: {
		"inline-start": "order-first pl-2 has-[>button]:ml-[-0.275rem] has-[>kbd]:ml-[-0.275rem]",
		"inline-end": "order-last pr-2 has-[>button]:mr-[-0.275rem] has-[>kbd]:mr-[-0.275rem]",
		"block-start": "order-first w-full justify-start px-2 pt-2 group-has-[>input]/input-group:pt-2 [.border-b]:pb-2",
		"block-end": "order-last w-full justify-start px-2 pb-2 group-has-[>input]/input-group:pb-2 [.border-t]:pt-2"
	} },
	defaultVariants: { align: "inline-start" }
});
function InputGroupAddon({ className, align = "inline-start", ...props }) {
	return /* @__PURE__ */ jsx("div", {
		role: "group",
		"data-slot": "input-group-addon",
		"data-align": align,
		className: cn(inputGroupAddonVariants({ align }), className),
		onClick: (e) => {
			if (e.target.closest("button")) return;
			e.currentTarget.parentElement?.querySelector("input")?.focus();
		},
		...props
	});
}
// ../pi-web/web/src/components/ui/command.tsx
function Command({ className, ...props }) {
	return /* @__PURE__ */ jsx(_e, {
		"data-slot": "command",
		className: cn("flex size-full flex-col overflow-hidden rounded-xl bg-popover p-1 text-popover-foreground", className),
		...props
	});
}
function CommandInput({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "command-input-wrapper",
		className: "p-1 pb-0",
		children: /* @__PURE__ */ jsxs(InputGroup, {
			className: "h-8! bg-input/20 dark:bg-input/30",
			children: [/* @__PURE__ */ jsx(_e.Input, {
				"data-slot": "command-input",
				className: cn("w-full text-xs/relaxed outline-hidden disabled:cursor-not-allowed disabled:opacity-50", className),
				...props
			}), /* @__PURE__ */ jsx(InputGroupAddon, { children: /* @__PURE__ */ jsx(Search, { className: "size-3.5 shrink-0 opacity-50" }) })]
		})
	});
}
function CommandList({ className, ...props }) {
	return /* @__PURE__ */ jsx(_e.List, {
		"data-slot": "command-list",
		className: cn("no-scrollbar max-h-72 scroll-py-1 overflow-x-hidden overflow-y-auto outline-none", className),
		...props
	});
}
function CommandItem({ className, children, ...props }) {
	return /* @__PURE__ */ jsxs(_e.Item, {
		"data-slot": "command-item",
		className: cn("group/command-item relative flex min-h-7 cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-xs/relaxed outline-hidden select-none in-data-[slot=dialog-content]:rounded-md data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-muted data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5 data-selected:*:[svg]:text-foreground", className),
		...props,
		children: [children, /* @__PURE__ */ jsx(Check, { className: "ml-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100" })]
	});
}
// ../pi-web/web/src/components/ui/empty.tsx
function Empty({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "empty",
		className: cn("flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-xl border-dashed p-6 text-center text-balance", className),
		...props
	});
}
function EmptyHeader({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "empty-header",
		className: cn("flex max-w-sm flex-col items-center gap-1", className),
		...props
	});
}
const emptyMediaVariants = cva("mb-2 flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0", {
	variants: { variant: {
		default: "bg-transparent",
		icon: "flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground [&_svg:not([class*='size-'])]:size-4"
	} },
	defaultVariants: { variant: "default" }
});
function EmptyMedia({ className, variant = "default", ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "empty-icon",
		"data-variant": variant,
		className: cn(emptyMediaVariants({
			variant,
			className
		})),
		...props
	});
}
function EmptyTitle({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "empty-title",
		className: cn("font-heading text-sm font-medium tracking-tight", className),
		...props
	});
}
function EmptyDescription({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "empty-description",
		className: cn("text-xs/relaxed text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary", className),
		...props
	});
}
function EmptyContent({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "empty-content",
		className: cn("flex w-full max-w-sm min-w-0 flex-col items-center gap-2 text-xs/relaxed text-balance", className),
		...props
	});
}
// ../pi-web/web/src/components/ui/popover.tsx
function Popover({ ...props }) {
	return /* @__PURE__ */ jsx(Popover$1, {
		"data-slot": "popover",
		...props
	});
}
function PopoverContent({ className, align = "center", sideOffset = 4, ...props }) {
	return /* @__PURE__ */ jsx(PopoverPortal, { children: /* @__PURE__ */ jsx(PopoverContent$1, {
		"data-slot": "popover-content",
		align,
		sideOffset,
		className: cn("z-50 flex w-72 origin-(--radix-popover-content-transform-origin) flex-col gap-4 rounded-lg bg-popover p-2.5 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", className),
		...props
	}) });
}
function PopoverAnchor({ ...props }) {
	return /* @__PURE__ */ jsx(PopoverAnchor$1, {
		"data-slot": "popover-anchor",
		...props
	});
}
// ../pi-web/web/src/components/ui/progress.tsx
function Progress({ className, value, ...props }) {
	return /* @__PURE__ */ jsx(Progress$1, {
		"data-slot": "progress",
		className: cn("relative flex h-1 w-full items-center overflow-x-hidden rounded-md bg-muted", className),
		...props,
		children: /* @__PURE__ */ jsx(ProgressIndicator, {
			"data-slot": "progress-indicator",
			className: "size-full flex-1 bg-primary transition-all",
			style: { transform: `translateX(-${100 - (value || 0)}%)` }
		})
	});
}
// ../pi-web/web/src/components/ui/select.tsx
function Select({ ...props }) {
	return /* @__PURE__ */ jsx(Select$1, {
		"data-slot": "select",
		...props
	});
}
function SelectGroup({ className, ...props }) {
	return /* @__PURE__ */ jsx(SelectGroup$1, {
		"data-slot": "select-group",
		className: cn("scroll-my-1 p-1", className),
		...props
	});
}
function SelectValue({ ...props }) {
	return /* @__PURE__ */ jsx(SelectValue$1, {
		"data-slot": "select-value",
		...props
	});
}
function SelectTrigger({ className, size = "default", children, ...props }) {
	return /* @__PURE__ */ jsxs(SelectTrigger$1, {
		"data-slot": "select-trigger",
		"data-size": size,
		className: cn("flex w-fit items-center justify-between gap-1.5 rounded-md border border-input bg-input/20 px-2 py-1.5 text-xs/relaxed whitespace-nowrap transition-colors outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground data-[size=default]:h-7 data-[size=sm]:h-6 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5", className),
		...props,
		children: [children, /* @__PURE__ */ jsx(SelectIcon, {
			asChild: true,
			children: /* @__PURE__ */ jsx(ChevronDown, { className: "pointer-events-none size-3.5 text-muted-foreground" })
		})]
	});
}
function SelectContent({ className, children, position = "item-aligned", align = "center", ...props }) {
	return /* @__PURE__ */ jsx(SelectPortal, { children: /* @__PURE__ */ jsxs(SelectContent$1, {
		"data-slot": "select-content",
		"data-align-trigger": position === "item-aligned",
		className: cn("relative z-50 max-h-(--radix-select-content-available-height) min-w-32 origin-(--radix-select-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[align-trigger=true]:animate-none data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", position === "popper" && "data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1", className),
		position,
		align,
		...props,
		children: [
			/* @__PURE__ */ jsx(SelectScrollUpButton, {}),
			/* @__PURE__ */ jsx(SelectViewport, {
				"data-position": position,
				className: cn("data-[position=popper]:h-(--radix-select-trigger-height) data-[position=popper]:w-full data-[position=popper]:min-w-(--radix-select-trigger-width)", position === "popper" && ""),
				children
			}),
			/* @__PURE__ */ jsx(SelectScrollDownButton, {})
		]
	}) });
}
function SelectLabel({ className, ...props }) {
	return /* @__PURE__ */ jsx(SelectLabel$1, {
		"data-slot": "select-label",
		className: cn("px-2 py-1.5 text-xs text-muted-foreground", className),
		...props
	});
}
function SelectItem({ className, children, ...props }) {
	return /* @__PURE__ */ jsxs(SelectItem$1, {
		"data-slot": "select-item",
		className: cn("relative flex min-h-7 w-full cursor-default items-center gap-2 rounded-md px-2 py-1 text-xs/relaxed outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2", className),
		...props,
		children: [/* @__PURE__ */ jsx("span", {
			className: "pointer-events-none absolute right-2 flex items-center justify-center",
			children: /* @__PURE__ */ jsx(SelectItemIndicator, { children: /* @__PURE__ */ jsx(Check, { className: "pointer-events-none" }) })
		}), /* @__PURE__ */ jsx(SelectItemText, { children })]
	});
}
function SelectScrollUpButton({ className, ...props }) {
	return /* @__PURE__ */ jsx(SelectScrollUpButton$1, {
		"data-slot": "select-scroll-up-button",
		className: cn("z-10 flex cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-3.5", className),
		...props,
		children: /* @__PURE__ */ jsx(ChevronUp, {})
	});
}
function SelectScrollDownButton({ className, ...props }) {
	return /* @__PURE__ */ jsx(SelectScrollDownButton$1, {
		"data-slot": "select-scroll-down-button",
		className: cn("z-10 flex cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-3.5", className),
		...props,
		children: /* @__PURE__ */ jsx(ChevronDown, {})
	});
}
// ../pi-web/web/src/components/ui/sheet.tsx
function Sheet({ ...props }) {
	return /* @__PURE__ */ jsx(Dialog$1, {
		"data-slot": "sheet",
		...props
	});
}
function SheetPortal({ ...props }) {
	return /* @__PURE__ */ jsx(DialogPortal$1, {
		"data-slot": "sheet-portal",
		...props
	});
}
function SheetOverlay({ className, ...props }) {
	return /* @__PURE__ */ jsx(DialogOverlay$1, {
		"data-slot": "sheet-overlay",
		className: cn("fixed inset-0 z-50 bg-black/80 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0", className),
		...props
	});
}
function SheetContent({ className, children, side = "right", showCloseButton = true, ...props }) {
	return /* @__PURE__ */ jsxs(SheetPortal, { children: [/* @__PURE__ */ jsx(SheetOverlay, {}), /* @__PURE__ */ jsxs(DialogContent$1, {
		"data-slot": "sheet-content",
		"data-side": side,
		className: cn("fixed z-50 flex flex-col bg-popover bg-clip-padding text-xs/relaxed text-popover-foreground shadow-lg transition duration-200 ease-in-out data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-[side=bottom]:data-open:slide-in-from-bottom-10 data-[side=left]:data-open:slide-in-from-left-10 data-[side=right]:data-open:slide-in-from-right-10 data-[side=top]:data-open:slide-in-from-top-10 data-closed:animate-out data-closed:fade-out-0 data-[side=bottom]:data-closed:slide-out-to-bottom-10 data-[side=left]:data-closed:slide-out-to-left-10 data-[side=right]:data-closed:slide-out-to-right-10 data-[side=top]:data-closed:slide-out-to-top-10", className),
		...props,
		children: [children, showCloseButton && /* @__PURE__ */ jsx(DialogClose, {
			"data-slot": "sheet-close",
			asChild: true,
			children: /* @__PURE__ */ jsxs(Button, {
				variant: "ghost",
				className: "absolute top-4 right-4",
				size: "icon-sm",
				children: [/* @__PURE__ */ jsx(X$1, {}), /* @__PURE__ */ jsx("span", {
					className: "sr-only",
					children: "Close"
				})]
			})
		})]
	})] });
}
// ../pi-web/web/src/components/ui/skeleton.tsx
function Skeleton({ className, ...props }) {
	return /* @__PURE__ */ jsx("div", {
		"data-slot": "skeleton",
		className: cn("animate-pulse rounded-md bg-muted", className),
		...props
	});
}
// ../pi-web/web/src/components/kit/dialogEscape.ts
const DialogEscapeContext = createContext(null);
const DialogEscapeProvider = DialogEscapeContext.Provider;
/** The enclosing `AppDialog`'s Escape forwarder, or `null` outside a dialog. */
function useDialogEscape() {
	return useContext(DialogEscapeContext);
}
// ../pi-web/web/src/components/ui/tooltip.tsx
function TooltipProvider({ delayDuration = 0, ...props }) {
	return /* @__PURE__ */ jsx(TooltipProvider$1, {
		"data-slot": "tooltip-provider",
		delayDuration,
		...props
	});
}
function Tooltip({ ...props }) {
	return /* @__PURE__ */ jsx(Tooltip$1, {
		"data-slot": "tooltip",
		...props
	});
}
function TooltipTrigger({ ...props }) {
	return /* @__PURE__ */ jsx(TooltipTrigger$1, {
		"data-slot": "tooltip-trigger",
		...props
	});
}
function TooltipContent({ className, sideOffset = 0, children, ...props }) {
	return /* @__PURE__ */ jsx(TooltipPortal, { children: /* @__PURE__ */ jsxs(TooltipContent$1, {
		"data-slot": "tooltip-content",
		sideOffset,
		className: cn("z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", className),
		...props,
		children: [children, /* @__PURE__ */ jsx(TooltipArrow, { className: "z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" })]
	}) });
}
// ../pi-web/web/src/components/kit/model.ts
/**
* Accessible attributes for an icon-only button. `label` is required (the
* tooltip is a mouse affordance, never the accessible name) and `aria-pressed`
* is emitted only when the caller actually has a toggle state.
*/
function iconButtonAria(label, pressed) {
	const trimmed = label.trim();
	if (trimmed.length === 0) throw new Error("IconButton: `label` must be a non-empty accessible name");
	return pressed === void 0 ? { "aria-label": trimmed } : {
		"aria-label": trimmed,
		"aria-pressed": pressed
	};
}
/**
* Whether an `IconButton` renders a tooltip at all:
*  - touch-primary devices (`pointer: coarse`) get the `aria-label` only;
*  - a disabled trigger never opens one (Radix skips disabled triggers, so the
*    tooltip root is not mounted at all);
*  - `tooltip={false}` opts out explicitly.
*/
function tooltipEnabled(options) {
	const { coarsePointer, disabled = false, tooltip = true } = options;
	return tooltip && !coarsePointer && !disabled;
}
function isDialogOpener(active) {
	if (!active || typeof active.tagName !== "string") return false;
	if (/^(body|html)$/i.test(active.tagName)) return false;
	return !active.closest("[data-slot=\"dialog-content\"]");
}
/**
* `AppDialog` dismiss policy: while an action is in flight (`busy`), Escape,
* outside clicks and the close button are all ignored so the dialog cannot be
* abandoned mid-request. Otherwise every path closes it.
*/
function dialogDismissAllowed(options) {
	return !options.busy;
}
// ../pi-web/web/src/components/kit/useCoarsePointer.ts
const COARSE_POINTER_QUERY = "(pointer: coarse)";
function matchesCoarsePointer() {
	return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(COARSE_POINTER_QUERY).matches;
}
/**
* True on touch-primary devices. Tooltips are suppressed there (a long-press
* hover tooltip is noise on a phone); every icon-only button still carries its
* `aria-label`, which is the real accessible name anyway.
*/
function useCoarsePointer() {
	const [coarse, setCoarse] = useState(matchesCoarsePointer);
	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const query = window.matchMedia(COARSE_POINTER_QUERY);
		const update = () => setCoarse(query.matches);
		update();
		query.addEventListener("change", update);
		return () => query.removeEventListener("change", update);
	}, []);
	return coarse;
}
// ../pi-web/web/src/components/kit/IconButton.tsx
/**
* Icon-only action button: shadcn `Button` (unified radius / size / variant /
* focus-visible ring / disabled / aria-pressed) wrapped in a Radix `Tooltip`.
*
*  - `label` is required and becomes the `aria-label`; the tooltip repeats it
*    (or `tooltip` when the visible hint is longer, e.g. "Settings (Ctrl+,)").
*  - Touch devices (`pointer: coarse`) get no tooltip, only the aria-label.
*  - Disabled triggers skip the tooltip root entirely.
*  - Native `title` is intentionally not set (it would double the tooltip).
*
* S1 (Phase 2c) — the tooltip is a **hover-only** affordance, controlled by
* `hoverOpen`:
*  - It opens on `pointerenter` after `TOOLTIP_DELAY_MS` and closes on
*    `pointerleave` / `pointerdown` / `click`. Radix's own open-on-focus is
*    deliberately ignored (no `onOpenChange`), so tabbing to a button — or
*    focus returning to the gear after a dialog closes — never opens a
*    tooltip that would swallow the next `Escape` in its `DismissableLayer`.
*  - Inside an `AppDialog`, `Escape` while the tooltip is showing is forwarded
*    to the dialog (`useDialogEscape`), so one `Escape` closes the dialog.
*/
function IconButton({ label, icon, children, tooltip, pressed, variant = "ghost", size = "icon", asChild = false, side = "top", sideOffset = 6, className, disabled, type = "button", onPointerEnter, onPointerLeave, onPointerDown, onClick, ...rest }) {
	const coarsePointer = useCoarsePointer();
	const dialogEscape = useDialogEscape();
	const [hoverOpen, setHoverOpen] = React.useState(false);
	const openTimerRef = React.useRef(null);
	const showTooltip = tooltipEnabled({
		coarsePointer,
		disabled,
		tooltip: tooltip !== false
	});
	const cancelPendingOpen = React.useCallback(() => {
		if (openTimerRef.current !== null) {
			clearTimeout(openTimerRef.current);
			openTimerRef.current = null;
		}
	}, []);
	const closeTooltip = React.useCallback(() => {
		cancelPendingOpen();
		setHoverOpen(false);
	}, [cancelPendingOpen]);
	React.useEffect(() => cancelPendingOpen, [cancelPendingOpen]);
	React.useEffect(() => {
		if (!showTooltip) closeTooltip();
	}, [showTooltip, closeTooltip]);
	const button = /* @__PURE__ */ jsx(Button, {
		type,
		variant,
		size,
		asChild,
		disabled,
		"data-kit": "icon-btn",
		className,
		...iconButtonAria(label, pressed),
		...rest,
		onPointerEnter: (event) => {
			onPointerEnter?.(event);
			if (!showTooltip || event.pointerType === "touch") return;
			cancelPendingOpen();
			openTimerRef.current = setTimeout(() => {
				openTimerRef.current = null;
				setHoverOpen(true);
			}, 300);
		},
		onPointerLeave: (event) => {
			onPointerLeave?.(event);
			if (showTooltip) closeTooltip();
		},
		onPointerDown: (event) => {
			onPointerDown?.(event);
			if (showTooltip) closeTooltip();
		},
		onClick: (event) => {
			onClick?.(event);
			if (showTooltip) closeTooltip();
		},
		children: children ?? icon
	});
	if (!showTooltip) return button;
	return /* @__PURE__ */ jsxs(Tooltip, {
		open: hoverOpen,
		children: [/* @__PURE__ */ jsx(TooltipTrigger, {
			asChild: true,
			children: button
		}), /* @__PURE__ */ jsx(TooltipContent, {
			side,
			sideOffset,
			className: "data-[state=instant-open]:animate-in data-[state=instant-open]:fade-in-0 data-[state=instant-open]:zoom-in-95",
			onEscapeKeyDown: (event) => {
				setHoverOpen(false);
				if (!dialogEscape) return;
				event.preventDefault();
				dialogEscape.closeFromTooltip();
			},
			children: tooltip ?? label
		})]
	});
}
// ../pi-web/web/src/components/kit/Dialog.tsx
/** Elements that own the Escape key themselves (a native `<select>` popup, a text field). */
const ESCAPE_OWNER = /^(input|textarea|select)$/i;
function ownsEscape(target) {
	const node = target;
	if (!node || typeof node.tagName !== "string") return false;
	return node.isContentEditable || ESCAPE_OWNER.test(node.tagName);
}
/**
* App-wide dialog shell over shadcn/Radix `Dialog` (Phase 1 kit; the settings
* page and Start CLI use it since Phase 2c).
*
* Contract kept from the hand-written modals:
*  - `role="dialog"` + **explicit** `aria-modal="true"`: Radix sets
*    `role="dialog"` on the content but does NOT set `aria-modal`, and the
*    shell's Escape handlers (`App.tsx` → `querySelector('[aria-modal="true"]')`)
*    rely on it to back off while a dialog is open. Radix portals the content
*    to `document.body`, so the selector still finds it.
*  - `aria-labelledby` / `aria-describedby` point at the rendered
*    `titleId` / `descriptionId`.
*  - Escape, outside click, and the close icon button all go through
*    `onOpenChange(false)`; while `busy` every path is swallowed (and the
*    close button is disabled).
*  - Escape never closes while a text field / native `<select>` owns the key
*    (its own popup consumes it) — the same rule the hand-written dialogs had.
*  - Focus is trapped inside and returned to the opener on close (Radix
*    `FocusScope` + `DismissableLayer`), `Escape` is handled by Radix.
*  - A hover tooltip inside the dialog forwards `Escape` to the dialog instead
*    of swallowing it (`DialogEscapeProvider` + `IconButton`), so one key press
*    closes the dialog even while a tooltip is showing.
*  - The close control is the shared `IconButton` (lucide `X`, tooltip
*    "Close" / label + `(Esc)`).
*/
function AppDialog({ open, onOpenChange, titleId, descriptionId, title, description, busy = false, closeLabel = "Close", className, headerClassName, bodyClassName, footer, children }) {
	const openerRef = React.useRef(null);
	if (open && openerRef.current === null && typeof document !== "undefined") {
		const active = document.activeElement;
		if (active instanceof HTMLElement && isDialogOpener(active)) openerRef.current = active;
	}
	React.useEffect(() => {
		if (!open) return;
		return () => {
			const opener = openerRef.current;
			openerRef.current = null;
			if (opener && opener.isConnected) opener.focus();
		};
	}, [open]);
	const requestClose = React.useCallback((reason) => {
		if (dialogDismissAllowed({
			busy,
			reason
		})) onOpenChange(false);
	}, [busy, onOpenChange]);
	const escapeForwarder = React.useMemo(() => ({ closeFromTooltip: () => requestClose("escape") }), [requestClose]);
	return /* @__PURE__ */ jsx(Dialog, {
		open,
		onOpenChange: (next) => {
			if (!next && !dialogDismissAllowed({
				busy,
				reason: "escape"
			})) return;
			onOpenChange(next);
		},
		children: /* @__PURE__ */ jsx(DialogContent, {
			role: "dialog",
			"aria-modal": "true",
			"aria-labelledby": titleId,
			"aria-describedby": descriptionId,
			showCloseButton: false,
			className,
			onCloseAutoFocus: (event) => {
				event.preventDefault();
			},
			onEscapeKeyDown: (event) => {
				if (ownsEscape(event.target) || !dialogDismissAllowed({
					busy,
					reason: "escape"
				})) event.preventDefault();
			},
			onPointerDownOutside: (event) => {
				if (!dialogDismissAllowed({
					busy,
					reason: "outside"
				})) event.preventDefault();
			},
			onInteractOutside: (event) => {
				if (!dialogDismissAllowed({
					busy,
					reason: "outside"
				})) event.preventDefault();
			},
			children: /* @__PURE__ */ jsxs(DialogEscapeProvider, {
				value: escapeForwarder,
				children: [
					/* @__PURE__ */ jsxs(DialogHeader, {
						className: headerClassName,
						children: [/* @__PURE__ */ jsxs("div", {
							className: "flex items-center gap-2",
							children: [title !== void 0 && /* @__PURE__ */ jsx(DialogTitle, {
								id: titleId,
								className: "min-w-0 flex-1 text-[15px] leading-[1.35] font-semibold break-words",
								children: title
							}), /* @__PURE__ */ jsx(IconButton, {
								label: closeLabel,
								tooltip: `${closeLabel} (Esc)`,
								icon: /* @__PURE__ */ jsx(X$1, {}),
								variant: "ghost",
								size: "icon-sm",
								className: "ml-auto shrink-0",
								disabled: busy,
								onClick: () => requestClose("close")
							})]
						}), description !== void 0 && /* @__PURE__ */ jsx(DialogDescription, {
							id: descriptionId,
							children: description
						})]
					}),
					/* @__PURE__ */ jsx("div", {
						className: bodyClassName,
						children
					}),
					footer ? /* @__PURE__ */ jsx(DialogFooter, { children: footer }) : null
				]
			})
		})
	});
}
// ../pi-web/web/src/components/ui/label.tsx
function Label({ className, ...props }) {
	return /* @__PURE__ */ jsx(Label$1, {
		"data-slot": "label",
		className: cn("flex items-center gap-2 text-xs/relaxed leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50", className),
		...props
	});
}
// ../pi-web/web/src/components/kit/Field.tsx
/**
* Form field layout (label above, hint/error below) for the dialog forms that
* migrate in Phase 2c (`StartCliDialog`, `ImportDialog`, settings).
*/
function Field({ label, htmlFor, hint, error, className, children, ...props }) {
	return /* @__PURE__ */ jsxs("div", {
		"data-slot": "field",
		className: cn("kit-field", className),
		...props,
		children: [
			/* @__PURE__ */ jsx(Label, {
				htmlFor,
				className: "kit-field-label",
				children: label
			}),
			children,
			hint ? /* @__PURE__ */ jsx("p", {
				className: "kit-field-hint",
				children: hint
			}) : null,
			error ? /* @__PURE__ */ jsx("p", {
				className: "kit-field-error",
				role: "alert",
				children: error
			}) : null
		]
	});
}
// ../pi-web/web/src/components/kit/Btn.tsx
/**
* Text button wrapper over shadcn `Button`: same variants (`default` = accent
* primary, `outline`, `secondary`, `ghost`, `destructive`, `link`), the same
* radius/typography/focus ring and the same `data-kit="btn"` hit box (30px
* desktop / ≥40px touch, see `src/styles.css`).
*
* Text buttons are kept only where the label is the content (dialog confirm /
* cancel, destructive/verbose actions such as "Close session" alternatives or
* "Click to load full output"). Everything icon-only uses `IconButton`.
*/
function Btn({ variant = "secondary", size = "sm", asChild = false, className, type = "button", ...rest }) {
	return /* @__PURE__ */ jsx(Button, {
		type,
		variant,
		size,
		asChild,
		"data-kit": "btn",
		className,
		...rest
	});
}
// ../pi-web/web/src/components/ui/dropdown-menu.tsx
function DropdownMenu({ ...props }) {
	return /* @__PURE__ */ jsx(DropdownMenu$1, {
		"data-slot": "dropdown-menu",
		...props
	});
}
function DropdownMenuTrigger({ ...props }) {
	return /* @__PURE__ */ jsx(DropdownMenuTrigger$1, {
		"data-slot": "dropdown-menu-trigger",
		...props
	});
}
function DropdownMenuContent({ className, align = "start", sideOffset = 4, ...props }) {
	return /* @__PURE__ */ jsx(DropdownMenuPortal, { children: /* @__PURE__ */ jsx(DropdownMenuContent$1, {
		"data-slot": "dropdown-menu-content",
		sideOffset,
		align,
		className: cn("z-50 max-h-(--radix-dropdown-menu-content-available-height) w-(--radix-dropdown-menu-trigger-width) min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", className),
		...props
	}) });
}
function DropdownMenuItem({ className, inset, variant = "default", ...props }) {
	return /* @__PURE__ */ jsx(DropdownMenuItem$1, {
		"data-slot": "dropdown-menu-item",
		"data-inset": inset,
		"data-variant": variant,
		className: cn("group/dropdown-menu-item relative flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 py-1 text-xs/relaxed outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-7.5 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5 data-[variant=destructive]:*:[svg]:text-destructive", className),
		...props
	});
}
function DropdownMenuCheckboxItem({ className, children, checked, inset, ...props }) {
	return /* @__PURE__ */ jsxs(DropdownMenuCheckboxItem$1, {
		"data-slot": "dropdown-menu-checkbox-item",
		"data-inset": inset,
		className: cn("relative flex min-h-7 cursor-default items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-xs outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-7.5 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5", className),
		checked,
		...props,
		children: [/* @__PURE__ */ jsx("span", {
			className: "pointer-events-none absolute right-2 flex items-center justify-center",
			"data-slot": "dropdown-menu-checkbox-item-indicator",
			children: /* @__PURE__ */ jsx(DropdownMenuItemIndicator, { children: /* @__PURE__ */ jsx(Check, {}) })
		}), children]
	});
}
function DropdownMenuLabel({ className, inset, ...props }) {
	return /* @__PURE__ */ jsx(DropdownMenuLabel$1, {
		"data-slot": "dropdown-menu-label",
		"data-inset": inset,
		className: cn("px-2 py-1.5 text-xs text-muted-foreground data-inset:pl-7.5", className),
		...props
	});
}
function DropdownMenuSeparator({ className, ...props }) {
	return /* @__PURE__ */ jsx(DropdownMenuSeparator$1, {
		"data-slot": "dropdown-menu-separator",
		className: cn("-mx-1 my-1 h-px bg-border/50", className),
		...props
	});
}
// pi-web/kanban/ui.ts
/**
* pi-panel.kanban — browser-safe pure model for the web facet.
*
* Everything here is imported by `web.tsx` (bundled into `web.js` and run in
* the browser) AND by `node --test`, so it must stay free of Node and DOM
* imports. It carries:
*   - the wire types the server facet returns (`board` / `item` payloads);
*   - the scoped-label / board-list helpers used to render the board (lists,
*     label matching, drop plans) — mirrors of the pure functions in
*     `kanban/model.ts`;
*   - the column/order math used for drag-and-drop drops (the store owns the
*     real re-spacing, this only picks a float `order` for the drop point);
*   - due-date state, relative time formatting, the item form <-> patch diff
*     and the event-line summary shown in the detail drawer.
*
* `ORDER_STEP` / `DEFAULT_COLUMNS` / `DEFAULT_STATE_LABELS` /
* `DEFAULT_BOARD_LISTS` mirror `kanban/model.ts` (that module imports
* `node:os`, so the browser bundle can not import it); `ui.test.ts` keeps the
* two in sync.
*
* An item has NO `status`: its state is nothing but one of its `state::*`
* labels, and the board renders label-backed lists (`Open + label lists +
* Closed`).
*/
/** Contribution id of the `main` view (replaces the session window); `sidebar.actions` toggles it. */
const KANBAN_PANEL_ID = "pi-panel.kanban";
/** Must match `ORDER_STEP` in `kanban/model.ts`. */
const ORDER_STEP = 1048576;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Must match `defaultColumns()` in `kanban/model.ts`. @deprecated since the
* board renders lists; kept for legacy `columns` payloads and their tests. */
const DEFAULT_COLUMNS = [
	{
		id: "doing",
		name: "Doing",
		canonical: "doing",
		done: false
	},
	{
		id: "todo",
		name: "Todo",
		canonical: "todo",
		done: false
	},
	{
		id: "planning",
		name: "Planning",
		canonical: "planning",
		done: false
	},
	{
		id: "idea",
		name: "Idea",
		canonical: "idea",
		done: false
	},
	{
		id: "done",
		name: "Done",
		canonical: "done",
		done: true
	}
];
const STATE_SCOPE = "state";
/** The two implicit lists that are not backed by a label. */
const OPEN_LIST_ID = "open";
const CLOSED_LIST_ID = "closed";
const OPEN_LIST = {
	id: OPEN_LIST_ID,
	kind: "open",
	name: "Open"
};
const CLOSED_LIST = {
	id: CLOSED_LIST_ID,
	kind: "closed",
	name: "Closed"
};
/** The default List Options: Open shown, Closed hidden (GitLab's defaults). */
const DEFAULT_LIST_OPTIONS = {
	showOpenList: true,
	showClosedList: false
};
/** The List Options a board payload carries (`board.listOptions`, else the
* top-level mirror the `board` RPC also sends). */
function listOptionsOf(payload) {
	return payload?.board?.listOptions ?? payload?.listOptions ?? { ...DEFAULT_LIST_OPTIONS };
}
function labelScope(label) {
	const value = typeof label === "string" ? label.trim() : "";
	const at = value.indexOf("::");
	if (at < 0) return void 0;
	const scope = value.slice(0, at).trim();
	const name = value.slice(at + 2).trim();
	if (scope.length === 0 || name.length === 0) return void 0;
	return scope;
}
/** `"state::doing"` → `"doing"`; an unscoped label is returned as is. */
function labelName(label) {
	const value = typeof label === "string" ? label.trim() : "";
	const at = value.indexOf("::");
	if (at < 0) return value;
	const scope = value.slice(0, at).trim();
	const name = value.slice(at + 2).trim();
	return scope.length === 0 || name.length === 0 ? value : name;
}
function isScopedLabel(label) {
	return labelScope(label) !== void 0;
}
function isStateLabel(label) {
	return labelScope(label)?.toLowerCase() === STATE_SCOPE;
}
/** `scope::name`, both lowercased (mirrors `canonicalScopeParts` in `kanban/model.ts`). */
function canonicalScopeParts(scope, name) {
	return `${scope.toLowerCase()}::${name.toLowerCase()}`;
}
/**
* Canonical spelling of a scoped label string: `state::Doing` → `state::doing`,
* `Priority::High` → `priority::high`. An unscoped (or empty) label is returned
* trimmed and otherwise untouched. Mirrors `canonicalScopedLabel` in
* `kanban/model.ts`.
*/
function canonicalScopedLabel(label) {
	const value = (typeof label === "string" ? label : "").trim();
	const scope = labelScope(value);
	if (scope === void 0) return value;
	return canonicalScopeParts(scope, labelName(value));
}
/**
* Add `next` and drop every other label of the same scope (scoped labels are
* mutually exclusive; the scope is compared case-insensitively). A scoped label
* is stored in its canonical lowercase form (`state::Doing` → `state::doing`,
* `Priority::High` → `priority::high`). Idempotent: the same call twice yields
* the same list. An unscoped `next` is simply appended when missing. Mirrors
* `withScopedLabel` in `kanban/model.ts`.
*/
function withScopedLabel(labels, next) {
	const raw = typeof next === "string" ? next.trim() : "";
	if (raw.length === 0) return [...labels];
	const scope = labelScope(raw);
	if (scope === void 0) return labels.includes(raw) ? [...labels] : [...labels, raw];
	const wanted = scope.toLowerCase();
	const value = canonicalScopedLabel(raw);
	const out = [];
	let placed = false;
	for (const label of labels) {
		if (labelScope(label)?.toLowerCase() !== wanted) {
			out.push(label);
			continue;
		}
		if (!placed) {
			out.push(value);
			placed = true;
		}
	}
	if (!placed) out.push(value);
	return out;
}
/**
* Does `wanted` select these labels? Either the full label is present, or
* `wanted` is the short name of one of them — `doing` matches `state::doing`,
* `high` matches `priority::high` (compared case-insensitively). Mirrors
* `labelMatches` in `kanban/model.ts`.
*/
function labelMatches(labels, wanted) {
	const value = (typeof wanted === "string" ? wanted : "").trim();
	if (value.length === 0) return false;
	const needle = value.toLowerCase();
	for (const label of labels ?? []) {
		const entry = typeof label === "string" ? label.trim() : "";
		if (entry.length === 0) continue;
		if (entry === value) return true;
		if (entry.toLowerCase() === needle) return true;
		if (labelName(entry).toLowerCase() === needle) return true;
	}
	return false;
}
/**
* List id for a label: `state::doing` → `state-doing`, `priority::high` →
* `priority-high`. `open`/`closed` are reserved and a collision appends `-2`,
* `-3`, … Mirrors `listIdForLabel` in `kanban/model.ts`.
*/
function listIdForLabel(label, taken) {
	const slug = (typeof label === "string" ? label : "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/g, "");
	const base = slug.length > 0 ? slug : "list";
	const used = /* @__PURE__ */ new Set([OPEN_LIST_ID, CLOSED_LIST_ID]);
	for (const id of taken ?? []) used.add(id);
	if (!used.has(base)) return base;
	for (let suffix = 2; suffix < 1e3; suffix += 1) {
		const candidate = `${base.slice(0, Math.max(1, 40 - String(suffix).length - 1)).replace(/-+$/g, "")}-${suffix}`;
		if (!used.has(candidate)) return candidate;
	}
	return `${base.slice(0, 24)}-${Date.now().toString(36)}`;
}
/** Display name of a list: the label's short name capitalised, `Open` / `Closed`. */
function listName(list) {
	if (list.kind === "open") return "Open";
	if (list.kind === "closed") return "Closed";
	const name = labelName(list.label ?? "");
	if (name.length === 0) return "List";
	return name.charAt(0).toUpperCase() + name.slice(1);
}
/**
* Resolve one list by id (`state-doing`), label (`state::doing`) or short label
* name (`doing`). `open`/`closed` always resolve, whether or not the board shows
* them. Mirrors `listForId` in `kanban/model.ts` (no state aliases: `planning`
* is just an unknown list).
*/
function listForId(lists, id) {
	const wanted = typeof id === "string" ? id.trim() : "";
	if (wanted.length === 0) return void 0;
	const candidates = [
		{ ...OPEN_LIST },
		...(lists ?? []).filter((list) => list.kind === "label").map((list) => ({
			...list,
			name: list.name ?? listName(list)
		})),
		{ ...CLOSED_LIST }
	];
	const needle = wanted.toLowerCase();
	for (const list of candidates) {
		if (list.id === wanted || list.id.toLowerCase() === needle) return list;
		if (list.kind !== "label" || list.label === void 0) continue;
		if (list.label === wanted || list.label.toLowerCase() === needle) return list;
		if (labelName(list.label).toLowerCase() === needle) return list;
	}
}
/** The label lists of a project's board (empty for an unknown project). */
function projectBoardLists(project) {
	return (project?.board?.lists ?? []).filter((list) => list.kind === "label").map((list) => ({
		...list,
		name: list.name ?? listName(list)
	}));
}
/**
* Whether an item belongs in a list: Open = every non-archived item, Closed =
* every archived item, a label list = the items carrying that label (compared
* case-insensitively, so a hand-written `state::Done` still lands in the
* `state::done` list). An item can be in several lists at once. Mirrors
* `itemInList` in `kanban/model.ts` (there is no derived state any more).
*/
function itemInList(item, list) {
	if (list.kind === "open") return item.archived !== true;
	if (list.kind === "closed") return item.archived === true;
	const label = (list.label ?? "").trim();
	if (label.length === 0) return false;
	const needle = label.toLowerCase();
	return (item.labels ?? []).some((entry) => typeof entry === "string" && entry.trim().toLowerCase() === needle);
}
/** The labels an item has after being moved into `target`: a label list applies
* its label (same-scope exclusivity), Open/Closed leave the labels alone. */
function listMoveLabels(labels, target) {
	if (target.kind !== "label") return [...labels];
	return withScopedLabel(labels, target.label ?? "");
}
/** The label lists of a rendered board / board payload, in board order. */
function labelListsOf(lists) {
	return (lists ?? []).filter((list) => list.kind === "label" && (list.label ?? "").trim().length > 0).map((list) => ({
		...list,
		name: list.name ?? listName(list)
	}));
}
/** The `patch.board.lists` of these lists: the label lists, patch-ready. */
function boardListPatch(lists) {
	return labelListsOf(lists).map((list) => ({
		id: list.id,
		kind: "label",
		label: list.label
	}));
}
/** Add a label list for `label` at the end (`null`: empty label or already a list). */
function addLabelList(lists, label) {
	const value = (typeof label === "string" ? label : "").trim();
	if (value.length === 0) return null;
	const current = labelListsOf(lists);
	const needle = value.toLowerCase();
	if (current.some((list) => (list.label ?? "").trim().toLowerCase() === needle)) return null;
	const id = listIdForLabel(value, current.map((list) => list.id));
	return [...current, {
		id,
		kind: "label",
		label: value,
		name: listName({
			kind: "label",
			label: value
		})
	}];
}
/** Remove the label list `id` (`null`: not a label list — items keep their labels). */
function removeLabelList(lists, id) {
	const current = labelListsOf(lists);
	if (!current.some((list) => list.id === id)) return null;
	return current.filter((list) => list.id !== id);
}
/** Move the label list `id` to `index` among the label lists (`null`: unknown list or no move). */
function moveLabelList(lists, id, index) {
	const current = labelListsOf(lists);
	const from = current.findIndex((list) => list.id === id);
	if (from < 0) return null;
	const requested = Number.isFinite(index) ? Math.floor(index) : from;
	const to = Math.max(0, Math.min(current.length - 1, requested));
	if (to === from) return null;
	const out = [...current];
	const [entry] = out.splice(from, 1);
	out.splice(to, 0, entry);
	return out;
}
/**
* Where a dragged list column lands among the LABEL lists: the number of label
* columns (the dragged one excluded) whose x midpoint is left of the pointer.
* Open and Closed are pinned by `visibleLists`, so this count is exactly the
* index in the label-list config the patch writes.
*/
function columnDropIndex(columns, draggedId, x) {
	let index = 0;
	for (const column of columns) {
		if (column.id === draggedId) continue;
		if (column.kind !== "label") continue;
		if (column.mid < x) index += 1;
	}
	return index;
}
/** Ascending `order`, item number breaking ties — mirrors `compareItems` in model.ts. */
function compareOrder(a, b) {
	if (a.order !== b.order) return a.order < b.order ? -1 : 1;
	return a.number - b.number;
}
function sortByOrder(items) {
	return [...items].sort(compareOrder);
}
/**
* The float `order` for dropping a card at `index` between `items` (already
* sorted, WITHOUT the dragged card). Same convention as the store's
* `tailOrder`: one ORDER_STEP past the last entry; before the first entry one
* step below it; between two neighbours their midpoint. The store re-spaces a
* column when two neighbours end up closer than its minimum gap.
*/
function insertionOrder(items, index) {
	if (items.length === 0) return ORDER_STEP;
	const requested = Number.isFinite(index) ? Math.floor(index) : items.length;
	const at = Math.max(0, Math.min(items.length, requested));
	if (at <= 0) return items[0].order - ORDER_STEP;
	if (at >= items.length) return items[items.length - 1].order + ORDER_STEP;
	return (items[at - 1].order + items[at].order) / 2;
}
function sameLabelSet(a, b) {
	return a.length === b.length && a.every((entry) => b.includes(entry));
}
/**
* Turn a drop onto a board LIST into the `move` call to send: the list decides
* the labels (a state list replaces the state label of its scope and reopens a
* closed item) or the archive state (Open reopens, Closed closes), and the
* drop index picks the float `order` inside the target list.
*
* Project view: a real insertion — the order is computed from the target
* column's cards without the dragged one, so intra-list drops work.
* Global view: cards of several boards share a column, so their `order` values
* are unrelated; a drop only changes the list and the item goes to the tail of
* its own project's list (`order` omitted).
*/
function planListMove(args) {
	const target = args.targetList;
	if (target.kind === "label" && (target.label ?? "").trim().length === 0) return {
		ok: false,
		error: "the target list names no label"
	};
	const currentLabels = [...args.item.labels ?? []];
	const nextLabels = listMoveLabels(currentLabels, target);
	const labelsChanged = !sameLabelSet(nextLabels, currentLabels);
	const isArchived = args.item.archived === true;
	const stateList = target.kind === "label" && isStateLabel(target.label ?? "");
	const wantArchived = target.kind === "closed" ? true : (target.kind === "open" || stateList) && isArchived ? false : void 0;
	const archivedChanged = wantArchived !== void 0 && wantArchived !== isArchived;
	const order = args.scope === "all" ? void 0 : insertionOrder(sortByOrder(args.columnItems.filter((entry) => !(entry.project === args.item.project && entry.number === args.item.number))), args.index);
	const orderChanged = order !== void 0 && order !== args.item.order;
	if (!labelsChanged && !archivedChanged && !orderChanged) return {
		ok: true,
		...order === void 0 ? {} : { order },
		noop: true
	};
	const plan = {
		ok: true,
		noop: false
	};
	if (labelsChanged) plan.labels = nextLabels;
	if (archivedChanged) plan.archived = wantArchived;
	if (order !== void 0) plan.order = order;
	return plan;
}
/** What moving an item onto `targetListId` changes, or null when that list is unknown. */
function listDropPlan(lists, targetListId, item) {
	const target = listForId(lists, targetListId);
	if (target === void 0) return null;
	const currentLabels = [...item.labels ?? []];
	const nextLabels = listMoveLabels(currentLabels, target);
	const labelsChanged = !sameLabelSet(nextLabels, currentLabels);
	const isArchived = item.archived === true;
	const stateList = target.kind === "label" && isStateLabel(target.label ?? "");
	const wantArchived = target.kind === "closed" ? true : (target.kind === "open" || stateList) && isArchived ? false : void 0;
	const archivedChanged = wantArchived !== void 0 && wantArchived !== isArchived;
	if (!labelsChanged && !archivedChanged) return { noop: true };
	return {
		...labelsChanged ? { labels: nextLabels } : {},
		...archivedChanged ? { archived: wantArchived } : {},
		noop: false
	};
}
/**
* Where the drag insertion line goes inside a column's rendered cards: the
* index of the card the line is drawn *before*, or `keys.length` to append at
* the tail. `null` when the column is not the drop target.
* `dropIndex` counts the cards WITHOUT the dragged one (that is what
* `resolveDropTarget` measures), while the line is rendered into the list that
* still contains the dragged card — hence the skip.
*/
function dropLineIndex(input) {
	if (!input.isTarget) return null;
	const target = Math.max(0, Math.trunc(Number.isFinite(input.dropIndex) ? input.dropIndex : 0));
	let seen = 0;
	for (let index = 0; index < input.keys.length; index += 1) {
		if (input.keys[index] === input.draggedKey) continue;
		if (seen === target) return index;
		seen += 1;
	}
	return input.keys.length;
}
/** Find one item in a board view (any column), or null. */
function findItemInBoard(board, project, number) {
	if (!board) return null;
	for (const column of board.columns) for (const item of column.items) if (item.number === number && item.project === project) return item;
	return null;
}
function itemKeyOf(project, number) {
	return `${project}#${number}`;
}
/**
* Must match `slugifyProjectId` in `kanban/model.ts` (that module imports
* `node:os`, so the browser bundle can not import it): the store slugifies an
* explicit project id, so the dialog can show what will actually be saved.
*/
function slugifyProjectId(value) {
	const slug = value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "");
	return slug.length > 0 ? slug : "project";
}
const PROJECTS_TEXT_HINT = "one per line";
const PROJECTS_COLUMNS_HINT = "id | Name | canonical | done — one column per line";
function textLines(text) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.length === 0 || seen.has(line)) continue;
		seen.add(line);
		out.push(line);
	}
	return out;
}
function reposToText(repos) {
	return repos.map((repo) => repo.remote ?? repo.path ?? "").filter((value) => value.length > 0).join("\n");
}
/**
* One repo per line. The textarea only shows `remote ?? path`, so when the
* original list is given, a line that still matches it keeps its whole
* `{ remote, path, branch }` object: editing one entry never drops the fields
* the dialog does not display. A new or edited line stays plain text (the store
* normalises it).
*/
function reposFromText(text, base) {
	const byLine = /* @__PURE__ */ new Map();
	for (const repo of base ?? []) {
		const line = (repo.remote ?? repo.path ?? "").trim();
		if (line.length > 0 && !byLine.has(line)) byLine.set(line, repo);
	}
	return textLines(text).map((line) => byLine.get(line) ?? line);
}
function pathsToText(paths) {
	return paths.join("\n");
}
function pathsFromText(text) {
	return textLines(text);
}
function columnsToText(columns) {
	return columns.map((column) => [
		column.id,
		column.name,
		column.canonical,
		column.done ? "done" : "open"
	].join(" | ")).join("\n");
}
/**
* Parse `id | Name | canonical | done` lines (name/canonical default to the id,
* `done` defaults to `canonical === "done"`); blank lines and duplicate ids are
* dropped, and an empty list means "the defaults".
*/
function columnsFromText(text) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		const parts = trimmed.split("|").map((part) => part.trim());
		const id = parts[0] ?? "";
		if (id.length === 0 || seen.has(id)) continue;
		seen.add(id);
		const name = parts[1] !== void 0 && parts[1].length > 0 ? parts[1] : id;
		const canonical = parts[2] !== void 0 && parts[2].length > 0 ? parts[2] : id;
		const flag = (parts[3] ?? "").toLowerCase();
		const done = flag.length === 0 ? canonical === "done" : flag === "done" || flag === "true" || flag === "yes" || flag === "1" || flag === "x";
		out.push({
			id,
			name,
			canonical,
			done
		});
	}
	return out;
}
function projectFormFromProject(project) {
	return {
		id: project?.id ?? "",
		name: project?.name ?? "",
		description: project?.description ?? "",
		repos: reposToText(project?.repos ?? []),
		paths: pathsToText(project?.paths ?? []),
		columns: columnsToText(project?.columns ?? [])
	};
}
/**
* Only the fields that actually differ — a save never stomps a concurrent edit.
* `baseRepos` is the project's current `repos` list: it lets an untouched repo
* line keep the `path`/`branch` the textarea does not show.
*/
function projectPatchFromForm(base, values, baseRepos) {
	const patch = {};
	if (values.name.trim() !== base.name.trim()) patch.name = values.name.trim();
	if (values.description.trim() !== base.description.trim()) {
		const text = values.description.trim();
		patch.description = text.length > 0 ? text : null;
	}
	const repoLines = reposFromText(values.repos);
	if (JSON.stringify(repoLines) !== JSON.stringify(reposFromText(base.repos))) patch.repos = reposFromText(values.repos, baseRepos);
	const paths = pathsFromText(values.paths);
	if (JSON.stringify(paths) !== JSON.stringify(pathsFromText(base.paths))) patch.paths = paths;
	const columns = columnsFromText(values.columns);
	if (JSON.stringify(columns) !== JSON.stringify(columnsFromText(base.columns))) patch.columns = columns;
	return patch;
}
function projectFormDirty(base, values) {
	return Object.keys(projectPatchFromForm(base, values)).length > 0;
}
/**
* Inline validation before the project form is sent (null = valid). The id is
* NOT restricted to a slug: the store slugifies whatever it is given
* (`"My Project"` → `my-project`), exactly like the tool, the CLI and the RPC —
* the dialog shows the slug the id will be saved under (`projectslugPreview`).
*/
function validateProjectForm(values, opts) {
	if (values.name.trim().length === 0) return "name is required";
	opts.isNew;
	return null;
}
/** The id a new project's explicit id will be stored under (`""` = none typed). */
function projectIdPreview(id) {
	const trimmed = id.trim();
	return trimmed.length === 0 ? "" : slugifyProjectId(trimmed);
}
/** Local calendar day of a timestamp as `YYYY-MM-DD`. */
function isoDay(ts) {
	const date = new Date(ts);
	const pad = (value) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** How a `dueDate` reads today: overdue, due today, due within two days, open. */
function dueState(dueDate, now = Date.now()) {
	if (typeof dueDate !== "string" || !ISO_DATE.test(dueDate)) return "none";
	const today = isoDay(now);
	if (dueDate < today) return "overdue";
	if (dueDate === today) return "today";
	if (dueDate <= isoDay(now + 1728e5)) return "soon";
	return "open";
}
/** Compact "how long ago": `just now`, `5m ago`, `3h ago`, `2d ago`, else the day. */
function formatAgo(ts, now = Date.now()) {
	if (!Number.isFinite(ts) || ts <= 0) return "";
	const diff = now - ts;
	if (diff < 45e3) return "just now";
	const minutes = Math.max(1, Math.round(diff / 6e4));
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.round(hours / 24);
	if (days < 30) return `${days}d ago`;
	return isoDay(ts);
}
function formFromItem(item) {
	return {
		title: item.title,
		description: item.description ?? "",
		weight: item.weight === void 0 ? "" : String(item.weight),
		startDate: item.startDate ?? "",
		dueDate: item.dueDate ?? "",
		assignees: [...item.assignees],
		labels: [...item.labels],
		parent: item.parent === void 0 ? "" : String(item.parent)
	};
}
/** Only the fields that actually differ — an edit never stomps a concurrent one. */
function patchFromForm(base, values) {
	const patch = {};
	if (values.title.trim() !== base.title.trim()) patch.title = values.title.trim();
	if (values.description !== base.description) patch.description = values.description;
	if (values.weight.trim() !== base.weight.trim()) {
		const raw = values.weight.trim();
		patch.weight = raw.length === 0 ? null : Number(raw);
	}
	if (values.startDate !== base.startDate) patch.startDate = values.startDate.length === 0 ? null : values.startDate;
	if (values.dueDate !== base.dueDate) patch.dueDate = values.dueDate.length === 0 ? null : values.dueDate;
	return patch;
}
function formDirty(base, values) {
	return Object.keys(patchFromForm(base, values)).length > 0;
}
/** Inline validation before the form is sent (null = valid). */
function validateForm(values) {
	if (values.title.trim().length === 0) return "title is required";
	const weight = values.weight.trim();
	if (weight.length > 0 && !Number.isFinite(Number(weight))) return "weight must be a number";
	if (values.startDate.length > 0 && !ISO_DATE.test(values.startDate)) return "start date must be YYYY-MM-DD";
	if (values.dueDate.length > 0 && !ISO_DATE.test(values.dueDate)) return "due date must be YYYY-MM-DD";
	return null;
}
const VALUE_MAX_CHARS = 28;
function describeValue(value) {
	if (value === null || value === void 0) return "—";
	if (typeof value === "string") {
		const text = value.replace(/\s+/g, " ").trim();
		if (text.length === 0) return "empty";
		return text.length > VALUE_MAX_CHARS ? `${text.slice(0, 27)}…` : text;
	}
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (Array.isArray(value)) {
		const text = value.map((entry) => typeof entry === "string" || typeof entry === "number" ? String(entry) : JSON.stringify(entry)).join(", ");
		if (text.length === 0) return "—";
		return text.length > VALUE_MAX_CHARS ? `${text.slice(0, 27)}…` : text;
	}
	return "{…}";
}
/**
* One history line: `move · labels: — → state::doing`. A `status` row of an old
* event (from before the label model) is dropped: the item has no status any
* more, so the line keeps only the fields that still exist.
*/
function eventSummary(event) {
	const entries = Object.entries(event.patch ?? {}).filter(([field]) => field !== "status");
	if (entries.length === 0) return event.op;
	const parts = entries.map(([field, change]) => {
		const before = Array.isArray(change) ? change[0] : void 0;
		const after = Array.isArray(change) ? change[1] : void 0;
		return `${field}: ${describeValue(before)} → ${describeValue(after)}`;
	});
	return `${event.op} · ${parts.join(", ")}`;
}
/** Hash ring for columns that name no canonical column. */
const COLUMN_TONES = [
	"blue",
	"purple",
	"amber",
	"accent",
	"dim"
];
/** Hash ring for labels (`dim` is reserved for a blank label). */
const LABEL_TONES = [
	"accent",
	"blue",
	"amber",
	"purple",
	"red"
];
/** The five default columns (+ `blocked`) keyed by canonical group / id. */
const CANONICAL_TONE = {
	doing: "amber",
	todo: "blue",
	planning: "purple",
	idea: "dim",
	done: "accent",
	blocked: "red"
};
/** The four built-in state labels keep the board's state colours (`state::idea` is
* the old planning/idea slot, so it reads purple like the planning column did). */
const STATE_TONE = {
	todo: "blue",
	doing: "amber",
	planning: "purple",
	idea: "purple",
	done: "accent",
	blocked: "red"
};
/** FNV-1a 32-bit: stable across runs/platforms (no locale, no `Math.random`). */
function hash32(value) {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return hash >>> 0;
}
/**
* The dot tone of a board column: `canonical` wins (so a renamed Todo keeps
* the todo blue), an unknown bucket is always red, and any other custom column
* gets a stable hash pick.
*/
function columnTone(column) {
	if (column.id === "unknown" || column.canonical === "unknown") return "red";
	const byCanonical = CANONICAL_TONE[column.canonical ?? ""] ?? CANONICAL_TONE[column.id];
	if (byCanonical !== void 0) return byCanonical;
	return COLUMN_TONES[hash32(column.id) % COLUMN_TONES.length];
}
/** The dot tone of a label chip; the string is trimmed and lowercased first. A
* `state::*` label takes its state colour (so a state chip matches its list dot). */
function labelTone(label) {
	const key = label.trim().toLowerCase();
	if (key.length === 0) return "dim";
	if (isStateLabel(key)) {
		const tone = STATE_TONE[labelName(key)];
		if (tone !== void 0) return tone;
	}
	return LABEL_TONES[hash32(key) % LABEL_TONES.length];
}
/**
* The dot tone of a board list: Open is blue, Closed is dim, a `state::*` list
* takes its state colour and any other label list hashes like a label. Also
* accepts a legacy `{id, canonical}` column shape.
*/
function listTone(list) {
	if (list.kind === "open") return "blue";
	if (list.kind === "closed") return "dim";
	if (list.kind === "label") return labelTone(list.label ?? "");
	return columnTone({
		id: list.id ?? "",
		...list.canonical === void 0 ? {} : { canonical: list.canonical }
	});
}
/** Viewport breakpoints of the board media queries (px). */
const BOARD_BREAKPOINTS = {
	wide: 1200,
	mid: 900,
	narrow: 640
};
/** Column width per breakpoint (px); below `narrow` the CSS uses `min(82vw, 320px)`. */
const COLUMN_WIDTH_PX = {
	wide: 288,
	mid: 264,
	narrow: 240,
	mobileMax: 320,
	mobileVw: .82
};
/** Rendered column width at `viewportWidth` (mirrors the `.pi-kanban` media queries). */
function columnWidthPx(viewportWidth) {
	const width = Number.isFinite(viewportWidth) ? viewportWidth : BOARD_BREAKPOINTS.wide;
	if (width >= BOARD_BREAKPOINTS.wide) return COLUMN_WIDTH_PX.wide;
	if (width >= BOARD_BREAKPOINTS.mid) return COLUMN_WIDTH_PX.mid;
	if (width >= BOARD_BREAKPOINTS.narrow) return COLUMN_WIDTH_PX.narrow;
	return Math.min(Math.round(width * COLUMN_WIDTH_PX.mobileVw), COLUMN_WIDTH_PX.mobileMax);
}
const EMPTY_FILTERS = {
	q: "",
	assignee: "",
	label: ""
};
/** The search box text as it goes into the query: trimmed and capped. */
function normalizeQuery(search, max = 200) {
	const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 200;
	return search.trim().slice(0, limit);
}
/** How many of the three filters are active (0..3). */
function activeFilterCount(filters) {
	let count = 0;
	if (filters.q.trim().length > 0) count += 1;
	if (filters.assignee.trim().length > 0) count += 1;
	if (filters.label.trim().length > 0) count += 1;
	return count;
}
function hasActiveFilters(filters) {
	return activeFilterCount(filters) > 0;
}
/**
* Items rendered on a board view (the toolbar item count). A board renders
* lists, and an item sits in the Open list AND in its `state::*` list at the
* same time (GitLab behaviour), so the cards are de-duplicated by `project#number`.
*/
function boardItemCount(board) {
	const seen = /* @__PURE__ */ new Set();
	for (const column of board.columns) for (const item of column.items) seen.add(typeof item.project === "string" && typeof item.number === "number" ? itemKeyOf(item.project, item.number) : item.id);
	return seen.size;
}
/**
* Items hidden because they are closed (archived), counted across the columns
* the payload carries. The project view keeps every declared list, so this
* is the real number there; the global overview drops empty columns, so a
* board whose items are *all* closed reports 0 here.
*/
function closedCountOf(board) {
	return board.columns.reduce((total, column) => total + (column.closed ?? 0), 0);
}
/**
* Which empty state a board payload calls for.
*
* The two payload shapes behave differently: a project board keeps every
* declared column even when all of them are empty, while the global overview
* drops empty columns. So "nothing matched the filters" is
* `columns.length === 0 || every column empty`, and it must be checked before
* "no items yet" but after "no projects" / "unknown project". A project board
* with declared columns and no items at all keeps rendering its (empty)
* columns, so the column `+` buttons stay reachable.
*
* `all-closed` comes before "no items yet": when every item that would show is
* just closed, "No items yet" would be a lie — the payload counts them
* (`columns[].closed`, computed among the items matching the other filters), so
* the board can say so and offer to show the Closed list.
*/
function emptyStateOf(payload, filters = EMPTY_FILTERS) {
	const columns = payload.board.columns;
	if (columns.some((column) => column.items.length > 0)) return null;
	if (payload.project !== null && !payload.projects.some((project) => project.id === payload.project)) return "unknown-project";
	if (payload.projects.length === 0 && columns.length === 0) return "no-projects";
	if (closedCountOf(payload.board) > 0) return "all-closed";
	if (hasActiveFilters(filters)) return "no-matches";
	if (columns.length === 0) return "no-items";
	return null;
}
/** `agent:worker` → `worker`: the kind prefix is noise in a chip or avatar. */
function shortActor(id) {
	const trimmed = id.trim();
	return trimmed.startsWith("agent:") || trimmed.startsWith("human:") ? trimmed.slice(trimmed.indexOf(":") + 1) : trimmed;
}
/** One-character avatar initial for an actor id or a display name. */
function avatarInitial(idOrName) {
	const first = [...shortActor(idOrName)][0];
	return first === void 0 ? "?" : first.toUpperCase();
}
/**
* How many child items are finished. An item has no `status`: it counts as done
* when its labels carry the label of a DONE list of the board (`boardColumns[].done`
* — the Closed list and `state::done`), so a renamed done column (`shipped` with
* the `state::done` label) keeps working. Without a labelled done column the
* built-in `state::done` label decides.
*/
function childProgress(childItems, columns = DEFAULT_COLUMNS) {
	const doneLabels = [];
	for (const column of columns) {
		if (column.done !== true) continue;
		const label = (column.label ?? "").trim();
		if (label.length > 0) doneLabels.push(label);
	}
	if (doneLabels.length === 0) doneLabels.push("state::done");
	let finished = 0;
	for (const child of childItems) if (doneLabels.some((label) => labelMatches(child.labels ?? [], label))) finished += 1;
	return {
		done: finished,
		total: childItems.length
	};
}
/** The property rail is a permanent column on wide screens and collapsed on narrow ones. */
function drawerRailOpen(viewportWidth) {
	if (!Number.isFinite(viewportWidth)) return true;
	return viewportWidth > 820;
}
/** Absolute local time, `YYYY-MM-DD HH:mm` (tooltips and the drawer footer). */
function isoDateTime(ts) {
	if (!Number.isFinite(ts) || ts <= 0) return "";
	const date = new Date(ts);
	const pad = (value) => String(value).padStart(2, "0");
	return `${isoDay(ts)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
/** Local midnight of a `YYYY-MM-DD` day, or null when the string is not a day. */
function dayStart(day) {
	if (!ISO_DATE.test(day)) return null;
	const [year, month, date] = day.split("-").map((part) => Number.parseInt(part, 10));
	if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(date)) return null;
	return new Date(year, month - 1, date).getTime();
}
/**
* How a due date reads in the drawer's property rail: `2d overdue`, `today`,
* `in 2d`, the plain day, or an em dash when nothing is set.
*/
function dueLabel(dueDate, now = Date.now()) {
	const state = dueState(dueDate, now);
	if (state === "none") return "—";
	const day = dueDate;
	if (state === "open") return day;
	const due = dayStart(day);
	const today = dayStart(isoDay(now));
	if (due === null || today === null) return day;
	const days = Math.round((due - today) / 864e5);
	if (state === "today") return "today";
	if (state === "overdue") return `${Math.max(1, -days)}d overdue`;
	return `in ${Math.max(1, days)}d`;
}
/** Toggle one value in a multi-select (the assignee popover, plain labels). */
function toggleValue(list, value) {
	return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
}
/**
* Toggle one value in a LABEL multi-select: a scoped label (`state::doing`,
* `priority::high`) is mutually exclusive with the other labels of its scope, so
* picking `state::doing` drops `state::todo` (and picking it again removes it).
* Scope comparison and canonicalisation are `withScopedLabel`'s
* (`state::Doing` and `state::doing` are the same label, whatever the scope).
* An unscoped label needs no group toggling — same as `toggleValue`.
*/
function toggleScopedValue(list, value) {
	const raw = value.trim();
	if (labelScope(raw)?.toLowerCase() === void 0) return toggleValue(list, value);
	const canonical = canonicalScopedLabel(raw);
	const same = (a, b) => {
		const left = labelScope(a)?.toLowerCase();
		const right = labelScope(b)?.toLowerCase();
		if (left !== void 0 && right !== void 0) return left === right && labelName(a).toLowerCase() === labelName(b).toLowerCase();
		return a === b;
	};
	if (list.some((entry) => same(entry, canonical))) return list.filter((entry) => !same(entry, canonical));
	return withScopedLabel(list, canonical);
}
/** Lines past this are dropped: a description is never a novel. */
const MD_MAX_LINES = 2e3;
/**
* A link's label and `](href "title")` tail are capped so probing a `[` is O(1):
* a 200k description full of stray `[` (DESCRIPTION_MAX_CHARS) stays linear.
*/
const MD_LINK_TEXT_MAX = 512;
const MD_LINK_TAIL_MAX = 2048;
const MD_SPACE = /\s/;
const MD_FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)\s*$/;
const MD_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const MD_HR = /^\s{0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/;
const MD_QUOTE = /^\s{0,3}>\s?(.*)$/;
const MD_IMAGE = /^\s{0,3}!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/;
const MD_LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const MD_TASK = /^\[([ xX])\]\s+(.*)$/;
function isMdBlockStart(line) {
	return MD_FENCE.test(line) || MD_HEADING.test(line) || MD_HR.test(line) || MD_QUOTE.test(line) || MD_IMAGE.test(line) || MD_LIST.test(line);
}
function pushText(spans, text) {
	if (text.length === 0) return;
	const last = spans[spans.length - 1];
	if (last !== void 0 && last.kind === "text") last.text += text;
	else spans.push({
		kind: "text",
		text
	});
}
/** Index of the closing delimiter for an emphasis run, or -1. */
function findClose(text, marker, from) {
	let at = text.indexOf(marker, from);
	while (at !== -1) {
		if (marker[0] !== "_" || at + marker.length >= text.length || !/[A-Za-z0-9]/.test(text[at + marker.length])) return at;
		at = text.indexOf(marker, at + 1);
	}
	return -1;
}
/**
* Validates the `](href "title")` tail of an inline link, given the `]` and the
* `)` that closes it (both already located): `\s*([^)\s]+)(?:\s+"[^"]*")?\s*`.
* Returns the href, or null when the tail is not a link (the `[` stays text).
*/
function mdLinkHref(source, labelEnd, parenEnd) {
	let cursor = labelEnd + 2;
	while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	const urlStart = cursor;
	while (cursor < parenEnd && !MD_SPACE.test(source[cursor])) cursor += 1;
	if (cursor === urlStart) return null;
	const href = source.slice(urlStart, cursor);
	if (cursor === parenEnd) return href;
	while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	if (source.charCodeAt(cursor) === 34) {
		const quoteEnd = source.indexOf("\"", cursor + 1);
		if (quoteEnd === -1 || quoteEnd >= parenEnd) return null;
		cursor = quoteEnd + 1;
		while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	}
	return cursor === parenEnd ? href : null;
}
/**
* Inline markdown of one block: code spans, `**strong**`, `*em*`, `~~del~~`,
* `[text](url)`, bare http(s) links and hard line breaks. Anything that does
* not match stays literal text; unknown syntax degrades to text, never throws.
*
* Linear in the input: the scan never copies the remainder of the line and every
* lookahead is bounded or memoised, so a description made of 200k `[` parses in
* milliseconds instead of minutes.
*/
function parseMarkdownInline(source) {
	const spans = [];
	let text = "";
	const flush = () => {
		pushText(spans, text);
		text = "";
	};
	let nextLabel = -2;
	let nextParen = -2;
	const nextIndex = (target, from, cached) => {
		if (cached === -1) return -1;
		if (cached >= from) return cached;
		return source.indexOf(target, from);
	};
	let index = 0;
	while (index < source.length) {
		const char = source[index];
		if (char === "\n") {
			flush();
			spans.push({ kind: "br" });
			index += 1;
			continue;
		}
		if (char === "`") {
			const close = source.indexOf("`", index + 1);
			if (close > index + 1) {
				flush();
				spans.push({
					kind: "code",
					text: source.slice(index + 1, close)
				});
				index = close + 1;
				continue;
			}
		}
		const paired = [
			"**",
			"__",
			"~~",
			"*",
			"_"
		];
		let matched = false;
		if (char === "*" || char === "_" || char === "~") for (const marker of paired) {
			if (!source.startsWith(marker, index)) continue;
			if (marker.length === 1 && source.startsWith(`${marker}${marker}`, index)) continue;
			if (marker === "_" && index > 0 && /[A-Za-z0-9]/.test(source[index - 1])) continue;
			const close = findClose(source, marker, index + marker.length);
			if (close <= index + marker.length) continue;
			const inner = source.slice(index + marker.length, close);
			if (inner.trim().length === 0) continue;
			flush();
			const kind = marker.length === 2 ? marker === "~~" ? "del" : "strong" : "em";
			spans.push({
				kind,
				text: inner
			});
			index = close + marker.length;
			matched = true;
			break;
		}
		if (matched) continue;
		if (char === "[") {
			nextLabel = nextIndex("]", index + 1, nextLabel);
			if (nextLabel !== -1 && nextLabel - index <= MD_LINK_TEXT_MAX && source.charCodeAt(nextLabel + 1) === 40) {
				nextParen = nextIndex(")", nextLabel + 2, nextParen);
				if (nextParen !== -1 && nextParen - nextLabel <= MD_LINK_TAIL_MAX) {
					const href = mdLinkHref(source, nextLabel, nextParen);
					if (href !== null) {
						flush();
						spans.push({
							kind: "link",
							text: source.slice(index + 1, nextLabel),
							href
						});
						index = nextParen + 1;
						continue;
					}
				}
			}
		}
		const scheme = source.startsWith("https://", index) ? 8 : source.startsWith("http://", index) ? 7 : 0;
		if (scheme > 0 && (index === 0 || /[\s(]/.test(source[index - 1]))) {
			let end = index;
			while (end < source.length) {
				const next = source[end];
				if (MD_SPACE.test(next) || next === "<" || next === ">" || next === "(" || next === ")") break;
				end += 1;
			}
			if (end > index + scheme) {
				const url = source.slice(index, end).replace(/[.,;:]+$/, "");
				flush();
				spans.push({
					kind: "link",
					text: url,
					href: url
				});
				index += url.length;
				continue;
			}
		}
		text += char;
		index += 1;
	}
	flush();
	return spans;
}
/**
* Parse the supported markdown subset into block nodes. Blank-line separated
* paragraphs, `#` headings, fenced code, lists (nested by indent, `[ ]` tasks),
* block quotes, rules and standalone images. Never throws.
*/
function parseMarkdown(source) {
	if (typeof source !== "string" || source.length === 0) return [];
	const lines = source.replace(/\r\n?/g, "\n").split("\n").slice(0, MD_MAX_LINES);
	const blocks = [];
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (line.trim().length === 0) {
			index += 1;
			continue;
		}
		const fence = MD_FENCE.exec(line);
		if (fence !== null) {
			const marker = fence[1];
			const language = fence[2] ?? "";
			const body = [];
			index += 1;
			while (index < lines.length) {
				const closing = MD_FENCE.exec(lines[index]);
				if (closing !== null && closing[1][0] === marker[0] && closing[1].length >= marker.length) {
					index += 1;
					break;
				}
				body.push(lines[index]);
				index += 1;
			}
			blocks.push({
				kind: "code",
				lang: language,
				text: body.join("\n")
			});
			continue;
		}
		const heading = MD_HEADING.exec(line);
		if (heading !== null) {
			blocks.push({
				kind: "h",
				level: heading[1].length,
				spans: parseMarkdownInline(heading[2])
			});
			index += 1;
			continue;
		}
		if (MD_HR.test(line)) {
			blocks.push({ kind: "hr" });
			index += 1;
			continue;
		}
		const image = MD_IMAGE.exec(line);
		if (image !== null) {
			blocks.push({
				kind: "image",
				alt: image[1],
				src: image[2]
			});
			index += 1;
			continue;
		}
		if (MD_QUOTE.test(line)) {
			const quoted = [];
			while (index < lines.length) {
				const quote = MD_QUOTE.exec(lines[index]);
				if (quote === null) break;
				quoted.push(quote[1]);
				index += 1;
			}
			blocks.push({
				kind: "quote",
				spans: parseMarkdownInline(quoted.join("\n").trim())
			});
			continue;
		}
		const listMatch = MD_LIST.exec(line);
		if (listMatch !== null) {
			const ordered = /\d/.test(listMatch[2]);
			const start = ordered ? Number.parseInt(listMatch[2], 10) : 1;
			const items = [];
			while (index < lines.length) {
				const entry = MD_LIST.exec(lines[index]);
				if (entry === null) break;
				const depth = Math.min(2, Math.floor(entry[1].replace(/\t/g, "  ").length / 2));
				let body = entry[3];
				let task = null;
				const taskMatch = MD_TASK.exec(body);
				if (taskMatch !== null) {
					task = taskMatch[1].toLowerCase() === "x";
					body = taskMatch[2];
				}
				items.push({
					depth,
					task,
					spans: parseMarkdownInline(body)
				});
				index += 1;
			}
			blocks.push({
				kind: "list",
				ordered,
				start: Number.isFinite(start) ? start : 1,
				items
			});
			continue;
		}
		const paragraph = [line.trim()];
		index += 1;
		while (index < lines.length) {
			const next = lines[index];
			if (next.trim().length === 0 || isMdBlockStart(next)) break;
			paragraph.push(next.trim());
			index += 1;
		}
		blocks.push({
			kind: "p",
			spans: parseMarkdownInline(paragraph.join("\n"))
		});
	}
	return blocks;
}
/**
* Only `http`/`https`/`mailto` and relative targets survive. Control characters
* and whitespace are stripped first, so `java\nscript:` is still a scheme and
* gets refused; `data:`/`vbscript:` and friends are refused outright.
*/
function safeUrl(raw) {
	if (typeof raw !== "string") return null;
	const cleaned = raw.replace(/[\u0000-\u0020\u007f]/g, "");
	if (cleaned.length === 0) return null;
	const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(cleaned);
	if (scheme !== null) {
		const name = scheme[1].toLowerCase();
		return name === "http" || name === "https" || name === "mailto" ? cleaned : null;
	}
	return cleaned;
}
/** Column gap of the board (8px on a phone, 10px above 640px) — mirrors `.pi-kanban-board { gap }`. */
function boardGapPx(viewportWidth) {
	return (Number.isFinite(viewportWidth) ? viewportWidth : BOARD_BREAKPOINTS.wide) <= BOARD_BREAKPOINTS.narrow ? 8 : 10;
}
/** How far one column step travels horizontally at `viewportWidth` (column + gap). */
function columnStepPx(viewportWidth) {
	return columnWidthPx(viewportWidth) + boardGapPx(viewportWidth);
}
/** Clamp `value` into `[low, high]` (both inclusive); a non-finite value lands on `low`. */
function clampIndex(value, low, high) {
	if (!Number.isFinite(value)) return low;
	return Math.min(high, Math.max(low, value));
}
/**
* Which column the board is parked on for a given `scrollLeft` (rounded to the
* nearest column, clamped to the board). Used by the column tab strip to follow
* a swipe: 390px wide → a step is 320 + 8 = 328px, so scrollLeft 336 is column 1.
*/
function columnIndexFromScroll(args) {
	const count = Math.floor(args.columnCount);
	if (!Number.isFinite(count) || count <= 0) return 0;
	const step = columnStepPx(args.viewportWidth);
	if (!(step > 0)) return 0;
	return Math.round(clampIndex(args.scrollLeft / step, 0, count - 1));
}
/** The `scrollLeft` that parks the board on column `index` (= index × one column step). */
function columnScrollLeft(args) {
	const count = Math.floor(args.columnCount);
	if (!Number.isFinite(count) || count <= 0) return 0;
	const step = columnStepPx(args.viewportWidth);
	if (!(step > 0)) return 0;
	return clampIndex(args.index, 0, count - 1) * step;
}
/** The aria-live text for the column strip: `Doing — column 1 of 6`. */
function columnPositionLabel(index, columnCount, name) {
	const count = Math.floor(columnCount);
	if (!Number.isFinite(count) || count <= 0) return "";
	const position = Math.round(clampIndex(index, 0, count - 1)) + 1;
	const trimmed = (name ?? "").trim();
	return `${trimmed.length > 0 ? `${trimmed} — ` : ""}column ${position} of ${count}`;
}
/**
* The board list a card is "in" for the keyboard `h`/`l` move. An item can sit
* in several lists at once (Open + every label list it carries), so the current
* one is its `state::*` list, else the first label list it carries, else the
* first list that holds it (Open / Closed). Undefined when no list holds it.
*/
function currentListId(columns, item) {
	const lists = columns.filter((column) => column.id !== "unknown");
	const stateList = lists.find((column) => column.kind === "label" && isStateLabel(column.label ?? "") && itemInList(item, column));
	if (stateList !== void 0) return stateList.id;
	const labelList = lists.find((column) => column.kind === "label" && itemInList(item, column));
	if (labelList !== void 0) return labelList.id;
	return lists.find((column) => itemInList(item, column))?.id;
}
/**
* The lists the move sheet offers: the same order the board renders
* (`[Open] + label lists + [Closed]`). Open and Closed are always offered, even
* while the board does not show them as a column (that is the point of a move
* sheet: close a card from a board whose Closed list is hidden).
*/
function moveTargets(args) {
	const out = [];
	const counts = /* @__PURE__ */ new Map();
	for (const column of args.board?.columns ?? []) counts.set(column.id, column.items.length);
	const lists = [
		{ ...OPEN_LIST },
		...(args.lists ?? []).filter((list) => list.kind === "label").map((list) => ({
			...list,
			name: list.name ?? listName(list)
		})),
		{ ...CLOSED_LIST }
	];
	for (const list of lists) {
		const archived = args.item.archived === true;
		const current = itemInList(args.item, list) && !(archived && list.kind !== "closed");
		const empty = list.kind === "label" && (list.label ?? "").trim().length === 0;
		const count = counts.get(list.id);
		const target = {
			id: list.id,
			name: list.name,
			kind: list.kind,
			current,
			disabled: current || empty
		};
		if (list.label !== void 0) target.label = list.label;
		if (count !== void 0) target.count = count;
		out.push(target);
	}
	return out;
}
// pi-web/kanban/web.tsx
/**
* pi-panel.kanban — pi-web plugin browser facet (React 19, built to web.js).
*
* Registers two contributions:
*   `sidebar.actions` → a compact `Kanban` launcher button (toggles the main
*                       view through `host.view.toggle("pi-panel.kanban")`);
*   `main`            → the board as a pi-web **main view**: while active it
*                       replaces the whole session window (host header + chat
*                       + composer) instead of docking in a sidebar. Id
*                       `pi-panel.kanban`, so the host renders its own chrome
*                       (title + `Back to session`) and the button above opens
*                       exactly this view.
*
* Data comes from the plugin's own server facet: `board` / `item` RPCs plus the
* `board` SSE stream, which pushes a fresh payload whenever a watched board (or
* the project registry) changes on disk — an agent or the CLI writing an item
* shows up without a reload. Edits go through the RPCs and are applied to the
* local state from the response; a `conflict` is reported and the drawer
* reloads the item.
*
* Projects are LOGICAL projects a human maintains (create / edit / delete):
* the panel opens on `All projects` (the aggregated board) and a project is
* chosen explicitly from the selector — nothing is inferred from a session cwd.
*
* Only `react`, this directory's `./ui.ts` and the host-shared shadcn/ui + kit
* components are imported (the host provides React through its import map; the
* build helper externalizes it). `./web.css` is the plugin's Tailwind v4 sheet:
* the bundler compiles it with the host's Tailwind and inlines it as a string
* (see `pi-web/scripts/build-plugin-web.mjs`), so the board renders its own
* styles into `<style data-plugin-css="pi-panel.kanban">` and the host
* stylesheet is never touched.
*/
const SEARCH_DEBOUNCE_MS = 250;
/** How long without a pushed frame before the board is re-fetched over RPC. */
const STALE_AFTER_MS = 15e3;
const STALE_CHECK_MS = 8e3;
const AUTOSCROLL_EDGE_PX = 28;
const AUTOSCROLL_STEP_PX = 14;
/** how long a finger has to rest on a card before the move sheet opens */
const LONG_PRESS_MS = 450;
/** …and how far it may wander first (a swipe must scroll the board, not open a sheet) */
const LONG_PRESS_SLOP_PX = 8;
/** the media query that switches the board to its mobile layout */
const MOBILE_QUERY = "(max-width: 820px)";
/**
* Radix `Select.Item` refuses an empty value, so the "no filter" rows of the
* board view / assignee / label selects carry a sentinel that maps back to the
* empty string the board state uses (`selected === ""` = the global board).
*/
const SELECT_ALL_PROJECTS = "__all-projects__";
const SELECT_ANY = "__any__";
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** Narrow an SSE payload (or an RPC reply) to a board payload. */
function asBoardPayload(value) {
	if (!isRecord(value)) return null;
	if (value.ok === false) return null;
	if (value.scope !== "project" && value.scope !== "all") return null;
	const board = value.board;
	if (!isRecord(board) || !Array.isArray(board.columns)) return null;
	return value;
}
function errorText(error) {
	if (error instanceof Error) return error.message || error.name;
	if (typeof error === "string") return error;
	try {
		return String(error);
	} catch {
		return "unknown error";
	}
}
/** Comma / newline separated labels from a text field (trimmed, de-duplicated). */
function labelsFromText(text) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const raw of text.split(/[,\n]/)) {
		const label = raw.trim();
		if (label.length === 0 || seen.has(label)) continue;
		seen.add(label);
		out.push(label);
	}
	return out;
}
/**
* `listTone`/`labelTone`/`columnTone` (ui.ts) stay the pure model; the palette
* is Tailwind utilities over the host tokens. A tone therefore has exactly one
* dot colour and one text colour, in both themes, with no per-tone CSS rule:
* `--blue` / `--purple` are not bridged into the `@theme` palette, so they are
* read straight from the host (`bg-[var(--blue)]`, one token, no fallback).
*/
const TONE_DOT = {
	accent: "bg-primary",
	amber: "bg-warning",
	blue: "bg-[var(--blue)]",
	purple: "bg-[var(--purple)]",
	red: "bg-destructive",
	dim: "bg-faint"
};
const TONE_TEXT = {
	accent: "text-primary",
	amber: "text-warning",
	blue: "text-[var(--blue)]",
	purple: "text-[var(--purple)]",
	red: "text-destructive",
	dim: "text-muted-foreground"
};
/** The 8px tone dot of a column head / state select / state chip. */
function ToneDot({ tone, className = "" }) {
	return /* @__PURE__ */ jsx("i", {
		className: `size-2 shrink-0 rounded-full ${TONE_DOT[tone] ?? TONE_DOT.dim}${className.length > 0 ? ` ${className}` : ""}`,
		"aria-hidden": "true"
	});
}
/** The inline status/error strip above the board (and inside the dialogs). */
const NOTICE = "flex min-w-0 flex-none items-center gap-1.5 mx-3 mt-2 rounded-sm border border-destructive-border bg-destructive-soft px-[9px] py-[7px] text-[11.5px] text-foreground [overflow-wrap:anywhere]";
const NOTICE_INFO = "border-warning-border bg-warning-soft";
const NOTICE_ICON = "inline-flex flex-none text-destructive-foreground";
/** The drawer's inline editors and rail triggers (one look, one focus ring). */
const EDITABLE = "pi-kanban-editable flex w-full min-w-0 cursor-pointer items-center gap-1 -m-0.5 rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-left text-xs text-muted-foreground transition-colors duration-100 hover:border-border hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";
const EDITABLE_HINT = "pi-kanban-editable-hint inline-flex flex-none text-faint opacity-0 group-hover/editable:opacity-100 group-focus-visible/editable:opacity-100";
/** The single-line editor the drawer swaps in for an inline value. */
const INLINE_INPUT = "pi-kanban-inline-input h-[26px] w-full min-w-0 rounded-sm border border-primary-border bg-secondary px-1.5 text-xs text-foreground outline-none focus:shadow-[0_0_0_2px_var(--accent-soft)] max-[820px]:h-10 max-[820px]:text-base";
/** Drawer building blocks (one definition each, so every section reads the same). */
const SECTION_TITLE = "flex items-center gap-1.5 text-[10px] font-bold tracking-[0.06em] text-faint uppercase max-[820px]:text-[11px]";
const LIST_ROW = "flex min-w-0 items-center gap-1.5 rounded-sm border border-border bg-secondary px-2 py-1.5 text-[11.5px]";
const PROGRESS = "h-[3px] w-16 flex-none overflow-hidden rounded-full bg-[var(--bg-active)]";
const ROW = "flex min-w-0 flex-wrap items-center gap-1.5";
const RAIL = "pi-kanban-rail sticky top-0 flex min-w-0 flex-col gap-4 self-start px-3.5 pt-[22px] pb-6 text-xs max-[820px]:static max-[820px]:order-first max-[820px]:w-full max-[820px]:gap-0 max-[820px]:border-b max-[820px]:border-border max-[820px]:bg-background max-[820px]:p-0";
const RAIL_SUMMARY = "pi-kanban-rail-summary hidden min-h-11 w-full items-center justify-start gap-1.5 rounded-none border-0 bg-transparent px-3.5 py-2.5 text-left text-[11px] font-bold tracking-[0.06em] text-faint uppercase hover:bg-transparent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:flex";
const RAIL_BODY = "flex min-w-0 flex-col gap-4 max-[820px]:min-h-[44px] max-[820px]:gap-3.5 max-[820px]:px-3.5 max-[820px]:pt-1 max-[820px]:pb-3.5";
const RAIL_ROWS = "grid grid-cols-[54px_minmax(0,1fr)] items-center gap-x-1.5 gap-y-1 max-[820px]:grid-cols-[64px_minmax(0,1fr)]";
const RAIL_KEY = "text-[11.5px] text-faint max-[820px]:text-[12.5px]";
const RAIL_EDIT = "pi-kanban-rail-edit opacity-0 transition-[opacity,background-color,color] duration-100 group-focus-within/rail:opacity-100 group-hover/rail:opacity-100 focus-visible:opacity-100 hover:bg-accent hover:text-foreground max-[820px]:size-11 max-[820px]:opacity-100 [@media(hover:none)]:opacity-100";
const DETAILS_SUMMARY = "pi-kanban-details-summary w-full items-center justify-start gap-1.5 rounded-xs px-0 py-0 text-[10px] font-bold tracking-[0.06em] text-faint uppercase hover:bg-transparent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const CHIP_BTN = "pi-kanban-chip-btn inline-flex h-[22px] max-w-full items-center gap-1 truncate rounded-full border border-transparent bg-[var(--bg-active)] px-[7px] text-[11px] text-muted-foreground hover:border-input hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:h-[38px]";
const DRAWER_INPUT = "h-7 text-xs max-[820px]:h-10 max-[820px]:text-base";
/** The bottom sheet (filters, move) — same grip, head, rows and footer. */
const SHEET_SCRIM = "pi-kanban-sheet-scrim fixed inset-0 z-30 bg-[var(--kb-scrim)]";
const SHEET_GRIP = "mx-auto mt-2 mb-0.5 h-1 w-9 rounded-full bg-input";
const SHEET_HEAD = "flex min-w-0 flex-none items-center gap-2 border-b border-border pt-1 pr-2 pb-2 pl-3.5";
const SHEET_TITLE = "min-w-0 flex-[1_1_auto] truncate text-sm font-bold text-foreground";
const SHEET_SUB = "min-w-0 flex-[1_1_auto] truncate text-[11.5px] text-muted-foreground";
const SHEET_BODY = "flex min-h-0 flex-[1_1_auto] flex-col gap-1.5 overflow-y-auto overscroll-contain px-2.5 pt-2.5 pb-3.5";
const SHEET_LABEL = "px-1 pt-2 pb-0.5 text-[11px] font-bold tracking-[0.06em] text-faint uppercase";
const SHEET_SEP = "my-1.5 h-px bg-border";
const SHEET_ROW = "flex min-h-[52px] w-full touch-manipulation items-center gap-2.5 rounded-sm border border-border bg-secondary px-3 text-left text-sm text-foreground transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:opacity-60 aria-current:border-primary-border aria-current:bg-primary-soft aria-current:font-semibold";
const SHEET_FOOT = "flex flex-none items-center gap-2 border-t border-border px-2.5 py-2";
/** The single-line fields inside the kit dialogs. */
const DIALOG_INPUT = "h-7 text-xs max-[820px]:h-10 max-[820px]:text-base";
/** A shadcn `Select` trigger in the toolbar / the new-item form. */
const SELECT_TRIGGER = "h-[30px] min-w-0 max-w-full cursor-pointer rounded-sm border border-border bg-secondary px-2.5 text-xs text-foreground hover:border-input hover:bg-accent max-[820px]:h-11 max-[820px]:text-base";
/** The little count pill of a column head / column tab / sheet row. */
function ColumnCount({ count, title }) {
	return /* @__PURE__ */ jsx(Badge, {
		variant: "secondary",
		className: "h-4 min-w-4 flex-none justify-center rounded-full border-0 bg-[var(--bg-active)] px-[5px] py-0 text-[10px] font-semibold text-muted-foreground tabular-nums",
		title,
		children: count
	});
}
/** Label chip geometry (a `<span>` chip on a card, a `<button>` chip in a popover). */
const LABEL_CHIP = "pi-kanban-label inline-flex h-[18px] max-w-[130px] items-center gap-1 overflow-hidden rounded-full border-0 bg-[var(--bg-active)] px-[7px] pl-[5px] text-[10.5px] leading-none font-medium whitespace-nowrap text-muted-foreground";
/** The same chip without a dot (`+2`, `closed`, …). */
const LABEL_CHIP_PLAIN = "pi-kanban-label pi-kanban-label-plain inline-flex h-[18px] max-w-[130px] items-center overflow-hidden rounded-full border-0 bg-[var(--bg-active)] px-[7px] text-[10.5px] leading-none font-medium whitespace-nowrap text-muted-foreground";
/**
* The body of one label chip. A SCOPED label (`state::doing`, `priority::high`)
* reads GitLab style: a dim scope segment, the `::` separator and the name in
* the label's tone; a plain label keeps its dot + text.
*/
function LabelChipBody({ label, tone }) {
	if (!isScopedLabel(label)) return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("i", {
		className: `size-1.5 shrink-0 rounded-full ${TONE_DOT[tone] ?? TONE_DOT.dim}`,
		"aria-hidden": "true"
	}), label] });
	return /* @__PURE__ */ jsxs(Fragment, { children: [
		/* @__PURE__ */ jsx("span", {
			className: "flex-none pr-1 pl-[7px] font-medium text-muted-foreground",
			children: labelScope(label)
		}),
		/* @__PURE__ */ jsx("span", {
			className: "flex-none text-faint",
			"aria-hidden": "true",
			children: "::"
		}),
		/* @__PURE__ */ jsx("span", {
			className: `min-w-0 flex-[0_1_auto] overflow-hidden pr-[7px] font-semibold text-ellipsis whitespace-nowrap ${TONE_TEXT[tone] ?? TONE_TEXT.dim}`,
			children: labelName(label)
		})
	] });
}
/** Label popover / filter / board-list order: alphabetical (GitLab lists labels A-Z). */
function sortLabels(labels) {
	return [...labels].sort((a, b) => a.localeCompare(b));
}
const CSS$1 = `
/* pi-panel.kanban — the plugin's own tokens plus the handful of layout rules
   that Tailwind utilities can not express (media-query column / drawer widths,
   the host's keyboard-open height, the mobile filters sheet, the two keyframes
   and reduced motion). Every colour, spacing, radius, border and state is a
   Tailwind utility in web.tsx; the compiled sheet from web.css carries the
   host's tokens into them. Nothing here styles a component's appearance, so no
   rule can shadow a utility. */
.pi-kanban {
  --kb-col-w: 288px;
  --kb-radius-card: 8px;
  --kb-radius-col: 12px;
  --kb-drawer-w: 560px;
  /* the card shadows and the scrim are the only things the host palette can not
     express as a token: both themes override them below */
  --kb-card-shadow: 0 1px 2px rgba(0, 0, 0, 0.28);
  --kb-card-shadow-hover: 0 2px 8px rgba(0, 0, 0, 0.35);
  --kb-scrim: rgba(4, 7, 10, 0.35);
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
  color: var(--text);
  font-family: var(--sans);
  font-size: 12px;
  line-height: 1.45;
}
:root[data-theme="light"] .pi-kanban {
  --kb-card-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
  --kb-card-shadow-hover: 0 2px 8px rgba(15, 23, 42, 0.12);
  --kb-scrim: rgba(15, 23, 42, 0.28);
}
@keyframes pi-kanban-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}
@keyframes pi-kanban-sheet-in {
  from { transform: translateY(16px); opacity: 0; }
  to { transform: none; opacity: 1; }
}

/* column width per breakpoint (the board is horizontal, so this is a media
   query and not a Tailwind step) */
@media (max-width: 1200px) { .pi-kanban { --kb-col-w: 264px; } }
@media (max-width: 1100px) { .pi-kanban-drawer { --kb-drawer-w: 780px; } }
@media (max-width: 900px) { .pi-kanban { --kb-col-w: 240px; } }
@media (max-width: 820px) {
  .pi-kanban { -webkit-tap-highlight-color: transparent; }
  /* the phone keyboard shrinks the visual viewport: pi-web writes --app-h and
     html.keyboard-open, and the drawer / its bottom bar follow */
  html.keyboard-open .pi-kanban-drawer { height: var(--app-h); }
  html.keyboard-open .pi-kanban-detail-meta { bottom: calc(100dvh - var(--app-h)); }
  /* the filters group is row 2 of the wide toolbar and the bottom sheet on a
     phone: the very same DOM, never a copy */
  .pi-kanban-filters { display: none; }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 31;
    max-height: 82dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 10px 0;
    border-top: 1px solid var(--border);
    border-radius: 16px 16px 0 0;
    background: var(--bg-elev);
    box-shadow: var(--shadow-pop);
    animation: pi-kanban-sheet-in 0.16s ease-out;
  }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-sheet-foot {
    position: sticky;
    bottom: 0;
    margin: 0 -10px;
    padding: 8px 10px calc(12px + env(safe-area-inset-bottom, 0px));
    background: var(--bg-elev);
  }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-sheet-label,
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-filter-chip,
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > [data-kit="btn"],
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-resultcount {
    align-self: flex-start;
  }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-sheet-foot > * { flex: 0 0 auto; }
}
@media (max-width: 640px) { .pi-kanban { --kb-col-w: min(82vw, 320px); } }
@media (prefers-reduced-motion: reduce) {
  .pi-kanban-skel { animation: none; }
  .pi-kanban-card.dragging { transform: none; }
  .pi-kanban [data-kit="btn"],
  .pi-kanban [data-kit="icon-btn"],
  .pi-kanban-card,
  .pi-kanban-col,
  .pi-kanban-card-actions,
  .pi-kanban-card-more,
  .pi-kanban-closed-chip,
  .pi-kanban-cols-tab,
  .pi-kanban-sheet-row,
  .pi-kanban-col-handle,
  .pi-kanban-editable,
  .pi-kanban-editable-hint,
  .pi-kanban-rail-edit,
  .pi-kanban-detail-title,
  .pi-kanban-desc-actions { transition: none; }
  .pi-kanban-sheet { animation: none; }
}
`;
/**
* Tooltips for the plugin's own icon buttons.
*
* `IconButton` wraps the shadcn `Button` in a Radix `Tooltip`. The bundle ships
* its own copy of `radix-ui` (only `react*` stay external per the plugin build
* contract), so the shell's `TooltipProvider` is a *different* React context:
* a tooltip without a provider of its own throws. Each contribution therefore
* mounts the same provider with the shell's delay around its tree.
*/
function KanbanTooltipRoot({ children }) {
	return /* @__PURE__ */ jsx(TooltipProvider, {
		delayDuration: 300,
		children
	});
}
function KanbanActionButton({ host }) {
	const open = host.view?.id === KANBAN_PANEL_ID;
	return /* @__PURE__ */ jsxs(KanbanTooltipRoot, { children: [
		/* @__PURE__ */ jsx("style", {
			"data-plugin-css": "pi-panel.kanban",
			children: web_default
		}),
		/* @__PURE__ */ jsx("style", { children: CSS$1 }),
		/* @__PURE__ */ jsxs(Btn, {
			variant: "outline",
			className: "pi-kanban-action rounded-full px-2 text-[11px] aria-pressed:border-primary-border aria-pressed:bg-primary-soft aria-pressed:text-primary",
			title: "Kanban board",
			"aria-pressed": open,
			onClick: () => host.view?.toggle(KANBAN_PANEL_ID),
			children: [/* @__PURE__ */ jsx(Columns3, { size: 12 }), /* @__PURE__ */ jsx("span", { children: "Kanban" })]
		})
	] });
}
function BoardCard({ item, done, selected, dragging, showProject, meId, now, onOpen, onDragStart, onKeyDown, onClose, onDelete }) {
	const due = dueState(item.dueDate, now);
	const assignees = item.assignees.slice(0, 3);
	const extraAssignees = item.assignees.length - assignees.length;
	const labels = item.labels.slice(0, 3);
	const extraLabels = item.labels.length - labels.length;
	const showChipRow = labels.length > 0 || extraLabels > 0 || assignees.length > 0;
	const showMetaRow = due !== "none" || item.weight !== void 0 || item.children.length > 0 || item.comments > 0;
	const key = itemKeyOf(item.project, item.number);
	const closed = item.archived === true;
	const stopPress = (event) => {
		event.stopPropagation();
	};
	return /* @__PURE__ */ jsxs(Card, {
		className: `pi-kanban-card group/card relative flex cursor-pointer flex-col gap-[5px] min-h-[64px] rounded-[var(--kb-radius-card)] border bg-card p-[9px_10px] ring-0 text-left max-[820px]:p-3 transition-[background,border-color,box-shadow,transform] duration-100 select-none touch-pan-y hover:bg-accent dark:bg-secondary ${selected ? "border-primary shadow-[0_0_0_1px_var(--accent-soft),var(--kb-card-shadow)]" : "border-border shadow-[var(--kb-card-shadow)] hover:border-input hover:shadow-[var(--kb-card-shadow-hover)]"}${dragging ? " dragging rotate-[1.5deg] opacity-40" : ""}`,
		"data-kanban-card": itemKeyOf(item.project, item.number),
		onClick: () => onOpen(item),
		onPointerDown: (event) => onDragStart(event, item),
		children: [
			/* @__PURE__ */ jsxs("div", {
				className: "flex min-w-0 items-center gap-1.5 max-[820px]:pr-[34px]",
				children: [/* @__PURE__ */ jsx("span", {
					className: "pi-kanban-num flex-none font-mono text-[10.5px] text-muted-foreground",
					children: showProject ? `${item.project}#${item.number}` : `#${item.number}`
				}), closed && /* @__PURE__ */ jsx(Badge, {
					variant: "secondary",
					className: LABEL_CHIP_PLAIN,
					title: "closed (archived)",
					children: "closed"
				})]
			}),
			/* @__PURE__ */ jsx(Button, {
				type: "button",
				variant: "ghost",
				className: "pi-kanban-card-open h-auto w-full min-w-0 cursor-pointer justify-start gap-0 whitespace-normal rounded-sm border-0 bg-transparent p-0 text-left font-semibold hover:bg-transparent dark:hover:bg-transparent",
				"aria-label": `${key} ${item.title}`,
				title: "Drag to move · Enter to open · h/l to move between columns",
				onClick: (event) => {
					event.stopPropagation();
					onOpen(item);
				},
				onKeyDown: (event) => onKeyDown(event, item),
				children: /* @__PURE__ */ jsx("span", {
					className: `pi-kanban-card-title line-clamp-2 overflow-hidden text-[13px] leading-[1.35] font-semibold whitespace-normal [overflow-wrap:anywhere] max-[820px]:pr-[34px] ${done ? "text-muted-foreground" : "text-foreground"}`,
					children: item.title
				})
			}),
			showChipRow && /* @__PURE__ */ jsxs("div", {
				className: "flex min-w-0 flex-wrap items-center gap-1",
				children: [
					labels.map((label) => /* @__PURE__ */ jsx(Badge, {
						variant: "secondary",
						className: `${LABEL_CHIP}${isScopedLabel(label) ? " gap-0 p-0" : ""}`,
						title: label,
						children: /* @__PURE__ */ jsx(LabelChipBody, {
							label,
							tone: labelTone(label)
						})
					}, label)),
					extraLabels > 0 && /* @__PURE__ */ jsxs(Badge, {
						variant: "secondary",
						className: LABEL_CHIP_PLAIN,
						title: item.labels.slice(3).join(", "),
						children: ["+", extraLabels]
					}),
					assignees.length > 0 && /* @__PURE__ */ jsxs("span", {
						className: "ml-auto flex items-center",
						title: item.assignees.join(", "),
						children: [assignees.map((assignee) => /* @__PURE__ */ jsx(Avatar, {
							className: `size-[18px] -ml-[5px] border border-card first:ml-0 after:hidden dark:border-secondary ${assignee === meId ? "border-primary-soft bg-primary-soft" : ""}`,
							children: /* @__PURE__ */ jsx(AvatarFallback, {
								className: `bg-[var(--bg-active)] text-[9px] font-bold text-muted-foreground ${assignee === meId ? "bg-primary-soft text-primary" : ""}`,
								children: avatarInitial(assignee)
							})
						}, assignee)), extraAssignees > 0 && /* @__PURE__ */ jsx(Avatar, {
							className: "size-[18px] -ml-[5px] border border-card first:ml-0 after:hidden dark:border-secondary",
							children: /* @__PURE__ */ jsxs(AvatarFallback, {
								className: "bg-[var(--bg-active)] text-[9px] font-bold text-muted-foreground",
								children: ["+", extraAssignees]
							})
						})]
					})
				]
			}),
			showMetaRow && /* @__PURE__ */ jsxs("div", {
				className: "flex flex-wrap items-center gap-2 text-[10.5px] text-muted-foreground tabular-nums",
				children: [
					due !== "none" && /* @__PURE__ */ jsxs("span", {
						className: `inline-flex items-center gap-[3px] ${done ? "text-muted-foreground opacity-85" : due === "overdue" ? "font-semibold text-destructive-foreground" : due === "today" || due === "soon" ? "text-warning" : ""}`,
						title: `Due ${item.dueDate}`,
						children: [/* @__PURE__ */ jsx(Calendar, { size: 11 }), item.dueDate]
					}),
					item.weight !== void 0 && /* @__PURE__ */ jsxs("span", {
						className: "inline-flex items-center gap-[3px]",
						title: `weight ${item.weight}`,
						children: ["w", item.weight]
					}),
					item.children.length > 0 && /* @__PURE__ */ jsxs("span", {
						className: "inline-flex items-center gap-[3px]",
						title: `${item.children.length} child item(s)`,
						children: [/* @__PURE__ */ jsx(CornerDownRight, { size: 11 }), item.children.length]
					}),
					item.comments > 0 && /* @__PURE__ */ jsxs("span", {
						className: "inline-flex items-center gap-[3px]",
						title: `${item.comments} comment(s)`,
						children: [/* @__PURE__ */ jsx(MessageSquare, { size: 11 }), item.comments]
					})
				]
			}),
			/* @__PURE__ */ jsxs("span", {
				className: "pi-kanban-card-actions absolute top-[5px] right-[6px] flex items-center gap-0.5 opacity-0 transition-opacity duration-100 group-focus-within/card:opacity-100 group-hover/card:opacity-100 max-[820px]:static max-[820px]:justify-end max-[820px]:opacity-100 [@media(hover:none)]:opacity-100",
				children: [/* @__PURE__ */ jsx(Button, {
					type: "button",
					variant: "ghost",
					size: "xs",
					className: "pi-kanban-card-btn h-[18px] gap-0 px-[5px] text-[10px] font-semibold text-muted-foreground hover:bg-[var(--bg-active)] hover:text-foreground max-[820px]:h-10 max-[820px]:px-2.5 max-[820px]:text-xs",
					title: closed ? "Reopen — show it on the board again" : "Close — hide it from the board",
					"aria-label": `${closed ? "Reopen" : "Close"} ${key}: ${item.title}`,
					onPointerDown: stopPress,
					onClick: (event) => {
						event.stopPropagation();
						onClose(item);
					},
					children: closed ? "Reopen" : "Close"
				}), /* @__PURE__ */ jsx(Button, {
					type: "button",
					variant: "ghost",
					size: "xs",
					className: "pi-kanban-card-btn pi-kanban-card-btn-danger h-[18px] gap-0 px-[5px] text-[10px] font-semibold text-destructive-foreground hover:bg-destructive-soft hover:text-destructive-foreground-strong max-[820px]:h-10 max-[820px]:px-2.5 max-[820px]:text-xs",
					title: "Delete this item for good…",
					"aria-label": `Delete ${key}: ${item.title}`,
					onPointerDown: stopPress,
					onClick: (event) => {
						event.stopPropagation();
						onDelete(item);
					},
					children: "Delete…"
				})]
			})
		]
	});
}
function NewItemForm({ payload, busy, defaultProject, defaultLabels, onCreate, onCancel, onDirtyChange }) {
	const initialProject = defaultProject.length > 0 && payload.projects.some((project) => project.id === defaultProject) ? defaultProject : payload.project ?? payload.projects[0]?.id ?? "";
	const [projectId, setProjectId] = useState(initialProject);
	const [labelsText, setLabelsText] = useState(() => (defaultLabels ?? []).join(", "));
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [error, setError] = useState(null);
	useEffect(() => {
		onDirtyChange?.(title.trim().length > 0 || description.trim().length > 0 || labelsText.trim().length > 0);
	}, [
		title,
		description,
		labelsText,
		onDirtyChange
	]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
	const submit = () => {
		if (projectId.length === 0) {
			setError("no project to create the item in");
			return;
		}
		if (title.trim().length === 0) {
			setError("title is required");
			return;
		}
		setError(null);
		onCreate({
			project: projectId,
			title: title.trim(),
			description,
			labels: labelsFromText(labelsText)
		});
	};
	const dirty = title.trim().length > 0 || description.trim().length > 0 || labelsText.trim().length > 0;
	return /* @__PURE__ */ jsx(AppDialog, {
		open: true,
		busy,
		onOpenChange: (next) => {
			if (next) return;
			if (dirty) return;
			onCancel();
		},
		title: "New item",
		titleId: "pi-kanban-new-title",
		closeLabel: "Cancel",
		className: "pi-kanban-dialog pi-kanban-dialog-new max-h-[calc(100dvh-2rem)] w-full max-w-[min(560px,calc(100%-2rem))] overflow-y-auto sm:max-w-[560px]",
		bodyClassName: "flex min-w-0 flex-col gap-3",
		footer: payload.projects.length > 0 ? /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Btn, {
			variant: "outline",
			onClick: onCancel,
			children: "Cancel"
		}), /* @__PURE__ */ jsx(Btn, {
			variant: "default",
			disabled: busy,
			onClick: submit,
			children: busy ? "Creating…" : "Create item"
		})] }) : void 0,
		children: payload.projects.length === 0 ? /* @__PURE__ */ jsx("div", {
			className: "text-[10.5px] text-faint",
			children: "No project yet — create one first, then add an item to it."
		}) : /* @__PURE__ */ jsxs(Fragment, { children: [
			/* @__PURE__ */ jsx(Field, {
				label: "Project",
				htmlFor: "pi-kanban-new-project",
				children: /* @__PURE__ */ jsxs(Select, {
					value: projectId,
					onValueChange: setProjectId,
					children: [/* @__PURE__ */ jsx(SelectTrigger, {
						id: "pi-kanban-new-project",
						className: `${SELECT_TRIGGER} w-full`,
						"aria-label": "Project",
						children: /* @__PURE__ */ jsx(SelectValue, { placeholder: "Select a project" })
					}), /* @__PURE__ */ jsx(SelectContent, { children: /* @__PURE__ */ jsx(SelectGroup, { children: payload.projects.map((project) => /* @__PURE__ */ jsx(SelectItem, {
						value: project.id,
						children: project.name
					}, project.id)) }) })]
				})
			}),
			/* @__PURE__ */ jsx(Field, {
				label: "Title",
				htmlFor: "pi-kanban-new-title-input",
				children: /* @__PURE__ */ jsx(Input, {
					id: "pi-kanban-new-title-input",
					className: DIALOG_INPUT,
					value: title,
					autoFocus: true,
					placeholder: "What needs doing?",
					onChange: (event) => setTitle(event.target.value),
					onKeyDown: (event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							submit();
						}
					}
				})
			}),
			/* @__PURE__ */ jsx(Field, {
				label: "Labels",
				htmlFor: "pi-kanban-new-labels",
				children: /* @__PURE__ */ jsx(Input, {
					id: "pi-kanban-new-labels",
					className: DIALOG_INPUT,
					value: labelsText,
					placeholder: "bug, web (comma separated)",
					"aria-label": "Labels",
					onChange: (event) => setLabelsText(event.target.value)
				})
			}),
			/* @__PURE__ */ jsx(Field, {
				label: "Description",
				htmlFor: "pi-kanban-new-description",
				children: /* @__PURE__ */ jsx(Textarea, {
					id: "pi-kanban-new-description",
					className: "min-h-20 resize-y text-xs max-[820px]:text-base",
					value: description,
					placeholder: "Optional details (markdown)",
					onChange: (event) => setDescription(event.target.value)
				})
			}),
			error !== null && /* @__PURE__ */ jsx("div", {
				className: "text-[11px] text-warning",
				children: error
			})
		] })
	});
}
/**
* Add list — GitLab's "Add list" picker: a searchable list of the project's
* labels (an existing label list is shown but can not be added twice) plus a
* "new label" row for a label nobody uses yet. Picking one appends a board list
* for it (`project_update { patch: { board: { lists } } }`).
*/
function AddListDialog({ labels, lists, busy, onAdd, onClose }) {
	const [query, setQuery] = useState("");
	const taken = lists.map((list) => (list.label ?? "").trim()).filter((label) => label.length > 0);
	const isTaken = (label) => taken.some((entry) => entry.toLowerCase() === label.trim().toLowerCase());
	const needle = query.trim().toLowerCase();
	const options = labels.filter((label) => needle.length === 0 ? true : label.toLowerCase().includes(needle));
	const fresh = query.trim();
	const canCreate = fresh.length > 0 && !labels.some((label) => label.toLowerCase() === needle) && !isTaken(fresh);
	const submit = (label) => {
		const value = label.trim();
		if (value.length === 0 || isTaken(value)) return;
		onAdd(value);
	};
	return /* @__PURE__ */ jsx(AppDialog, {
		open: true,
		busy,
		onOpenChange: (next) => {
			if (!next) onClose();
		},
		title: "Add list",
		titleId: "pi-kanban-addlist-title",
		closeLabel: "Cancel",
		className: "pi-kanban-dialog pi-kanban-dialog-addlist w-full max-w-[min(440px,calc(100%-2rem))] sm:max-w-[440px]",
		bodyClassName: "flex min-w-0 flex-col gap-2",
		footer: /* @__PURE__ */ jsx(Btn, {
			variant: "outline",
			onClick: onClose,
			children: "Cancel"
		}),
		children: /* @__PURE__ */ jsxs(Command, {
			shouldFilter: false,
			className: "rounded-sm bg-popover p-0 text-xs text-popover-foreground",
			children: [
				/* @__PURE__ */ jsx(CommandInput, {
					className: "pi-kanban-addlist-filter h-7 w-full border-0 bg-transparent px-0 text-xs text-foreground",
					autoFocus: true,
					placeholder: "Filter or add a label…",
					"aria-label": "Filter or add a label",
					list: "pi-kanban-addlist-pool",
					value: query,
					onValueChange: setQuery,
					onKeyDown: (event) => {
						if (event.key === "Escape") {
							event.preventDefault();
							onClose();
							return;
						}
						if (event.key !== "Enter" || fresh.length === 0) return;
						event.preventDefault();
						submit(fresh);
					}
				}),
				/* @__PURE__ */ jsxs(CommandList, {
					className: "pi-kanban-addlist-list max-h-[240px]",
					children: [
						options.map((option) => /* @__PURE__ */ jsxs(CommandItem, {
							value: option,
							disabled: isTaken(option),
							className: "pi-kanban-addlist-opt flex w-full cursor-pointer items-center gap-[7px] rounded-sm px-[7px] py-[5px] text-left text-xs text-muted-foreground aria-selected:text-foreground",
							"data-list-taken": isTaken(option) ? "true" : "false",
							onSelect: () => submit(option),
							children: [
								/* @__PURE__ */ jsx("i", {
									className: `size-1.5 flex-none rounded-full ${TONE_DOT[labelTone(option)] ?? TONE_DOT.dim}`,
									"aria-hidden": "true"
								}),
								option,
								isTaken(option) && /* @__PURE__ */ jsx("span", {
									className: "ml-auto text-[10.5px] text-faint",
									children: "already a list"
								})
							]
						}, option)),
						options.length === 0 && !canCreate && /* @__PURE__ */ jsx("span", {
							className: "block px-[7px] py-1.5 text-[11px] text-faint",
							children: "No labels yet."
						}),
						canCreate && /* @__PURE__ */ jsxs(CommandItem, {
							value: `add:${fresh}`,
							className: "pi-kanban-addlist-opt flex w-full cursor-pointer items-center gap-[7px] rounded-sm px-[7px] py-[5px] text-left text-xs text-muted-foreground aria-selected:text-foreground",
							onSelect: () => submit(fresh),
							children: [
								"＋ Add list for “",
								fresh,
								"”"
							]
						})
					]
				}),
				/* @__PURE__ */ jsx("datalist", {
					id: "pi-kanban-addlist-pool",
					children: labels.map((label) => /* @__PURE__ */ jsx("option", { value: label }, label))
				})
			]
		})
	});
}
function ProjectDialog({ mode, project, busy, onClose, onSave, onDelete, onDirtyChange }) {
	const base = useMemo(() => projectFormFromProject(project), [project]);
	const [values, setValues] = useState(base);
	const [error, setError] = useState(null);
	const [confirm, setConfirm] = useState(null);
	const [deleting, setDeleting] = useState(false);
	useEffect(() => {
		onDirtyChange?.(projectFormDirty(base, values));
	}, [
		base,
		values,
		onDirtyChange
	]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
	useEffect(() => {
		setValues(base);
	}, [
		base.id,
		base.name,
		base.description,
		base.repos,
		base.paths,
		base.columns
	]);
	const set = (field, value) => {
		setValues((current) => ({
			...current,
			[field]: value
		}));
	};
	const save = () => {
		const problem = validateProjectForm(values, { isNew: mode === "new" });
		if (problem !== null) {
			setError(problem);
			return;
		}
		setError(null);
		onSave(values, base);
	};
	const remove = async () => {
		if (!onDelete) return;
		setDeleting(true);
		const failure = await onDelete(false);
		setDeleting(false);
		if (failure === null) return;
		if (failure.code === "conflict") {
			setConfirm({
				items: typeof failure.items === "number" ? failure.items : 0,
				message: failure.error
			});
			return;
		}
		setError(failure.error);
	};
	const removeAnyway = async () => {
		if (!onDelete) return;
		setDeleting(true);
		const failure = await onDelete(true);
		setDeleting(false);
		if (failure !== null) setError(failure.error);
	};
	const dirty = projectFormDirty(base, values);
	return /* @__PURE__ */ jsxs(AppDialog, {
		open: true,
		busy,
		onOpenChange: (next) => {
			if (next) return;
			if (dirty) return;
			onClose();
		},
		title: mode === "new" ? "New project" : `Project ${project?.id ?? ""}`,
		titleId: "pi-kanban-project-title",
		closeLabel: "Cancel",
		className: "pi-kanban-dialog pi-kanban-dialog-project max-h-[calc(100dvh-2rem)] w-full max-w-[min(560px,calc(100%-2rem))] overflow-y-auto sm:max-w-[560px]",
		bodyClassName: "flex min-w-0 flex-col gap-3",
		footer: /* @__PURE__ */ jsxs(Fragment, { children: [
			mode === "edit" && onDelete !== void 0 && /* @__PURE__ */ jsx(Btn, {
				variant: "destructive",
				className: "mr-auto",
				disabled: deleting || busy,
				onClick: () => void remove(),
				children: "Delete project"
			}),
			dirty && mode === "edit" && /* @__PURE__ */ jsx("span", {
				className: "mr-auto text-[10.5px] text-faint",
				children: "unsaved changes"
			}),
			/* @__PURE__ */ jsx(Btn, {
				variant: "outline",
				onClick: onClose,
				children: "Cancel"
			}),
			/* @__PURE__ */ jsx(Btn, {
				variant: "default",
				disabled: busy,
				onClick: save,
				children: busy ? "Saving…" : mode === "new" ? "Create project" : "Save changes"
			})
		] }),
		children: [
			/* @__PURE__ */ jsx(Field, {
				label: "Name",
				htmlFor: "pi-kanban-project-name",
				children: /* @__PURE__ */ jsx(Input, {
					id: "pi-kanban-project-name",
					className: DIALOG_INPUT,
					value: values.name,
					autoFocus: true,
					placeholder: "e.g. yvault",
					onChange: (event) => set("name", event.target.value)
				})
			}),
			mode === "new" && /* @__PURE__ */ jsx(Field, {
				label: "Id",
				htmlFor: "pi-kanban-project-id",
				hint: projectIdPreview(values.id) === "" ? void 0 : projectIdPreview(values.id) === values.id.trim() ? `saved as ${projectIdPreview(values.id)}` : `will be saved as ${projectIdPreview(values.id)} (ids are lowercase slugs)`,
				children: /* @__PURE__ */ jsx(Input, {
					id: "pi-kanban-project-id",
					className: DIALOG_INPUT,
					value: values.id,
					placeholder: "optional slug (default: from the name)",
					onChange: (event) => set("id", event.target.value)
				})
			}),
			/* @__PURE__ */ jsx(Field, {
				label: "Description",
				htmlFor: "pi-kanban-project-description",
				children: /* @__PURE__ */ jsx(Textarea, {
					id: "pi-kanban-project-description",
					className: "min-h-16 resize-y text-xs max-[820px]:text-base",
					value: values.description,
					placeholder: "Optional — what this project is about",
					onChange: (event) => set("description", event.target.value)
				})
			}),
			/* @__PURE__ */ jsx(Field, {
				label: `Repositories (${PROJECTS_TEXT_HINT})`,
				htmlFor: "pi-kanban-project-repos",
				hint: "Informational only — shown here and handed to agents as context; it never decides which project an item belongs to.",
				children: /* @__PURE__ */ jsx(Textarea, {
					id: "pi-kanban-project-repos",
					className: "min-h-[92px] resize-y font-mono text-[11.5px]",
					value: values.repos,
					placeholder: "git@github.com:org/repo.git\n/home/me/src/repo",
					onChange: (event) => set("repos", event.target.value)
				})
			}),
			/* @__PURE__ */ jsx(Field, {
				label: `Local paths (${PROJECTS_TEXT_HINT})`,
				htmlFor: "pi-kanban-project-paths",
				children: /* @__PURE__ */ jsx(Textarea, {
					id: "pi-kanban-project-paths",
					className: "min-h-[92px] resize-y font-mono text-[11.5px]",
					value: values.paths,
					placeholder: "/home/me/src/repo",
					onChange: (event) => set("paths", event.target.value)
				})
			}),
			/* @__PURE__ */ jsx(Field, {
				label: "Columns",
				htmlFor: "pi-kanban-project-columns",
				hint: `${PROJECTS_COLUMNS_HINT}; an empty list keeps the five defaults.`,
				children: /* @__PURE__ */ jsx(Textarea, {
					id: "pi-kanban-project-columns",
					className: "min-h-[92px] resize-y font-mono text-[11.5px]",
					value: values.columns,
					placeholder: "doing | Doing | doing | open",
					onChange: (event) => set("columns", event.target.value)
				})
			}),
			error !== null && /* @__PURE__ */ jsx("div", {
				className: "text-[11px] text-warning",
				children: error
			}),
			confirm !== null && /* @__PURE__ */ jsxs("div", {
				className: "flex min-w-0 flex-wrap items-center gap-1.5 rounded-sm border border-warning-border bg-warning-soft px-[9px] py-[7px] text-[11.5px] text-foreground",
				role: "alert",
				children: [
					/* @__PURE__ */ jsx("span", {
						className: "inline-flex flex-none text-warning",
						children: /* @__PURE__ */ jsx(TriangleExclamationPoint, { size: 12 })
					}),
					/* @__PURE__ */ jsx("span", {
						className: "min-w-0 flex-[1_1_auto]",
						children: confirm.message
					}),
					/* @__PURE__ */ jsxs(Btn, {
						variant: "destructive",
						disabled: deleting,
						onClick: () => void removeAnyway(),
						children: [
							"Delete project (",
							confirm.items,
							" item",
							confirm.items === 1 ? "" : "s",
							")"
						]
					}),
					/* @__PURE__ */ jsx(Btn, {
						variant: "outline",
						onClick: () => setConfirm(null),
						children: "Cancel"
					})
				]
			})
		]
	});
}
const CONFIRM_TITLE_ID = "pi-kanban-confirm-title";
const CONFIRM_TEXT_ID = "pi-kanban-confirm-text";
/**
* The modal board delete confirmation. `Cancel` takes the initial focus and
* gets it back on close (the trigger element is focused again), Escape / the
* scrim / Cancel all cancel, and the danger key is the only way through. The
* panel's window Escape handler closes this dialog before it closes a drawer.
*/
function ConfirmDialog({ title, text, warning, confirmLabel, busy, error, onCancel, onConfirm }) {
	const cancelRef = useRef(null);
	useEffect(() => {
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		cancelRef.current?.focus();
		return () => {
			if (previous !== null && previous.isConnected) previous.focus();
		};
	}, []);
	return /* @__PURE__ */ jsxs(AppDialog, {
		open: true,
		busy,
		onOpenChange: (next) => {
			if (!next) onCancel();
		},
		title,
		description: text,
		titleId: CONFIRM_TITLE_ID,
		descriptionId: CONFIRM_TEXT_ID,
		closeLabel: "Cancel",
		className: "pi-kanban-dialog pi-kanban-dialog-confirm max-h-[calc(100dvh-2rem)] w-full max-w-[min(420px,calc(100%-2rem))] overflow-y-auto sm:max-w-[420px]",
		bodyClassName: "flex min-w-0 flex-col gap-2.5",
		footer: /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Btn, {
			variant: "outline",
			autoFocus: true,
			ref: cancelRef,
			onClick: onCancel,
			children: "Cancel"
		}), /* @__PURE__ */ jsx(Btn, {
			variant: "destructive",
			disabled: busy,
			onClick: onConfirm,
			children: busy ? "Deleting…" : confirmLabel
		})] }),
		children: [warning !== null && warning !== void 0 && /* @__PURE__ */ jsxs("div", {
			className: "flex min-w-0 items-start gap-1.5 rounded-sm border border-warning-border bg-warning-soft px-[9px] py-[7px] text-[11.5px] text-foreground [overflow-wrap:anywhere]",
			role: "alert",
			children: [/* @__PURE__ */ jsx("span", {
				className: "inline-flex flex-none text-warning",
				children: /* @__PURE__ */ jsx(TriangleExclamationPoint, { size: 12 })
			}), /* @__PURE__ */ jsx("span", {
				className: "min-w-0 flex-[1_1_auto]",
				children: warning
			})]
		}), error !== null && error !== void 0 && /* @__PURE__ */ jsx("div", {
			className: "text-[11px] text-warning",
			role: "alert",
			children: error
		})]
	});
}
/**
* The rendered-markdown typography. The container carries `pi-kanban-md` as a
* marker only: the host `web/src/styles.css` styles `.markdown *` from an
* *unlayered* rule, which would outrank every Tailwind utility inside it, so the
* plugin's markdown drops the host class and brings its own utilities.
*/
const MD_PARA = "text-[13.5px] leading-[1.6] text-foreground max-[820px]:text-[15.5px] max-[820px]:leading-[1.65]";
const MD_HEADING_SIZE = {
	1: "text-[17px]",
	2: "text-[15.5px]",
	3: "text-[14.5px]",
	4: "text-[13.5px]",
	5: "text-[13.5px]",
	6: "text-[13.5px]"
};
function renderInline(spans) {
	return spans.map((span, index) => {
		switch (span.kind) {
			case "text": return span.text;
			case "br": return /* @__PURE__ */ jsx("br", {}, index);
			case "code": return /* @__PURE__ */ jsx("code", {
				className: "pi-kanban-md-inline-code rounded-xs bg-secondary px-1 py-px font-mono text-[0.92em] text-foreground",
				children: span.text
			}, index);
			case "strong": return /* @__PURE__ */ jsx("strong", { children: span.text }, index);
			case "em": return /* @__PURE__ */ jsx("em", { children: span.text }, index);
			case "del": return /* @__PURE__ */ jsx("del", { children: span.text }, index);
			case "link": {
				const href = safeUrl(span.href);
				if (href === null) return span.text;
				return /* @__PURE__ */ jsx("a", {
					className: "pi-kanban-md-link text-[var(--blue)] underline underline-offset-2 hover:text-foreground",
					href,
					target: "_blank",
					rel: "noopener noreferrer",
					children: span.text
				}, index);
			}
			default: return null;
		}
	});
}
function MdImage({ alt, src }) {
	const [failed, setFailed] = useState(false);
	const url = safeUrl(src);
	if (url === null || failed) return /* @__PURE__ */ jsxs("span", {
		className: "pi-kanban-md-brokenimg flex items-center gap-1.5 rounded-sm border border-dashed border-border px-2.5 py-2 text-xs text-faint",
		children: ["⚠ ", alt || src]
	});
	return /* @__PURE__ */ jsx("img", {
		className: "pi-kanban-md-img block h-auto max-w-full rounded-sm border border-border",
		src: url,
		alt,
		loading: "lazy",
		referrerPolicy: "no-referrer",
		onError: () => setFailed(true)
	});
}
function renderMdBlock(block, index) {
	switch (block.kind) {
		case "p": return /* @__PURE__ */ jsx("p", {
			className: `pi-kanban-md-p m-0 ${MD_PARA}`,
			children: renderInline(block.spans)
		}, index);
		case "h": {
			const level = Math.min(6, Math.max(1, block.level));
			const Tag = `h${level}`;
			return /* @__PURE__ */ jsx(Tag, {
				className: `pi-kanban-md-h m-0 font-semibold leading-[1.3] text-foreground ${MD_HEADING_SIZE[level]}`,
				"data-level": level,
				children: renderInline(block.spans)
			}, index);
		}
		case "code": return /* @__PURE__ */ jsx("pre", {
			className: "pi-kanban-md-code m-0 overflow-x-auto rounded-sm border border-border bg-background px-[11px] py-[9px] font-mono text-xs leading-[1.5] whitespace-pre text-foreground [tab-size:2] max-[820px]:text-[13px] max-[820px]:leading-[1.55]",
			title: block.lang.length > 0 ? block.lang : void 0,
			children: /* @__PURE__ */ jsx("code", { children: block.text })
		}, index);
		case "list": {
			const items = block.items.map((entry, itemIndex) => /* @__PURE__ */ jsxs("li", {
				className: `pi-kanban-md-li ${MD_PARA}`,
				"data-depth": entry.depth,
				children: [entry.task !== null && /* @__PURE__ */ jsx("span", {
					className: "inline-block w-[13px] text-faint",
					"aria-hidden": "true",
					children: entry.task ? "☑" : "☐"
				}), renderInline(entry.spans)]
			}, itemIndex));
			const listClass = `flex flex-col gap-1 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`;
			return block.ordered ? /* @__PURE__ */ jsx("ol", {
				className: `pi-kanban-md-ol ml-0 ${listClass}`,
				start: block.start,
				children: items
			}, index) : /* @__PURE__ */ jsx("ul", {
				className: `pi-kanban-md-ul ml-0 ${listClass}`,
				children: items
			}, index);
		}
		case "quote": return /* @__PURE__ */ jsx("blockquote", {
			className: `pi-kanban-md-quote m-0 border-l-2 border-input py-0.5 pl-[11px] text-muted-foreground ${MD_PARA}`,
			children: renderInline(block.spans)
		}, index);
		case "hr": return /* @__PURE__ */ jsx("hr", { className: "pi-kanban-md-hr my-1 border-0 border-t border-border" }, index);
		case "image": return /* @__PURE__ */ jsx(MdImage, {
			alt: block.alt,
			src: block.src
		}, index);
		default: return null;
	}
}
/** Renders markdown as React elements: text is escaped by React, never innerHTML. */
function Markdown({ text }) {
	const blocks = useMemo(() => parseMarkdown(text), [text]);
	return /* @__PURE__ */ jsx("div", {
		className: "pi-kanban-md flex min-w-0 flex-col gap-2.5 [overflow-wrap:anywhere]",
		children: blocks.map(renderMdBlock)
	});
}
function sameMembers(a, b) {
	return a.length === b.length && a.every((entry) => b.includes(entry));
}
function ItemDrawer({ data, form, base, labelPool, assigneePool, meId, busy, now, actions, onDirtyChange, onConfirmChange }) {
	const item = data.view.item;
	const rootRef = useRef(null);
	useEffect(() => {
		rootRef.current?.focus();
	}, []);
	const [edit, setEdit] = useState(null);
	const [editDraft, setEditDraft] = useState("");
	const editRef = useRef(null);
	const [pop, setPop] = useState(null);
	const [popSel, setPopSel] = useState([]);
	const [popQuery, setPopQuery] = useState("");
	const [adding, setAdding] = useState(null);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [deleteError, setDeleteError] = useState(null);
	const [deleting, setDeleting] = useState(false);
	const deleteTriggerRef = useRef(null);
	const cancelDeleteRef = useRef(null);
	const [railOpen, setRailOpen] = useState(false);
	const [wide, setWide] = useState(() => drawerRailOpen(typeof window === "undefined" ? 1440 : window.innerWidth));
	const returnFocusRef = useRef(null);
	const [childDraft, setChildDraft] = useState("");
	const [linkType, setLinkType] = useState("related");
	const [linkDraft, setLinkDraft] = useState("");
	const [commentDraft, setCommentDraft] = useState("");
	const [formError, setFormError] = useState(null);
	const dirty = formDirty(base, form) || edit !== null || pop !== null || adding !== null || confirmDelete;
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
	useEffect(() => {
		onConfirmChange?.(confirmDelete);
	}, [confirmDelete, onConfirmChange]);
	useEffect(() => () => onConfirmChange?.(false), [onConfirmChange]);
	useEffect(() => {
		if (!confirmDelete) return;
		const onKeyDown = (event) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			setDeleteError(null);
			setConfirmDelete(false);
			deleteTriggerRef.current?.focus();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmDelete]);
	useEffect(() => {
		const query = window.matchMedia("(max-width: 820px)");
		const sync = () => setWide(drawerRailOpen(window.innerWidth));
		sync();
		query.addEventListener("change", sync);
		return () => query.removeEventListener("change", sync);
	}, []);
	useEffect(() => {
		if (edit !== null || pop !== null || returnFocusRef.current === null) return;
		const field = returnFocusRef.current;
		returnFocusRef.current = null;
		rootRef.current?.querySelector(`[data-kb-field="${field}"]`)?.focus();
	}, [edit, pop]);
	const mine = item.assignees.includes(meId);
	const events = useMemo(() => [...data.view.events].reverse(), [data.view.events]);
	const progress = useMemo(() => childProgress(data.childItems, data.boardColumns), [data.childItems, data.boardColumns]);
	const progressPct = progress.total === 0 ? 0 : Math.round(progress.done / progress.total * 100);
	const showRailBody = wide || railOpen;
	const dueKind = dueState(item.dueDate, now);
	const dueClass = dueKind === "overdue" ? " font-semibold text-destructive-foreground" : dueKind === "today" || dueKind === "soon" ? " text-warning" : "";
	const railSummary = [item.assignees.length > 0 ? shortActor(item.assignees[0]) : "", item.labels.length > 0 ? `${item.labels.length} label${item.labels.length === 1 ? "" : "s"}` : ""].filter((part) => part.length > 0).join(" · ");
	const beginEdit = (field, value) => {
		setFormError(null);
		setEditDraft(value);
		editRef.current = field;
		setEdit(field);
	};
	const cancelEdit = () => {
		setFormError(null);
		returnFocusRef.current = editRef.current;
		editRef.current = null;
		setEdit(null);
	};
	/**
	* Validate and commit the open inline editor. The patch is computed against
	* `base` (the last server read), so a single-field edit can never revert a
	* field someone else changed in the meantime.
	*/
	const commitEdit = () => {
		const field = editRef.current;
		if (field === null) return;
		const draft = editDraft;
		if (field === "parent") {
			const raw = draft.trim();
			if (raw.length === 0) {
				setFormError(null);
				returnFocusRef.current = "parent";
				editRef.current = null;
				setEdit(null);
				return;
			}
			const number = Number.parseInt(raw, 10);
			if (!Number.isSafeInteger(number) || number <= 0) {
				setFormError("parent must be an item number");
				return;
			}
			setFormError(null);
			returnFocusRef.current = "parent";
			editRef.current = null;
			setEdit(null);
			actions.setParent(number);
			return;
		}
		const values = { ...base };
		values[field] = draft;
		const problem = validateForm(values);
		if (problem !== null) {
			setFormError(problem);
			return;
		}
		setFormError(null);
		returnFocusRef.current = field;
		editRef.current = null;
		setEdit(null);
		actions.setForm(values);
		actions.save(values);
	};
	const openPop = (field) => {
		if (pop === field) {
			returnFocusRef.current = field;
			setPop(null);
			return;
		}
		setFormError(null);
		setPopQuery("");
		setPopSel(field === "assignees" ? [...item.assignees] : [...item.labels]);
		setPop(field);
	};
	const closePop = () => {
		returnFocusRef.current = pop;
		setPop(null);
	};
	const applyPop = () => {
		const field = pop;
		if (field === null) return;
		const current = field === "assignees" ? item.assignees : item.labels;
		const next = [...popSel];
		returnFocusRef.current = field;
		setPop(null);
		if (sameMembers(next, current)) return;
		if (field === "assignees") actions.setAssignees(next);
		else actions.setLabels(next);
	};
	const addChild = () => {
		const number = Number.parseInt(childDraft.trim(), 10);
		if (!Number.isSafeInteger(number) || number <= 0) {
			setFormError("child must be an item number");
			return;
		}
		setFormError(null);
		setChildDraft("");
		setAdding(null);
		actions.addChild(number);
	};
	const addLink = () => {
		const number = Number.parseInt(linkDraft.trim(), 10);
		if (!Number.isSafeInteger(number) || number <= 0) {
			setFormError("link target must be an item number");
			return;
		}
		setFormError(null);
		setLinkDraft("");
		setAdding(null);
		actions.link(linkType.trim() || "related", number);
	};
	const submitComment = () => {
		const body = commentDraft.trim();
		if (body.length === 0) return;
		setCommentDraft("");
		actions.addComment(body);
	};
	const openDeleteConfirm = () => {
		setDeleteError(null);
		setConfirmDelete(true);
	};
	const cancelDeleteConfirm = () => {
		setDeleteError(null);
		setConfirmDelete(false);
		deleteTriggerRef.current?.focus();
	};
	const deleteNow = async () => {
		setDeleting(true);
		const failure = await actions.remove();
		setDeleting(false);
		if (failure === null) return;
		setDeleteError(failure.error);
	};
	const renderPop = (field) => {
		const pool = field === "assignees" ? assigneePool : labelPool;
		const current = field === "assignees" ? item.assignees : item.labels;
		const query = popQuery.trim();
		const all = field === "labels" ? sortLabels([.../* @__PURE__ */ new Set([...pool, ...current])]) : [.../* @__PURE__ */ new Set([...pool, ...current])];
		const toggle = (list, value) => field === "labels" ? toggleScopedValue(list, value) : toggleValue(list, value);
		const options = all.filter((option) => query.length === 0 ? true : option.toLowerCase().includes(query.toLowerCase()));
		const canAdd = query.length > 0 && !all.includes(query);
		const popDirty = !sameMembers(popSel, current);
		return /* @__PURE__ */ jsxs(PopoverContent, {
			id: `pi-kanban-pop-${field}`,
			align: "end",
			side: "bottom",
			sideOffset: 6,
			role: "dialog",
			"aria-label": `Edit ${field}`,
			className: "pi-kanban-pop w-[260px] max-w-[min(300px,82vw)] gap-1 rounded-sm border border-input bg-popover p-1.5 shadow-[var(--shadow-pop)]",
			onCloseAutoFocus: (event) => event.preventDefault(),
			onInteractOutside: (event) => {
				const target = event.target;
				if (target instanceof Element && target.closest("[data-kb-pop-toggle]") !== null) event.preventDefault();
			},
			onKeyDown: (event) => {
				if (event.key !== "Escape") return;
				event.preventDefault();
				event.stopPropagation();
				closePop();
			},
			children: [/* @__PURE__ */ jsxs(Command, {
				shouldFilter: false,
				className: "rounded-sm bg-popover p-0 text-xs text-popover-foreground",
				children: [
					/* @__PURE__ */ jsx(CommandInput, {
						className: "pi-kanban-pop-filter h-7 w-full border-0 bg-transparent px-0 text-xs text-foreground",
						autoFocus: true,
						placeholder: "Filter or add…",
						"aria-label": `Filter ${field}`,
						list: field === "labels" ? "pi-kanban-label-pool" : void 0,
						value: popQuery,
						onValueChange: setPopQuery,
						onKeyDown: (event) => {
							if (event.key !== "Enter" || query.length === 0) return;
							event.preventDefault();
							setPopSel(toggle(popSel, query));
						}
					}),
					/* @__PURE__ */ jsxs(CommandList, {
						className: "pi-kanban-pop-list max-h-[200px]",
						children: [options.map((option) => /* @__PURE__ */ jsxs(CommandItem, {
							value: option,
							className: "pi-kanban-pop-opt flex w-full cursor-pointer items-center gap-[7px] rounded-sm px-[7px] py-[5px] text-left text-xs text-muted-foreground aria-selected:text-foreground",
							"data-checked": popSel.includes(option) ? "true" : "false",
							onSelect: () => setPopSel(toggle(popSel, option)),
							children: [field === "assignees" ? /* @__PURE__ */ jsx(Avatar, {
								className: "size-3.5 flex-none after:hidden",
								children: /* @__PURE__ */ jsx(AvatarFallback, {
									className: "bg-[var(--bg-active)] text-[8px] font-bold text-muted-foreground",
									children: avatarInitial(option)
								})
							}) : /* @__PURE__ */ jsx("i", {
								className: `size-1.5 flex-none rounded-full ${TONE_DOT[labelTone(option)] ?? TONE_DOT.dim}`,
								"aria-hidden": "true"
							}), field === "assignees" ? shortActor(option) : option]
						}, option)), canAdd && /* @__PURE__ */ jsxs(CommandItem, {
							value: `add:${query}`,
							className: "pi-kanban-pop-opt flex w-full cursor-pointer items-center gap-[7px] rounded-sm px-[7px] py-[5px] text-left text-xs text-muted-foreground aria-selected:text-foreground",
							"data-checked": popSel.includes(query) ? "true" : "false",
							onSelect: () => setPopSel(toggle(popSel, query)),
							children: [
								"＋ Add “",
								query,
								"”"
							]
						})]
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-pop-foot sticky bottom-0 flex items-center gap-1 border-t border-border bg-popover pt-1",
						children: [/* @__PURE__ */ jsx(Btn, {
							variant: "default",
							size: "sm",
							className: "h-[26px]",
							disabled: busy || !popDirty,
							onClick: applyPop,
							children: "Apply"
						}), /* @__PURE__ */ jsx(Btn, {
							variant: "outline",
							size: "sm",
							className: "h-[26px]",
							onClick: closePop,
							children: "Cancel"
						})]
					})
				]
			}), field === "labels" && /* @__PURE__ */ jsx("datalist", {
				id: "pi-kanban-label-pool",
				children: pool.map((label) => /* @__PURE__ */ jsx("option", { value: label }, label))
			})]
		});
	};
	/**
	* One rail group (Assignees / Labels) with its edit popover: the pencil and
	* every chip open the same `Popover` (anchored to the group); its content is
	* `renderPop(field)`, portaled to `document.body` — which is why the popover
	* reads host tokens only (the plugin's `--kb-*` live on `.pi-kanban`).
	*/
	const railSection = (field, title, edit, chips) => /* @__PURE__ */ jsxs(Popover, {
		open: pop === field,
		onOpenChange: (open) => {
			if (!open) closePop();
		},
		children: [/* @__PURE__ */ jsx(PopoverAnchor, {
			asChild: true,
			children: /* @__PURE__ */ jsxs("div", {
				className: "group/rail relative flex min-w-0 flex-col gap-1.5",
				children: [/* @__PURE__ */ jsxs("div", {
					className: "flex min-w-0 items-center gap-1",
					children: [/* @__PURE__ */ jsx("span", {
						className: "min-w-0 flex-[1_1_auto] text-[10px] font-bold tracking-[0.06em] text-faint uppercase",
						children: title
					}), edit]
				}), /* @__PURE__ */ jsx("div", {
					className: "flex min-w-0 flex-wrap items-center gap-1",
					children: chips
				})]
			})
		}), renderPop(field)]
	});
	const editableValue = (field, label, text, value, extra = {}) => edit === field ? extra.input ?? null : /* @__PURE__ */ jsxs("button", {
		type: "button",
		className: `group/editable ${EDITABLE}${extra.className ?? ""}`,
		"data-kb-field": field,
		title: extra.title ?? `Edit ${label}`,
		"aria-label": label,
		onClick: () => beginEdit(field, value),
		children: [/* @__PURE__ */ jsx("span", {
			className: extra.className?.includes("empty") === true ? "truncate border-b border-dashed border-input text-faint" : "truncate",
			children: text
		}), /* @__PURE__ */ jsx("i", {
			className: EDITABLE_HINT,
			"aria-hidden": "true",
			children: /* @__PURE__ */ jsx(Pencil, { size: 10 })
		})]
	});
	return /* @__PURE__ */ jsxs("div", {
		ref: rootRef,
		className: "pi-kanban-drawer absolute top-0 right-0 bottom-0 z-20 flex w-[min(var(--kb-drawer-w),100%)] flex-col border-l border-border bg-card shadow-[var(--shadow-sheet)] [--kb-drawer-w:880px] max-[820px]:fixed max-[820px]:inset-0 max-[820px]:h-[100dvh] max-[820px]:w-full max-[820px]:border-l-0 max-[820px]:pt-[env(safe-area-inset-top,0px)]",
		"data-kanban-detail": item.id,
		role: "dialog",
		"aria-modal": "true",
		tabIndex: -1,
		children: [/* @__PURE__ */ jsxs("div", {
			className: "flex min-h-11 min-w-0 flex-none items-center gap-2 border-b border-border px-3 py-2.5",
			children: [
				/* @__PURE__ */ jsxs("div", {
					className: "flex min-w-0 flex-[1_1_auto] items-baseline gap-1.5 overflow-hidden text-xs whitespace-nowrap text-ellipsis text-muted-foreground",
					children: [/* @__PURE__ */ jsxs("span", {
						className: "flex-none font-mono text-[10.5px] text-muted-foreground",
						children: ["#", item.number]
					}), /* @__PURE__ */ jsx("span", {
						className: "truncate",
						children: item.project
					})]
				}),
				/* @__PURE__ */ jsx(IconButton, {
					label: "Reload from disk",
					icon: /* @__PURE__ */ jsx(RefreshCw, {}),
					disabled: busy,
					onClick: () => actions.reload()
				}),
				/* @__PURE__ */ jsx(IconButton, {
					label: "Close",
					tooltip: "Close (Esc)",
					icon: /* @__PURE__ */ jsx(X$1, {}),
					onClick: () => actions.close()
				})
			]
		}), /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-body pi-kanban-detail-body grid grid-cols-[minmax(0,1fr)_232px] items-start gap-0 overflow-y-auto bg-[linear-gradient(to_left,var(--bg)_232px,var(--border)_232px,var(--border)_233px,transparent_233px)] p-0 max-[820px]:grid-cols-1 max-[820px]:bg-none max-[820px]:pb-[calc(96px+env(safe-area-inset-bottom,0px))]",
			children: [/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-article flex min-w-0 flex-col gap-[18px] px-7 pt-[22px] pb-8 text-[13px] leading-[1.55] max-[820px]:gap-4 max-[820px]:p-[16px_16px_24px] max-[640px]:p-[14px_12px_20px]",
				children: [
					/* @__PURE__ */ jsxs("h2", {
						className: "m-0 max-w-[560px] min-w-0",
						children: [edit === "title" ? /* @__PURE__ */ jsx(Input, {
							className: "pi-kanban-title-input -m-0.5 h-auto w-full max-w-[560px] rounded-sm border border-primary-border bg-secondary px-1.5 py-0.5 text-xl leading-[1.25] font-semibold text-foreground placeholder:text-faint focus:shadow-[0_0_0_2px_var(--accent-soft)] max-[820px]:h-10 max-[820px]:text-[18px]",
							autoFocus: true,
							"aria-label": "Title",
							value: editDraft,
							placeholder: "(untitled)",
							onChange: (event) => setEditDraft(event.target.value),
							onBlur: commitEdit,
							onKeyDown: (event) => {
								if (event.key === "Enter") {
									event.preventDefault();
									commitEdit();
								} else if (event.key === "Escape") {
									event.preventDefault();
									cancelEdit();
								}
							}
						}) : /* @__PURE__ */ jsx("button", {
							type: "button",
							className: `pi-kanban-detail-title block w-full -m-0.5 cursor-text rounded-sm border-0 bg-transparent p-0.5 text-left text-xl leading-[1.25] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere] transition-colors duration-100 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:text-[18px] ${item.title.length === 0 ? "font-medium text-faint" : "text-foreground"}`,
							"data-kb-field": "title",
							title: "Edit title",
							onClick: () => beginEdit("title", item.title),
							children: item.title || "(untitled)"
						}), formError !== null && edit === "title" && /* @__PURE__ */ jsx("span", {
							className: "text-[11px] text-warning",
							children: formError
						})]
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-detail-meta -mt-2 flex flex-wrap items-center gap-1.5 max-[820px]:fixed max-[820px]:inset-x-0 max-[820px]:bottom-0 max-[820px]:z-40 max-[820px]:m-0 max-[820px]:flex-nowrap max-[820px]:border-t max-[820px]:border-border max-[820px]:bg-card max-[820px]:px-2.5 max-[820px]:py-2 max-[820px]:pb-[calc(8px+env(safe-area-inset-bottom,0px))] max-[640px]:px-2",
						children: [
							mine ? /* @__PURE__ */ jsx(Btn, {
								variant: "ghost",
								className: "max-[820px]:h-11 max-[820px]:flex-none max-[820px]:border max-[820px]:border-border max-[820px]:bg-secondary max-[820px]:px-3",
								disabled: busy,
								onClick: () => actions.release(),
								children: "Release"
							}) : /* @__PURE__ */ jsx(Btn, {
								variant: "ghost",
								className: "max-[820px]:h-11 max-[820px]:flex-none max-[820px]:border max-[820px]:border-border max-[820px]:bg-secondary max-[820px]:px-3",
								disabled: busy,
								onClick: () => actions.claim(),
								children: "Claim"
							}),
							/* @__PURE__ */ jsx("span", { className: "min-w-0 flex-[1_1_auto]" }),
							item.archived === true && /* @__PURE__ */ jsx(Badge, {
								variant: "secondary",
								className: "h-[22px] flex-none rounded-full border-0 bg-[var(--bg-active)] px-[7px] py-0 text-[10.5px] font-semibold text-muted-foreground",
								title: "closed (archived)",
								children: "closed"
							}),
							/* @__PURE__ */ jsx(Btn, {
								variant: "ghost",
								className: "max-[820px]:h-11 max-[820px]:flex-none max-[820px]:border max-[820px]:border-border max-[820px]:bg-secondary max-[820px]:px-3",
								disabled: busy,
								title: item.archived === true ? "Reopen this item (unarchive it)" : "Close this item (hide it from the board)",
								onClick: () => actions.setArchived(item.archived !== true),
								children: item.archived === true ? "Reopen" : "Close"
							}),
							/* @__PURE__ */ jsx(Btn, {
								variant: "ghost",
								className: "text-destructive-foreground hover:bg-destructive-soft hover:text-destructive-foreground max-[820px]:h-11 max-[820px]:flex-none max-[820px]:border max-[820px]:border-border max-[820px]:bg-secondary max-[820px]:px-3",
								ref: deleteTriggerRef,
								disabled: busy || deleting,
								title: "Delete this item for good…",
								onClick: openDeleteConfirm,
								children: "Delete…"
							})
						]
					}),
					confirmDelete && /* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-confirm flex max-w-[560px] min-w-0 flex-col gap-2 rounded-sm border border-destructive-border bg-destructive-soft px-3 py-2.5",
						role: "alert",
						children: [
							/* @__PURE__ */ jsxs("span", {
								className: "text-[12.5px] font-bold text-foreground [overflow-wrap:anywhere]",
								children: [
									"Delete #",
									item.number,
									" “",
									item.title,
									"” for good?"
								]
							}),
							/* @__PURE__ */ jsx("p", {
								className: "m-0 text-xs leading-[1.55] text-muted-foreground [overflow-wrap:anywhere]",
								children: "The item and its comments are deleted, and every child, link and reference to it is cleaned up. This can not be undone."
							}),
							item.archived !== true && /* @__PURE__ */ jsx("p", {
								className: "text-[11px] text-warning",
								children: "Not closed yet — deleting it anyway sends force."
							}),
							deleteError !== null && /* @__PURE__ */ jsx("p", {
								className: "text-[11px] text-warning",
								children: deleteError
							}),
							/* @__PURE__ */ jsxs("div", {
								className: "flex min-w-0 flex-wrap items-center justify-end gap-1.5",
								children: [/* @__PURE__ */ jsx(Btn, {
									variant: "outline",
									autoFocus: true,
									ref: cancelDeleteRef,
									onClick: cancelDeleteConfirm,
									children: "Cancel"
								}), /* @__PURE__ */ jsx(Btn, {
									variant: "destructive",
									disabled: busy || deleting,
									onClick: () => void deleteNow(),
									children: deleting ? "Deleting…" : item.archived === true ? "Delete item" : "Delete anyway"
								})]
							})
						]
					}),
					/* @__PURE__ */ jsx("div", {
						className: "pi-kanban-desc group/desc relative max-w-[560px] min-w-0",
						children: edit === "description" ? /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Textarea, {
							className: "pi-kanban-desc-textarea field-sizing-fixed min-h-40 w-full resize-y rounded-sm border border-primary-border bg-secondary px-3 py-2.5 text-[13px] leading-[1.6] text-foreground placeholder:text-faint focus:shadow-[0_0_0_2px_var(--accent-soft)] max-[820px]:text-base",
							autoFocus: true,
							"aria-label": "Description",
							value: editDraft,
							placeholder: "Add context, acceptance criteria, links… (markdown)",
							onChange: (event) => setEditDraft(event.target.value),
							onKeyDown: (event) => {
								if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
									event.preventDefault();
									commitEdit();
								} else if (event.key === "Escape") {
									event.preventDefault();
									cancelEdit();
								}
							}
						}), /* @__PURE__ */ jsxs("div", {
							className: "mt-2 flex min-w-0 items-center gap-1.5",
							children: [
								/* @__PURE__ */ jsx(Btn, {
									variant: "default",
									disabled: busy,
									onClick: commitEdit,
									children: "Save"
								}),
								/* @__PURE__ */ jsx(Btn, {
									variant: "outline",
									disabled: busy,
									onClick: cancelEdit,
									children: "Cancel"
								}),
								/* @__PURE__ */ jsx("span", {
									className: "text-[10.5px] text-faint",
									children: "Ctrl+Enter saves · Esc cancels"
								})
							]
						})] }) : /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("div", {
							className: "pi-kanban-desc-actions absolute -top-1 right-0 flex gap-1 opacity-0 transition-opacity duration-100 group-focus-within/desc:opacity-100 group-hover/desc:opacity-100 max-[820px]:opacity-100 [@media(hover:none)]:opacity-100",
							children: /* @__PURE__ */ jsx(Button, {
								type: "button",
								variant: "ghost",
								size: "icon-xs",
								className: "size-6 rounded-sm border border-border bg-card text-faint hover:border-input hover:bg-accent hover:text-foreground",
								"data-kb-field": "description",
								title: "Edit description",
								"aria-label": "Edit description",
								onClick: () => beginEdit("description", item.description ?? ""),
								children: /* @__PURE__ */ jsx(Pencil, { size: 11 })
							})
						}), item.description.trim().length === 0 ? /* @__PURE__ */ jsxs("button", {
							type: "button",
							className: "pi-kanban-desc-empty flex w-full cursor-pointer items-center gap-[7px] rounded-sm border border-dashed border-border bg-transparent p-3 text-left text-[13px] text-faint hover:border-input hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:text-base",
							onClick: () => beginEdit("description", ""),
							children: [/* @__PURE__ */ jsx(Pencil, { size: 11 }), "No description — add one"]
						}) : /* @__PURE__ */ jsx(Markdown, { text: item.description })] })
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-dc-section flex max-w-[560px] min-w-0 flex-col gap-2",
						children: [
							/* @__PURE__ */ jsxs("div", {
								className: SECTION_TITLE,
								children: ["Children", progress.total > 0 && /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Progress, {
									className: `${PROGRESS} [&>[data-slot=progress-indicator]]:bg-primary`,
									value: progressPct,
									title: `${progress.done}/${progress.total} done`,
									"aria-label": `${progress.done} of ${progress.total} children done`
								}), /* @__PURE__ */ jsxs("span", {
									className: "text-[10.5px] text-faint",
									children: [
										progress.done,
										"/",
										progress.total
									]
								})] })]
							}),
							data.childItems.length === 0 ? /* @__PURE__ */ jsx("span", {
								className: "text-[10.5px] text-faint",
								children: "No child items."
							}) : /* @__PURE__ */ jsx("div", {
								className: "flex min-w-0 flex-col gap-1",
								children: data.childItems.map((child) => /* @__PURE__ */ jsxs("div", {
									className: LIST_ROW,
									children: [
										/* @__PURE__ */ jsxs(Btn, {
											variant: "outline",
											size: "sm",
											className: "h-6 px-1.5 text-[11px]",
											title: "Open this item",
											onClick: () => actions.openItem(item.project, child.number),
											children: ["#", child.number]
										}),
										/* @__PURE__ */ jsx("span", {
											className: "min-w-0 flex-[1_1_auto]",
											title: child.title,
											children: child.title || "(untitled)"
										}),
										/* @__PURE__ */ jsx(IconButton, {
											label: `Remove #${child.number} as a child`,
											tooltip: "Remove the parent link",
											icon: /* @__PURE__ */ jsx(X$1, { size: 12 }),
											size: "icon-sm",
											className: "text-destructive-foreground hover:bg-destructive-soft hover:text-destructive-foreground",
											disabled: busy,
											onClick: () => actions.removeChild(child.number)
										})
									]
								}, child.number))
							}),
							adding === "child" ? /* @__PURE__ */ jsxs("div", {
								className: `pi-kanban-composer-row ${ROW}`,
								children: [
									/* @__PURE__ */ jsx(Input, {
										className: DRAWER_INPUT,
										autoFocus: true,
										value: childDraft,
										placeholder: "item # to adopt",
										"aria-label": "Child item number",
										size: 10,
										inputMode: "numeric",
										onChange: (event) => setChildDraft(event.target.value),
										onKeyDown: (event) => {
											if (event.key === "Enter") {
												event.preventDefault();
												addChild();
											} else if (event.key === "Escape") {
												event.preventDefault();
												setFormError(null);
												setAdding(null);
											}
										}
									}),
									/* @__PURE__ */ jsx(Btn, {
										variant: "outline",
										disabled: busy,
										onClick: addChild,
										children: "Add child"
									}),
									/* @__PURE__ */ jsx(Btn, {
										variant: "ghost",
										onClick: () => {
											setFormError(null);
											setAdding(null);
										},
										children: "Cancel"
									}),
									formError !== null && /* @__PURE__ */ jsx("span", {
										className: "text-[11px] text-warning",
										children: formError
									})
								]
							}) : /* @__PURE__ */ jsx(Btn, {
								variant: "ghost",
								className: "self-start",
								onClick: () => {
									setFormError(null);
									setAdding("child");
								},
								children: "+ Add child"
							})
						]
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-dc-section flex max-w-[560px] min-w-0 flex-col gap-2",
						children: [
							/* @__PURE__ */ jsxs("span", {
								className: SECTION_TITLE,
								children: ["Comments", /* @__PURE__ */ jsx(Badge, {
									variant: "secondary",
									className: "pi-kanban-col-count h-4 min-w-4 flex-none justify-center rounded-full border-0 bg-[var(--bg-active)] px-[5px] py-0 text-[10px] font-semibold text-muted-foreground tabular-nums",
									children: item.comments
								})]
							}),
							data.view.comments.length === 0 ? /* @__PURE__ */ jsx("span", {
								className: "text-xs text-faint",
								children: "No comments yet."
							}) : /* @__PURE__ */ jsx("div", {
								className: "flex min-w-0 flex-col gap-1",
								children: data.view.comments.map((comment, index) => /* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-comment flex min-w-0 gap-2.5 border-t border-border pt-3 first:border-t-0",
									children: [/* @__PURE__ */ jsx(Avatar, {
										className: "size-6 flex-none after:hidden",
										title: comment.actor.id,
										children: /* @__PURE__ */ jsx(AvatarFallback, {
											className: `text-[11px] font-bold ${comment.actor.id === meId ? "bg-primary-soft text-primary" : "bg-[var(--bg-active)] text-muted-foreground"}`,
											children: avatarInitial(comment.actor.id)
										})
									}), /* @__PURE__ */ jsxs("div", {
										className: "flex min-w-0 flex-[1_1_auto] flex-col gap-1",
										children: [/* @__PURE__ */ jsxs("div", {
											className: "flex min-w-0 items-baseline gap-1.5 text-[11px] text-faint max-[820px]:text-[11.5px]",
											children: [/* @__PURE__ */ jsx("span", {
												className: "text-[12.5px] font-semibold text-foreground max-[820px]:text-[13px]",
												title: comment.actor.id,
												children: comment.actor.name
											}), /* @__PURE__ */ jsx("span", {
												title: isoDateTime(comment.ts),
												children: formatAgo(comment.ts, now)
											})]
										}), /* @__PURE__ */ jsx("div", {
											className: "min-w-0",
											children: /* @__PURE__ */ jsx(Markdown, { text: comment.body })
										})]
									})]
								}, `${comment.ts}-${index}`))
							}),
							/* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-composer flex max-w-[560px] min-w-0 flex-col gap-1.5",
								children: [/* @__PURE__ */ jsx(Textarea, {
									className: "min-h-[72px] resize-y text-[12.5px] max-[820px]:min-h-[88px] max-[820px]:text-base",
									value: commentDraft,
									"aria-label": "Comment",
									placeholder: "Write a comment… (Ctrl+Enter)",
									enterKeyHint: "enter",
									onFocus: (event) => {
										const node = event.currentTarget;
										window.setTimeout(() => node.scrollIntoView({
											block: "center",
											behavior: "smooth"
										}), 260);
									},
									onChange: (event) => setCommentDraft(event.target.value),
									onKeyDown: (event) => {
										if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
											event.preventDefault();
											submitComment();
										}
									}
								}), /* @__PURE__ */ jsxs("div", {
									className: `pi-kanban-composer-row ${ROW}`,
									children: [/* @__PURE__ */ jsx(Btn, {
										variant: "default",
										disabled: busy || commentDraft.trim().length === 0,
										onClick: submitComment,
										children: busy ? "Commenting…" : "Comment"
									}), /* @__PURE__ */ jsx("span", {
										className: "text-[10.5px] text-faint",
										children: "Ctrl+Enter sends"
									})]
								})]
							})
						]
					}),
					/* @__PURE__ */ jsxs(Collapsible, {
						className: "pi-kanban-details group/details flex max-w-[560px] min-w-0 flex-col gap-2",
						children: [/* @__PURE__ */ jsx(CollapsibleTrigger, {
							asChild: true,
							children: /* @__PURE__ */ jsxs(Button, {
								type: "button",
								variant: "ghost",
								size: "xs",
								className: DETAILS_SUMMARY,
								children: [
									/* @__PURE__ */ jsx(ChevronRight, {
										className: "size-3 transition-transform duration-100 group-data-[state=open]/details:rotate-90",
										"aria-hidden": "true"
									}),
									"History",
									/* @__PURE__ */ jsx("span", {
										className: "text-[10.5px] text-faint normal-case",
										children: events.length
									})
								]
							})
						}), /* @__PURE__ */ jsx(CollapsibleContent, {
							className: "flex min-w-0 flex-col gap-1",
							children: events.length === 0 ? /* @__PURE__ */ jsx("span", {
								className: "text-[10.5px] text-faint",
								children: "No history yet."
							}) : events.map((event, index) => /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-event flex min-w-0 gap-1.5",
								children: [/* @__PURE__ */ jsx("span", {
									className: "flex-none text-muted-foreground",
									title: event.actor.id,
									children: event.actor.name
								}), /* @__PURE__ */ jsxs("span", {
									className: "min-w-0 [overflow-wrap:anywhere]",
									children: [
										eventSummary(event),
										" · ",
										formatAgo(event.ts, now)
									]
								})]
							}, `${event.ts}-${event.rev}-${index}`))
						})]
					})
				]
			}), /* @__PURE__ */ jsx("div", {
				className: RAIL,
				children: /* @__PURE__ */ jsxs(Collapsible, {
					className: "group/railprops flex min-w-0 flex-col",
					open: showRailBody,
					onOpenChange: (next) => setRailOpen(next),
					children: [/* @__PURE__ */ jsx(CollapsibleTrigger, {
						asChild: true,
						children: /* @__PURE__ */ jsxs(Button, {
							type: "button",
							variant: "ghost",
							size: "xs",
							className: RAIL_SUMMARY,
							children: [
								/* @__PURE__ */ jsx(ChevronRight, {
									className: "size-3 transition-transform duration-100 group-data-[state=open]/railprops:rotate-90",
									"aria-hidden": "true"
								}),
								"Properties",
								/* @__PURE__ */ jsx("span", {
									className: "text-[10.5px] text-faint normal-case",
									children: railSummary
								})
							]
						})
					}), /* @__PURE__ */ jsxs(CollapsibleContent, {
						className: RAIL_BODY,
						children: [
							railSection("assignees", "Assignees", /* @__PURE__ */ jsx(IconButton, {
								label: "Edit assignees",
								icon: /* @__PURE__ */ jsx(Pencil, {}),
								size: "icon-sm",
								className: RAIL_EDIT,
								"data-kb-field": "assignees",
								"data-kb-pop-toggle": "assignees",
								"aria-haspopup": "dialog",
								"aria-controls": pop === "assignees" ? "pi-kanban-pop-assignees" : void 0,
								"aria-expanded": pop === "assignees",
								onClick: () => openPop("assignees")
							}), /* @__PURE__ */ jsxs(Fragment, { children: [item.assignees.map((assignee) => /* @__PURE__ */ jsxs("button", {
								type: "button",
								className: `${CHIP_BTN}${assignee === meId ? " border-primary-border bg-primary-soft text-primary" : ""}`,
								"data-kb-pop-toggle": "assignees",
								title: `${assignee} — edit assignees`,
								"aria-haspopup": "dialog",
								"aria-controls": pop === "assignees" ? "pi-kanban-pop-assignees" : void 0,
								onClick: () => openPop("assignees"),
								children: [/* @__PURE__ */ jsx(Avatar, {
									className: "size-3.5 flex-none after:hidden",
									children: /* @__PURE__ */ jsx(AvatarFallback, {
										className: "bg-[var(--bg-active)] text-[8px] font-bold text-muted-foreground",
										children: avatarInitial(assignee)
									})
								}), shortActor(assignee)]
							}, assignee)), item.assignees.length === 0 && /* @__PURE__ */ jsx("button", {
								type: "button",
								className: `${EDITABLE} empty`,
								"data-kb-pop-toggle": "assignees",
								"aria-label": "Assignees",
								title: "Edit assignees",
								"aria-haspopup": "dialog",
								"aria-controls": pop === "assignees" ? "pi-kanban-pop-assignees" : void 0,
								onClick: () => openPop("assignees"),
								children: /* @__PURE__ */ jsx("span", { children: "—" })
							})] })),
							railSection("labels", "Labels", /* @__PURE__ */ jsx(IconButton, {
								label: "Edit labels",
								icon: /* @__PURE__ */ jsx(Pencil, {}),
								size: "icon-sm",
								className: RAIL_EDIT,
								"data-kb-field": "labels",
								"data-kb-pop-toggle": "labels",
								"aria-haspopup": "dialog",
								"aria-controls": pop === "labels" ? "pi-kanban-pop-labels" : void 0,
								"aria-expanded": pop === "labels",
								onClick: () => openPop("labels")
							}), /* @__PURE__ */ jsxs(Fragment, { children: [item.labels.map((label) => /* @__PURE__ */ jsx("button", {
								type: "button",
								className: `${CHIP_BTN}${isScopedLabel(label) ? " gap-0 p-0" : ""}`,
								"data-kb-pop-toggle": "labels",
								title: `${label} — edit labels`,
								"aria-haspopup": "dialog",
								"aria-controls": pop === "labels" ? "pi-kanban-pop-labels" : void 0,
								onClick: () => openPop("labels"),
								children: /* @__PURE__ */ jsx(LabelChipBody, {
									label,
									tone: labelTone(label)
								})
							}, label)), item.labels.length === 0 && /* @__PURE__ */ jsx("button", {
								type: "button",
								className: `${EDITABLE} empty`,
								"data-kb-pop-toggle": "labels",
								"aria-label": "Labels",
								title: "Edit labels",
								"aria-haspopup": "dialog",
								"aria-controls": pop === "labels" ? "pi-kanban-pop-labels" : void 0,
								onClick: () => openPop("labels"),
								children: /* @__PURE__ */ jsx("span", { children: "—" })
							})] })),
							/* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-rail-related group/rail relative flex min-w-0 flex-col gap-1.5",
								children: [
									/* @__PURE__ */ jsxs("div", {
										className: "flex min-w-0 items-center gap-1",
										children: [/* @__PURE__ */ jsx("span", {
											className: "min-w-0 flex-[1_1_auto] text-[10px] font-bold tracking-[0.06em] text-faint uppercase",
											children: "Related"
										}), /* @__PURE__ */ jsx(IconButton, {
											label: "Link a related item",
											tooltip: "Link a related item",
											icon: /* @__PURE__ */ jsx(Plus, {}),
											size: "icon-sm",
											className: RAIL_EDIT,
											disabled: busy,
											"aria-expanded": adding === "link",
											onClick: () => {
												setFormError(null);
												setAdding(adding === "link" ? null : "link");
											}
										})]
									}),
									item.links.length === 0 ? /* @__PURE__ */ jsx("span", {
										className: "text-[10.5px] text-faint",
										children: "No linked items."
									}) : /* @__PURE__ */ jsx("div", {
										className: "flex min-w-0 flex-col gap-1",
										children: item.links.map((link) => /* @__PURE__ */ jsxs("div", {
											className: LIST_ROW,
											children: [
												/* @__PURE__ */ jsx(Badge, {
													variant: "secondary",
													className: LABEL_CHIP_PLAIN,
													children: link.type
												}),
												/* @__PURE__ */ jsxs(Btn, {
													variant: "outline",
													size: "sm",
													className: "h-6 px-1.5 text-[11px]",
													title: "Open the linked item",
													onClick: () => actions.openItem(item.project, link.item),
													children: ["#", link.item]
												}),
												/* @__PURE__ */ jsx("span", {
													className: "min-w-0 flex-[1_1_auto] truncate",
													title: link.title ?? "",
													children: link.title ?? "(missing item)"
												}),
												/* @__PURE__ */ jsx(IconButton, {
													label: `Remove the ${link.type} link to #${link.item}`,
													tooltip: "Remove this link",
													icon: /* @__PURE__ */ jsx(X$1, { size: 12 }),
													size: "icon-sm",
													className: "text-destructive-foreground hover:bg-destructive-soft hover:text-destructive-foreground",
													disabled: busy,
													onClick: () => actions.unlink(link.type, link.item)
												})
											]
										}, `${link.type}:${link.item}`))
									}),
									adding === "link" && /* @__PURE__ */ jsxs("div", {
										className: `pi-kanban-composer-row ${ROW}`,
										children: [
											/* @__PURE__ */ jsx(Input, {
												className: DRAWER_INPUT,
												value: linkType,
												title: "Link type (related, blocks, dup…)",
												"aria-label": "Link type",
												size: 7,
												onChange: (event) => setLinkType(event.target.value)
											}),
											/* @__PURE__ */ jsx(Input, {
												className: DRAWER_INPUT,
												autoFocus: true,
												value: linkDraft,
												placeholder: "item #",
												"aria-label": "Related item number",
												size: 7,
												inputMode: "numeric",
												onChange: (event) => setLinkDraft(event.target.value),
												onKeyDown: (event) => {
													if (event.key === "Enter") {
														event.preventDefault();
														addLink();
													} else if (event.key === "Escape") {
														event.preventDefault();
														setFormError(null);
														setAdding(null);
													}
												}
											}),
											/* @__PURE__ */ jsx(Btn, {
												variant: "outline",
												disabled: busy,
												onClick: addLink,
												children: "Link"
											}),
											/* @__PURE__ */ jsx(Btn, {
												variant: "ghost",
												onClick: () => {
													setFormError(null);
													setAdding(null);
												},
												children: "Cancel"
											}),
											formError !== null && /* @__PURE__ */ jsx("span", {
												className: "text-[11px] text-warning",
												children: formError
											})
										]
									})
								]
							}),
							/* @__PURE__ */ jsxs("div", {
								className: "group/rail relative flex min-w-0 flex-col gap-1.5",
								children: [
									/* @__PURE__ */ jsx("div", {
										className: "flex min-w-0 items-center gap-1",
										children: /* @__PURE__ */ jsx("span", {
											className: "min-w-0 flex-[1_1_auto] text-[10px] font-bold tracking-[0.06em] text-faint uppercase",
											children: "Fields"
										})
									}),
									/* @__PURE__ */ jsxs("div", {
										className: RAIL_ROWS,
										children: [
											/* @__PURE__ */ jsx("span", {
												className: RAIL_KEY,
												children: "Weight"
											}),
											editableValue("weight", "Weight", item.weight === void 0 ? "—" : String(item.weight), item.weight === void 0 ? "" : String(item.weight), {
												className: item.weight === void 0 ? " empty" : "",
												input: /* @__PURE__ */ jsx(Input, {
													className: INLINE_INPUT,
													autoFocus: true,
													inputMode: "decimal",
													"aria-label": "Weight",
													value: editDraft,
													placeholder: "—",
													onChange: (event) => setEditDraft(event.target.value),
													onBlur: commitEdit,
													onKeyDown: (event) => {
														if (event.key === "Enter") {
															event.preventDefault();
															commitEdit();
														} else if (event.key === "Escape") {
															event.preventDefault();
															cancelEdit();
														}
													}
												})
											}),
											/* @__PURE__ */ jsx("span", {
												className: RAIL_KEY,
												children: "Start"
											}),
											editableValue("startDate", "Start", item.startDate ?? "—", item.startDate ?? "", {
												className: (item.startDate ?? "").length === 0 ? " empty" : "",
												input: /* @__PURE__ */ jsx(Input, {
													className: INLINE_INPUT,
													autoFocus: true,
													type: "date",
													"aria-label": "Start date",
													value: editDraft,
													onChange: (event) => setEditDraft(event.target.value),
													onBlur: commitEdit,
													onKeyDown: (event) => {
														if (event.key === "Enter") {
															event.preventDefault();
															commitEdit();
														} else if (event.key === "Escape") {
															event.preventDefault();
															cancelEdit();
														}
													}
												})
											}),
											/* @__PURE__ */ jsx("span", {
												className: RAIL_KEY,
												children: "Due"
											}),
											editableValue("dueDate", "Due", dueLabel(item.dueDate, now), item.dueDate ?? "", {
												className: dueClass,
												title: item.dueDate === void 0 ? "Edit the due date" : `Edit the due date (${item.dueDate})`,
												input: /* @__PURE__ */ jsx(Input, {
													className: INLINE_INPUT,
													autoFocus: true,
													type: "date",
													"aria-label": "Due date",
													value: editDraft,
													onChange: (event) => setEditDraft(event.target.value),
													onBlur: commitEdit,
													onKeyDown: (event) => {
														if (event.key === "Enter") {
															event.preventDefault();
															commitEdit();
														} else if (event.key === "Escape") {
															event.preventDefault();
															cancelEdit();
														}
													}
												})
											}),
											/* @__PURE__ */ jsx("span", {
												className: RAIL_KEY,
												children: "Parent"
											}),
											edit === "parent" ? /* @__PURE__ */ jsx(Input, {
												className: INLINE_INPUT,
												autoFocus: true,
												inputMode: "numeric",
												"aria-label": "Parent item number",
												placeholder: "item #",
												value: editDraft,
												onChange: (event) => setEditDraft(event.target.value),
												onBlur: commitEdit,
												onKeyDown: (event) => {
													if (event.key === "Enter") {
														event.preventDefault();
														commitEdit();
													} else if (event.key === "Escape") {
														event.preventDefault();
														cancelEdit();
													}
												}
											}) : data.parentItem !== null ? /* @__PURE__ */ jsxs("div", {
												className: `pi-kanban-composer-row ${ROW}`,
												children: [/* @__PURE__ */ jsx("button", {
													type: "button",
													className: `group/editable ${EDITABLE}`,
													"data-kb-field": "parent",
													title: "Open the parent item",
													onClick: () => actions.openItem(item.project, data.parentItem.number),
													children: /* @__PURE__ */ jsxs("span", { children: [
														"#",
														data.parentItem.number,
														" ",
														data.parentItem.title || "(untitled)"
													] })
												}), /* @__PURE__ */ jsx(IconButton, {
													label: "Clear the parent",
													icon: /* @__PURE__ */ jsx(X$1, { size: 12 }),
													size: "icon-sm",
													className: "text-destructive-foreground hover:bg-destructive-soft hover:text-destructive-foreground",
													disabled: busy,
													onClick: () => actions.setParent(null)
												})]
											}) : /* @__PURE__ */ jsxs("button", {
												type: "button",
												className: `group/editable ${EDITABLE} empty`,
												"data-kb-field": "parent",
												"aria-label": "Parent",
												title: "Set a parent item",
												onClick: () => beginEdit("parent", ""),
												children: [/* @__PURE__ */ jsx("span", {
													className: "text-faint",
													children: "—"
												}), /* @__PURE__ */ jsx("i", {
													className: EDITABLE_HINT,
													"aria-hidden": "true",
													children: /* @__PURE__ */ jsx(Pencil, { size: 10 })
												})]
											})
										]
									}),
									formError !== null && edit !== null && edit !== "description" && edit !== "title" && /* @__PURE__ */ jsx("span", {
										className: "text-[11px] text-warning",
										children: formError
									})
								]
							}),
							/* @__PURE__ */ jsxs("div", {
								className: "border-t border-border pt-2.5 text-[11px] leading-[1.6] text-faint",
								children: [/* @__PURE__ */ jsxs("div", {
									title: isoDateTime(item.updatedAt),
									children: [
										"rev ",
										item.rev,
										" · updated ",
										formatAgo(item.updatedAt, now),
										" by ",
										item.updatedBy.name
									]
								}), /* @__PURE__ */ jsxs("div", {
									title: isoDateTime(item.createdAt),
									children: [
										"created ",
										formatAgo(item.createdAt, now),
										" by ",
										item.createdBy.name
									]
								})]
							})
						]
					})]
				})
			})]
		})]
	});
}
function resolveDropTarget(board, x, y, draggedKey) {
	if (!board) return null;
	const columns = Array.from(board.querySelectorAll("[data-kanban-column]"));
	if (columns.length === 0) return null;
	let best = null;
	for (const element of columns) {
		const rect = element.getBoundingClientRect();
		const distance = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
		if (best === null || distance < best.distance) best = {
			element,
			distance
		};
	}
	if (best === null) return null;
	const column = best.element.dataset.kanbanColumn ?? "";
	if (column.length === 0) return null;
	const cards = Array.from(best.element.querySelectorAll("[data-kanban-card]")).filter((card) => card.dataset.kanbanCard !== draggedKey);
	let index = cards.length;
	for (let position = 0; position < cards.length; position += 1) {
		const rect = cards[position].getBoundingClientRect();
		if (y < rect.top + rect.height / 2) {
			index = position;
			break;
		}
	}
	return {
		column,
		index
	};
}
/** The midpoint x of every rendered column (the reorder drop geometry). */
function columnMidpoints(board) {
	if (board === null) return [];
	const out = [];
	for (const element of Array.from(board.querySelectorAll("[data-kanban-column]"))) {
		const id = element.dataset.kanbanColumn ?? "";
		if (id.length === 0) continue;
		const rect = element.getBoundingClientRect();
		const kind = element.dataset.kanbanList ?? "label";
		out.push({
			id,
			kind,
			mid: rect.left + rect.width / 2
		});
	}
	return out;
}
/** The four empty screens (no projects / unknown project / no items / filtered out). */
function EmptyState({ icon, title, children, action }) {
	return /* @__PURE__ */ jsxs(Empty, {
		className: "pi-kanban-empty min-h-0 flex-[1_1_auto] justify-center gap-2 overflow-y-auto px-4 py-8 text-muted-foreground [&_code]:rounded-sm [&_code]:bg-[var(--bg-active)] [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[11px] [&_code]:text-foreground [&_p]:m-0 [&_p]:max-w-[46ch]",
		children: [/* @__PURE__ */ jsxs(EmptyHeader, {
			className: "max-w-none gap-2",
			children: [
				/* @__PURE__ */ jsx(EmptyMedia, {
					className: "mb-0 text-faint opacity-75",
					"aria-hidden": "true",
					children: icon
				}),
				/* @__PURE__ */ jsx(EmptyTitle, {
					className: "font-semibold text-foreground",
					children: title
				}),
				/* @__PURE__ */ jsx(EmptyDescription, {
					className: "flex flex-col items-center gap-2 text-[13px] leading-[1.5]",
					children
				})
			]
		}), action !== void 0 && /* @__PURE__ */ jsx(EmptyContent, {
			className: "max-w-none flex-row flex-wrap justify-center gap-1.5",
			children: action
		})]
	});
}
/** Five skeleton columns for the first board load (cards ≈ real card height). */
const SKEL = "pi-kanban-skel block rounded-xs bg-[var(--bg-active)] animate-[pi-kanban-pulse_1.4s_ease-in-out_infinite]";
function BoardSkeleton() {
	return /* @__PURE__ */ jsx("div", {
		className: "pi-kanban-board flex min-h-0 flex-[1_1_auto] items-stretch gap-2.5 overflow-x-auto overflow-y-hidden p-3 max-[820px]:gap-2 max-[820px]:p-[10px_8px_12px]",
		"data-kanban-loading": "",
		"aria-hidden": "true",
		children: [
			0,
			1,
			2,
			3,
			4
		].map((column) => /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-col flex max-w-[var(--kb-col-w)] min-w-0 flex-[0_0_var(--kb-col-w)] flex-col rounded-xl border border-border bg-secondary dark:bg-card",
			children: [/* @__PURE__ */ jsxs("div", {
				className: "flex min-w-0 flex-none items-center gap-[7px] p-[9px_10px_7px]",
				children: [/* @__PURE__ */ jsx(ToneDot, { tone: "dim" }), /* @__PURE__ */ jsx(Skeleton, {
					className: SKEL,
					style: {
						width: 64,
						height: 10
					}
				})]
			}), /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-col-items flex min-h-0 flex-[1_1_auto] flex-col gap-1.5 overflow-y-auto p-[0_8px_8px]",
				children: [
					0,
					1,
					2
				].map((card) => /* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-card pointer-events-none flex min-h-[66px] flex-col gap-[5px] rounded-[var(--kb-radius-card)] border border-border bg-card p-[9px_10px] shadow-none dark:bg-secondary",
					children: [
						/* @__PURE__ */ jsx(Skeleton, {
							className: SKEL,
							style: {
								width: 36,
								height: 9
							}
						}),
						/* @__PURE__ */ jsx(Skeleton, {
							className: SKEL,
							style: {
								width: "85%",
								height: 11
							}
						}),
						/* @__PURE__ */ jsx(Skeleton, {
							className: SKEL,
							style: {
								width: "55%",
								height: 9
							}
						})
					]
				}, card))
			})]
		}, column))
	});
}
/**
* Swallow the one `click` a touch gesture still emits when the finger lifts
* over whatever now sits at that point — the move sheet's rows are mounted
* under a resting finger, and the lift would otherwise "click" one of them and
* silently move (or delete) the item.
*
* The guard is armed on release and disarms itself on the first click, after
* 600ms, or — the important part — as soon as a NEW touch starts, so a real tap
* right after the sheet opens is never eaten. It listens in the capture phase,
* before React's root handler can see the event.
*/
function swallowLiftClick() {
	let timer = 0;
	function disarm() {
		window.removeEventListener("click", swallow, true);
		window.removeEventListener("pointerdown", disarm, true);
		window.removeEventListener("touchstart", disarm, true);
		if (timer !== 0) window.clearTimeout(timer);
		timer = 0;
	}
	function swallow(event) {
		event.preventDefault();
		event.stopPropagation();
		disarm();
	}
	timer = window.setTimeout(disarm, 600);
	window.addEventListener("click", swallow, true);
	window.addEventListener("pointerdown", disarm, true);
	window.addEventListener("touchstart", disarm, true);
}
/** A CSS media query as a boolean (the mobile board layout is the only user). */
function useMediaQuery(query) {
	const [matches, setMatches] = useState(() => typeof window === "undefined" ? false : window.matchMedia(query).matches);
	useEffect(() => {
		const list = window.matchMedia(query);
		const sync = () => setMatches(list.matches);
		sync();
		list.addEventListener("change", sync);
		return () => list.removeEventListener("change", sync);
	}, [query]);
	return matches;
}
function KanbanPanel({ plugin, host }) {
	const [selected, setSelected] = useState("");
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const [assigneeFilter, setAssigneeFilter] = useState("");
	const [labelFilter, setLabelFilter] = useState("");
	const [showClosedLocal, setShowClosedLocal] = useState(false);
	const [listMenuOpen, setListMenuOpen] = useState(false);
	/** the Add list picker (GitLab's "Add list": a label list for a project label) */
	const [addListOpen, setAddListOpen] = useState(false);
	const [payload, setPayload] = useState(null);
	const [error, setError] = useState(null);
	const [notice, setNotice] = useState(null);
	const [busy, setBusy] = useState(false);
	const [detail, setDetail] = useState(null);
	const [cardDelete, setCardDelete] = useState(null);
	const [cardDeleteError, setCardDeleteError] = useState(null);
	const [confirmInDrawer, setConfirmInDrawer] = useState(false);
	const [draftDirty, setDraftDirty] = useState(false);
	/** labels preselected by a list header `+` (`labels: [column.label]`) */
	const [newItemPreset, setNewItemPreset] = useState({ labels: [] });
	const [itemData, setItemData] = useState(null);
	const [itemError, setItemError] = useState(null);
	const [form, setForm] = useState(null);
	const [base, setBase] = useState(null);
	const [drag, setDrag] = useState(null);
	const [now, setNow] = useState(() => Date.now());
	const mobile = useMediaQuery(MOBILE_QUERY);
	/** the column the column strip highlights (follows a swipe, set by a tab tap) */
	const [activeColumn, setActiveColumn] = useState(0);
	/** the move sheet: which item it is asking about */
	const [sheet, setSheet] = useState(null);
	/** the filters sheet (the toolbar's row 2 shown as a bottom sheet) */
	const [filtersOpen, setFiltersOpen] = useState(false);
	const boardRef = useRef(null);
	const sheetRef = useRef(null);
	const navRef = useRef(null);
	const filtersRef = useRef(null);
	const filterBtnRef = useRef(null);
	/** rAF handle of the board's scroll handler (one state update per frame) */
	const scrollFrameRef = useRef(0);
	/** the `⋮` button that opened the move sheet: focus goes back there on close */
	const sheetTriggerRef = useRef(null);
	/** cancel handle of the running long-press (a touch drag replacement) */
	const pressCancelRef = useRef(null);
	/** timestamp of the last long press: the click it still emits must be swallowed */
	const longPressAtRef = useRef(0);
	const genRef = useRef(0);
	const lastPushRef = useRef(0);
	const dragRef = useRef(null);
	const lastDragEndRef = useRef(0);
	const payloadRef = useRef(null);
	const detailRef = useRef(null);
	/** `project#number` of a delete that is in flight: a pushed frame reloading it
	* must close the drawer without a second "is gone" toast. */
	const deletingRef = useRef(null);
	const hostRef = useRef(host);
	hostRef.current = host;
	payloadRef.current = payload;
	detailRef.current = detail;
	useEffect(() => {
		const timer = setTimeout(() => setQ(normalizeQuery(search)), SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [search]);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 3e4);
		return () => clearInterval(timer);
	}, []);
	const call = useCallback(async (method, params) => {
		try {
			const raw = await plugin.rpc.call(method, params);
			if (!isRecord(raw)) return {
				ok: false,
				code: "bad-response",
				error: "empty response"
			};
			if (raw.ok !== true) {
				const current = isRecord(raw.current) ? raw.current : void 0;
				return {
					ok: false,
					code: typeof raw.code === "string" ? raw.code : "rpc-failed",
					error: typeof raw.error === "string" ? raw.error : `${method} failed`,
					...current === void 0 ? {} : { current },
					...typeof raw.items === "number" ? { items: raw.items } : {}
				};
			}
			return raw;
		} catch (thrown) {
			return {
				ok: false,
				code: "rpc-error",
				error: errorText(thrown)
			};
		}
	}, [plugin]);
	const boardParams = useMemo(() => {
		const params = { scope: selected.length > 0 ? "project" : "all" };
		if (selected.length > 0) params.project = selected;
		const filter = {};
		if (q.length > 0) filter.q = q;
		if (assigneeFilter.length > 0) filter.assignee = assigneeFilter;
		if (labelFilter.length > 0) filter.label = labelFilter;
		if (showClosedLocal && selected.length === 0) filter.includeArchived = true;
		if (Object.keys(filter).length > 0) params.filter = filter;
		return params;
	}, [
		selected,
		q,
		assigneeFilter,
		labelFilter,
		showClosedLocal
	]);
	const fetchBoard = useCallback(async (generation) => {
		const reply = await call("board", boardParams);
		if (generation !== genRef.current) return;
		if (reply.ok !== true) {
			setError(reply.error);
			return;
		}
		const next = asBoardPayload(reply);
		if (next === null) {
			setError("unexpected board response");
			return;
		}
		setPayload(next);
		setError(null);
		lastPushRef.current = Date.now();
	}, [call, boardParams]);
	useEffect(() => {
		const generation = ++genRef.current;
		const query = { scope: selected.length > 0 ? "project" : "all" };
		if (selected.length > 0) query.project = selected;
		if (q.length > 0) query.q = q;
		if (assigneeFilter.length > 0) query.assignee = assigneeFilter;
		if (labelFilter.length > 0) query.label = labelFilter;
		if (showClosedLocal && selected.length === 0) query.includeArchived = "1";
		const connection = plugin.events.open("board", query);
		const off = connection.on("board", (data) => {
			if (generation !== genRef.current) return;
			const next = asBoardPayload(data);
			if (next === null) return;
			setPayload(next);
			setError(null);
			lastPushRef.current = Date.now();
		});
		fetchBoard(generation);
		return () => {
			off();
			connection.close();
		};
	}, [
		selected,
		q,
		assigneeFilter,
		labelFilter,
		showClosedLocal,
		plugin,
		fetchBoard
	]);
	useEffect(() => {
		const timer = setInterval(() => {
			if (Date.now() - lastPushRef.current > STALE_AFTER_MS) fetchBoard(genRef.current);
		}, STALE_CHECK_MS);
		return () => clearInterval(timer);
	}, [fetchBoard]);
	const detailKey = detail?.kind === "item" ? itemKeyOf(detail.project, detail.number) : null;
	const loadItem = useCallback(async (target, keepDraft) => {
		const reply = await call("item", {
			project: target.project,
			number: target.number
		});
		if (reply.ok !== true) {
			if (reply.code === "not-found") {
				const key = itemKeyOf(target.project, target.number);
				const current = detailRef.current;
				if (current !== null && current.kind === "item" && current.project === target.project && current.number === target.number) {
					setDetail(null);
					if (deletingRef.current !== key) hostRef.current.toast(`${key} is gone — it was deleted`, "info");
				}
				return;
			}
			setItemError(reply.error);
			return;
		}
		const data = reply;
		if (!isRecord(data.view) || !isRecord(data.view.item)) {
			setItemError("unexpected item response");
			return;
		}
		const values = formFromItem(data.view.item);
		setItemData(data);
		setItemError(null);
		setBase(values);
		if (!keepDraft) setForm(values);
		else setForm((current) => current ?? values);
	}, [call]);
	useEffect(() => {
		if (detail === null || detail.kind !== "item") {
			setItemData(null);
			setItemError(null);
			setForm(null);
			setBase(null);
			return;
		}
		const target = {
			project: detail.project,
			number: detail.number
		};
		setItemData(null);
		setItemError(null);
		setForm(null);
		setBase(null);
		loadItem(target, false);
	}, [detailKey, loadItem]);
	const frameSeq = payload?.seq ?? 0;
	useEffect(() => {
		if (detail === null || detail.kind !== "item") return;
		if (itemData === null) return;
		loadItem({
			project: detail.project,
			number: detail.number
		}, true);
	}, [
		detailKey,
		frameSeq,
		loadItem
	]);
	const reportFailure = useCallback((method, reply, options = {}) => {
		const text = `${method}: ${reply.error}`;
		setNotice(text);
		hostRef.current.toast(text, "error");
		if (reply.code === "conflict" && options.conflictReload === true && detailRef.current?.kind === "item") {
			const target = detailRef.current;
			loadItem({
				project: target.project,
				number: target.number
			}, false);
			fetchBoard(genRef.current);
		}
	}, [fetchBoard, loadItem]);
	const run = useCallback(async (method, params, options = {}) => {
		setBusy(true);
		const reply = await call(method, params);
		setBusy(false);
		if (reply.ok !== true) {
			reportFailure(method, reply, options);
			return null;
		}
		setNotice(null);
		fetchBoard(genRef.current);
		const target = detailRef.current;
		if (target !== null && target.kind === "item") loadItem({
			project: target.project,
			number: target.number
		}, true);
		return reply;
	}, [
		call,
		fetchBoard,
		loadItem,
		reportFailure
	]);
	const performMove = useCallback(async (item, plan) => {
		const params = {
			project: item.project,
			number: item.number,
			expectedRev: item.rev
		};
		if (plan.list === void 0) return false;
		params.list = plan.list;
		if (plan.order !== void 0) params.order = plan.order;
		return await run("move", params, { conflictReload: true }) !== null;
	}, [run]);
	/**
	* The List Options write: a project view persists the board config (so the
	* next load, another browser and the CLI agree — `projects.json` is watched,
	* so the SSE stream pushes the new frame by itself), the global overview has
	* no board to write and toggles its local closed fallback.
	*/
	const setClosedList = useCallback((next) => {
		if (selected.length > 0) {
			run("project_update", {
				project: selected,
				patch: { board: { showClosedList: next } }
			});
			return;
		}
		setShowClosedLocal(next);
	}, [run, selected]);
	const setOpenList = useCallback((next) => {
		if (selected.length === 0) return;
		run("project_update", {
			project: selected,
			patch: { board: { showOpenList: next } }
		});
	}, [run, selected]);
	/** The label lists of the board on screen, in board order (`Open`/`Closed` dropped). */
	const currentLists = useCallback(() => labelListsOf(payloadRef.current?.board.columns ?? []), []);
	/**
	* The board-config list write: Add list / Remove list / a reorder all send the
	* WHOLE `board.lists` array (`project_update { patch: { board: { lists } } }`).
	* The items are untouched — a removed list only disappears from the board, its
	* items keep their label (GitLab's board lists). The global overview renders
	* the union of every project's lists and has no board of its own, so the write
	* is refused there (returns false).
	*/
	const writeLists = useCallback(async (lists) => {
		if (lists === null || selected.length === 0) return false;
		return await run("project_update", {
			project: selected,
			patch: { board: { lists: boardListPatch(lists) } }
		}) !== null;
	}, [run, selected]);
	/** Add a label list at the end of the board (a label that already has a list is a no-op). */
	const addList = useCallback((label) => {
		const next = addLabelList(currentLists(), label);
		if (next === null) return;
		if (selected.length === 0) {
			setNotice("Lists belong to a project — select a project to add one");
			return;
		}
		setAddListOpen(false);
		writeLists(next).then((saved) => {
			if (saved) hostRef.current.toast(`Added the ${label} list`, "success");
		});
	}, [
		currentLists,
		selected,
		writeLists
	]);
	/** Remove a label list from the board (its items keep their labels). */
	const removeList = useCallback((id) => {
		const removed = currentLists().find((list) => list.id === id);
		const next = removeLabelList(currentLists(), id);
		if (next === null) return;
		if (selected.length === 0) {
			setNotice("Lists belong to a project — select a project to remove one");
			return;
		}
		writeLists(next).then((saved) => {
			if (saved) hostRef.current.toast(`Removed the ${removed?.name ?? id} list — its items keep their labels`, "success");
		});
	}, [
		currentLists,
		selected,
		writeLists
	]);
	/** Move a label list to `index` among the label lists (the same write the drag makes). */
	const reorderList = useCallback((id, index) => {
		const next = moveLabelList(currentLists(), id, index);
		if (next === null) return;
		if (selected.length === 0) {
			setNotice("List order belongs to a project — select a project to change it");
			return;
		}
		writeLists(next);
	}, [
		currentLists,
		selected,
		writeLists
	]);
	/**
	* Delete an item for good through the `delete` RPC. A closed item goes as it
	* is; anything else sends `force: true` (the confirmations say so first).
	* Returns the failure to render inline, or null when the item is gone — then
	* the board is refetched and a drawer showing that item closes.
	*/
	const performDelete = useCallback(async (item) => {
		const key = itemKeyOf(item.project, item.number);
		const params = {
			project: item.project,
			number: item.number,
			expectedRev: item.rev
		};
		if (item.archived !== true) params.force = true;
		deletingRef.current = key;
		setBusy(true);
		const reply = await call("delete", params);
		setBusy(false);
		if (reply.ok !== true) {
			deletingRef.current = null;
			reportFailure("delete", reply, { conflictReload: true });
			return reply;
		}
		const current = detailRef.current;
		if (current !== null && current.kind === "item" && current.project === item.project && current.number === item.number) setDetail(null);
		setCardDelete(null);
		setCardDeleteError(null);
		setNotice(null);
		fetchBoard(genRef.current);
		hostRef.current.toast(`Deleted ${key}`, "success");
		deletingRef.current = null;
		return null;
	}, [
		call,
		fetchBoard,
		reportFailure
	]);
	const dragEffectActive = drag !== null;
	useEffect(() => {
		if (!dragEffectActive) return;
		const onMove = (event) => {
			const current = dragRef.current;
			if (current === null) return;
			const dx = event.clientX - current.startX;
			const dy = event.clientY - current.startY;
			if (!(current.active || dx * dx + dy * dy > 36)) return;
			const board = boardRef.current;
			if (board !== null) {
				const rect = board.getBoundingClientRect();
				if (event.clientX < rect.left + AUTOSCROLL_EDGE_PX) board.scrollLeft -= AUTOSCROLL_STEP_PX;
				else if (event.clientX > rect.right - AUTOSCROLL_EDGE_PX) board.scrollLeft += AUTOSCROLL_STEP_PX;
			}
			if (current.kind === "column") {
				const next = {
					...current,
					active: true,
					x: event.clientX,
					y: event.clientY,
					index: columnDropIndex(columnMidpoints(board), current.id, event.clientX)
				};
				dragRef.current = next;
				setDrag(next);
				return;
			}
			const target = resolveDropTarget(board, event.clientX, event.clientY, current.key);
			const next = {
				...current,
				active: true,
				x: event.clientX,
				y: event.clientY,
				target
			};
			dragRef.current = next;
			setDrag(next);
		};
		const onUp = () => {
			const current = dragRef.current;
			dragRef.current = null;
			if (current !== null && current.active) lastDragEndRef.current = Date.now();
			setDrag(null);
			if (current === null || !current.active) return;
			if (current.kind === "column") {
				if (current.index !== null) reorderList(current.id, current.index);
				return;
			}
			if (current.target === null) return;
			const view = payloadRef.current;
			if (view === null) return;
			const dropTarget = current.target;
			if (dropTarget === null) return;
			const item = findItemInBoard(view.board, current.project, current.number);
			if (item === null) return;
			const column = view.board.columns.find((entry) => entry.id === dropTarget.column);
			if (column === void 0) {
				const text = `no list "${dropTarget.column}" on this board`;
				setNotice(text);
				hostRef.current.toast(text, "error");
				return;
			}
			const columnItems = column.items.map((entry) => ({
				project: entry.project,
				number: entry.number,
				order: entry.order
			}));
			const plan = planListMove({
				scope: view.scope,
				item: {
					project: item.project,
					number: item.number,
					order: item.order,
					labels: item.labels,
					...item.archived === true ? { archived: true } : {}
				},
				targetList: column,
				index: dropTarget.index,
				columnItems
			});
			if (!plan.ok) {
				setNotice(plan.error);
				hostRef.current.toast(plan.error, "error");
				return;
			}
			if (plan.noop) return;
			performMove(item, {
				list: column.id,
				...plan.order === void 0 ? {} : { order: plan.order }
			});
		};
		const onCancel = () => {
			const current = dragRef.current;
			dragRef.current = null;
			if (current !== null && current.active) lastDragEndRef.current = Date.now();
			setDrag(null);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
		};
	}, [
		dragEffectActive,
		performMove,
		reorderList
	]);
	/**
	* A finger has no drag: the browser cancels `pointermove` on a touch
	* pointer (and the board needs the horizontal pan for its own swipe), so a
	* press that rests on a card for 450ms and is then released opens the move
	* sheet. Desktop/pen drag is untouched.
	*
	* The sheet opens on the RELEASE, never on a timer while the finger is still
	* down: a row mounted under a resting finger would receive the click the
	* browser emits when that finger lifts (measured: it moved the item two
	* columns over and closed the sheet). The 450ms timer only arms the press;
	* `pointerup` opens it, and the lift's own click is swallowed.
	*/
	const startLongPress = useCallback((event, item) => {
		pressCancelRef.current?.();
		const startX = event.clientX;
		const startY = event.clientY;
		let timer = 0;
		/** the press has been held long enough: it opens on release now */
		let armed = false;
		const abort = () => {
			if (timer !== 0) window.clearTimeout(timer);
			timer = 0;
			armed = false;
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			window.removeEventListener("pointermove", slop);
			pressCancelRef.current = null;
		};
		const slop = (move) => {
			if (Math.abs(move.clientX - startX) > LONG_PRESS_SLOP_PX || Math.abs(move.clientY - startY) > LONG_PRESS_SLOP_PX) abort();
		};
		const open = () => {
			abort();
			longPressAtRef.current = Date.now();
			swallowLiftClick();
			if (typeof navigator.vibrate === "function") navigator.vibrate(8);
			sheetTriggerRef.current = null;
			setSheet({
				project: item.project,
				number: item.number
			});
		};
		function onUp() {
			if (armed) open();
			else abort();
		}
		function onCancel() {
			abort();
		}
		pressCancelRef.current = abort;
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		window.addEventListener("pointermove", slop);
		timer = window.setTimeout(() => {
			timer = 0;
			armed = true;
			if (typeof navigator.vibrate === "function") navigator.vibrate(8);
		}, LONG_PRESS_MS);
	}, []);
	const beginDrag = useCallback((event, item) => {
		if (event.button !== 0) return;
		if (event.pointerType === "touch") {
			startLongPress(event, item);
			return;
		}
		if (dragRef.current !== null) return;
		const next = {
			kind: "card",
			key: itemKeyOf(item.project, item.number),
			project: item.project,
			number: item.number,
			title: item.title,
			order: item.order,
			startX: event.clientX,
			startY: event.clientY,
			x: event.clientX,
			y: event.clientY,
			active: false,
			target: null
		};
		dragRef.current = next;
		setDrag(next);
	}, [startLongPress]);
	/**
	* Start dragging a LIST column by its header handle (the second drag kind).
	* Only a mouse/pen drags: a finger has none (`pointermove` is cancelled for
	* touch, and the board needs the horizontal pan for its own swipe), so the
	* column's `…` menu carries `Move list left` / `Move list right` instead.
	*/
	const beginColumnDrag = useCallback((event, column) => {
		if (event.button !== 0) return;
		if (event.pointerType === "touch") return;
		if (dragRef.current !== null) return;
		event.preventDefault();
		const next = {
			kind: "column",
			id: column.id,
			name: column.name,
			startX: event.clientX,
			startY: event.clientY,
			x: event.clientX,
			y: event.clientY,
			active: false,
			index: null
		};
		dragRef.current = next;
		setDrag(next);
	}, []);
	const moveByColumn = useCallback((item, delta) => {
		const view = payloadRef.current;
		if (view === null) return;
		const columns = view.board.columns.filter((column) => column.id !== "unknown");
		if (columns.length === 0) return;
		const currentId = currentListId(columns, item);
		const currentIndex = currentId === void 0 ? 0 : columns.findIndex((column) => column.id === currentId);
		const nextIndex = Math.max(0, Math.min(columns.length - 1, (currentIndex < 0 ? 0 : currentIndex) + delta));
		const target = columns[nextIndex];
		if (target === void 0 || nextIndex === currentIndex) return;
		const plan = listDropPlan(columns, target.id, item);
		if (plan === null) {
			setNotice(`no list "${target.id}" on this board`);
			return;
		}
		if (plan.noop) return;
		const key = itemKeyOf(item.project, item.number);
		const cardOpen = () => boardRef.current?.querySelector(`[data-kanban-card="${key}"] .pi-kanban-card-open`);
		const hadFocus = cardOpen() === document.activeElement;
		performMove(item, { list: target.id }).then(() => {
			if (!hadFocus) return;
			const refocus = () => {
				const active = document.activeElement;
				if (!(active === null || active === document.body || active instanceof HTMLElement && active.classList.contains("pi-kanban-card-open"))) return;
				cardOpen()?.focus();
			};
			refocus();
			setTimeout(refocus, 200);
		});
	}, [performMove]);
	const openItem = useCallback((project, number) => {
		setDetail({
			kind: "item",
			project,
			number
		});
	}, []);
	/** A click right after a drag — or right after the long press that opened the
	* move sheet — is the tail of that gesture, not an open request. */
	const openFromBoard = useCallback((project, number) => {
		if (Date.now() - lastDragEndRef.current < 400) return;
		if (Date.now() - longPressAtRef.current < 600) return;
		setDetail({
			kind: "item",
			project,
			number
		});
	}, []);
	const drawerActions = useMemo(() => {
		const item = itemData?.view.item;
		if (item === void 0) return {
			close: () => setDetail(null),
			openItem,
			setForm: () => {},
			save: () => {},
			moveToList: () => {},
			setAssignees: () => {},
			setLabels: () => {},
			setParent: () => {},
			addChild: () => {},
			removeChild: () => {},
			addComment: () => {},
			link: () => {},
			unlink: () => {},
			setArchived: () => {},
			remove: async () => null,
			claim: () => {},
			release: () => {},
			reload: () => {}
		};
		const target = {
			project: item.project,
			number: item.number
		};
		return {
			close: () => setDetail(null),
			openItem,
			setForm: (values) => setForm(values),
			save: (values) => {
				const current = values ?? form;
				if (current === null || base === null) return;
				const problem = validateForm(current);
				if (problem !== null) {
					setNotice(problem);
					return;
				}
				const patch = patchFromForm(base, current);
				if (Object.keys(patch).length === 0) return;
				run("update", {
					...target,
					patch,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			moveToList: (listId) => {
				performMove(item, { list: listId });
			},
			setAssignees: (next) => {
				run("update", {
					...target,
					patch: { assignees: next },
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			setLabels: (next) => {
				run("update", {
					...target,
					patch: { labels: next },
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			setParent: (parent) => {
				run("parent", {
					...target,
					parent,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			addChild: (number) => {
				run("parent", {
					project: item.project,
					number,
					parent: item.number
				});
			},
			removeChild: (number) => {
				run("parent", {
					project: item.project,
					number,
					parent: null
				});
			},
			addComment: (body) => {
				run("comment", {
					...target,
					body,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			link: (type, number) => {
				run("link", {
					...target,
					type,
					item: number,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			unlink: (type, number) => {
				run("unlink", {
					...target,
					type,
					item: number,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			setArchived: (archived) => {
				run("archive", {
					...target,
					archived,
					expectedRev: item.rev
				}).then((reply) => {
					if (reply !== null && archived) setDetail(null);
				});
			},
			remove: () => performDelete(item),
			claim: () => {
				run("claim", {
					...target,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			release: () => {
				run("release", {
					...target,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			reload: () => {
				loadItem(target, false);
				fetchBoard(genRef.current);
			}
		};
	}, [
		base,
		fetchBoard,
		form,
		itemData,
		loadItem,
		openItem,
		performDelete,
		performMove,
		run
	]);
	useEffect(() => {
		if (detail === null && cardDelete === null) return;
		const onKeyDown = (event) => {
			if (event.key !== "Escape") return;
			if (cardDelete !== null) {
				event.preventDefault();
				setCardDelete(null);
				setCardDeleteError(null);
				return;
			}
			if (confirmInDrawer) return;
			const inField = (node) => node instanceof HTMLElement && (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT");
			if (inField(event.target) || inField(document.activeElement)) return;
			setDetail(null);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [
		detail,
		cardDelete,
		confirmInDrawer
	]);
	const meId = payload?.actor.id ?? "";
	const projects = payload?.projects ?? [];
	const listOptions = listOptionsOf(payload);
	const globalView = selected.length === 0;
	/** the Closed list is showing (or, in the global view, the local fallback is on) */
	const closedShown = listOptions.showClosedList || globalView && showClosedLocal;
	const closedActionLabel = globalView ? "Show closed items" : "Show Closed list";
	const closedActionTitle = globalView ? "Global view: shows closed items in every list — select a project to use its Closed list" : "Show the Closed list";
	const filters = useMemo(() => ({
		q,
		assignee: assigneeFilter,
		label: labelFilter
	}), [
		q,
		assigneeFilter,
		labelFilter
	]);
	const activeFilters = activeFilterCount(filters);
	const labelOptions = useMemo(() => sortLabels(payload?.labels ?? []), [payload]);
	const stale = payload !== null && now - lastPushRef.current > STALE_AFTER_MS;
	const liveState = error !== null ? "err" : stale ? "stale" : "live";
	const liveLabel = liveState === "err" ? "offline" : liveState === "stale" ? "reconnecting" : "live";
	const drawerVisible = detail !== null && !(detail.kind === "new" && payload === null);
	const clearFilters = () => {
		setSearch("");
		setQ("");
		setAssigneeFilter("");
		setLabelFilter("");
	};
	const closeFilters = useCallback(() => {
		setFiltersOpen(false);
		filterBtnRef.current?.focus();
	}, []);
	/** scroll the board to a column and highlight its tab (the tab strip's click) */
	const jumpToColumn = useCallback((index) => {
		const board = boardRef.current;
		const count = payloadRef.current?.board.columns.length ?? 0;
		if (board === null || count <= 0) return;
		const target = Math.max(0, Math.min(count - 1, index));
		setActiveColumn(target);
		const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		board.scrollTo({
			left: columnScrollLeft({
				index: target,
				viewportWidth: window.innerWidth,
				columnCount: count
			}),
			behavior: reduced ? "auto" : "smooth"
		});
	}, []);
	/** a swipe moves the board: follow it with the column strip (rAF throttled) */
	const onBoardScroll = useCallback(() => {
		if (scrollFrameRef.current !== 0) return;
		scrollFrameRef.current = window.requestAnimationFrame(() => {
			scrollFrameRef.current = 0;
			const board = boardRef.current;
			const count = payloadRef.current?.board.columns.length ?? 0;
			if (board === null || count <= 0) return;
			const index = columnIndexFromScroll({
				scrollLeft: board.scrollLeft,
				viewportWidth: window.innerWidth,
				columnCount: count
			});
			setActiveColumn((current) => current === index ? current : index);
		});
	}, []);
	/** move an item from the sheet: the same `move` RPC as a drag, then toast + follow */
	const moveFromSheet = useCallback(async (item, target) => {
		if (target.disabled || target.current) return;
		const key = itemKeyOf(item.project, item.number);
		if (!await performMove(item, { list: target.id })) return;
		sheetTriggerRef.current = null;
		setSheet(null);
		hostRef.current.toast(`${key} → ${target.name}`, "success");
		const targetIndex = (payloadRef.current?.board.columns ?? []).findIndex((column) => column.id === target.id);
		if (targetIndex >= 0) jumpToColumn(targetIndex);
		if (targetIndex < 0) return;
		window.requestAnimationFrame(() => {
			const tabs = navRef.current?.querySelectorAll(".pi-kanban-cols-tab");
			if (tabs === void 0 || tabs.length === 0) return;
			const tab = tabs[Math.max(0, Math.min(tabs.length - 1, targetIndex))];
			if (document.activeElement === document.body || document.activeElement === null) tab?.focus({ preventScroll: true });
		});
	}, [jumpToColumn, performMove]);
	useEffect(() => {
		if (sheet === null) return;
		sheetRef.current?.focus();
		const onKeyDown = (event) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setSheet(null);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			const trigger = sheetTriggerRef.current;
			sheetTriggerRef.current = null;
			trigger?.focus({ preventScroll: true });
		};
	}, [sheet]);
	useEffect(() => {
		if (!filtersOpen) return;
		filtersRef.current?.focus();
		const onKeyDown = (event) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setFiltersOpen(false);
			filterBtnRef.current?.focus();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [filtersOpen]);
	useEffect(() => {
		if (sheet === null || payload === null) return;
		if (findItemInBoard(payload.board, sheet.project, sheet.number) === null) setSheet(null);
	}, [payload, sheet]);
	useEffect(() => {
		if (mobile) return;
		setFiltersOpen(false);
		setSheet(null);
	}, [mobile]);
	useEffect(() => {
		if (!mobile) return;
		const nav = navRef.current;
		if (nav === null) return;
		const tab = nav.querySelector(".pi-kanban-cols-tab[aria-current=\"true\"]");
		if (tab === null) return;
		const left = tab.offsetLeft;
		const right = left + tab.offsetWidth;
		if (left < nav.scrollLeft) nav.scrollLeft = left;
		else if (right > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = right - nav.clientWidth;
	}, [activeColumn, mobile]);
	useEffect(() => () => {
		pressCancelRef.current?.();
		if (scrollFrameRef.current !== 0) window.cancelAnimationFrame(scrollFrameRef.current);
	}, []);
	/** open the new-item drawer, optionally preset from a list header `+` */
	const openNewItem = (column) => {
		let labels = [];
		if (column !== void 0 && column !== null && column.kind === "label") {
			const label = column.label ?? "";
			if (label.length > 0) labels = [label];
		}
		setNewItemPreset({ labels });
		setDetail({ kind: "new" });
	};
	const renderEmpty = (view, kind) => {
		if (kind === "no-projects") return /* @__PURE__ */ jsxs(EmptyState, {
			icon: /* @__PURE__ */ jsx(Columns3, { size: 32 }),
			title: "Create your first project",
			action: /* @__PURE__ */ jsx(Btn, {
				variant: "default",
				onClick: () => setDetail({ kind: "project-new" }),
				children: "New project"
			}),
			children: [/* @__PURE__ */ jsxs("p", { children: [
				"A project is a logical project you name yourself (it may span several repos). Press",
				" ",
				/* @__PURE__ */ jsx("b", { children: "New project" }),
				" to create one."
			] }), /* @__PURE__ */ jsxs("p", {
				className: "text-[10.5px] text-faint",
				children: [
					"Agents can create one too: ",
					/* @__PURE__ */ jsx("code", { children: "/pi-panel:kanban project new <name>" }),
					" or the",
					" ",
					/* @__PURE__ */ jsx("code", { children: "project_new" }),
					" tool action."
				]
			})]
		});
		if (kind === "unknown-project") return /* @__PURE__ */ jsx(EmptyState, {
			icon: /* @__PURE__ */ jsx(TriangleExclamationPoint, { size: 28 }),
			title: `Unknown project \u201c${view.project ?? ""}\u201d`,
			action: /* @__PURE__ */ jsx(Btn, {
				variant: "outline",
				onClick: () => setSelected(""),
				children: "Show all projects"
			}),
			children: /* @__PURE__ */ jsxs("p", { children: [
				"No kanban project ",
				/* @__PURE__ */ jsx("code", { children: view.project ?? "" }),
				" is registered any more."
			] })
		});
		if (kind === "all-closed") {
			const closed = closedCountOf(view.board);
			return /* @__PURE__ */ jsx(EmptyState, {
				icon: /* @__PURE__ */ jsx(Columns3, { size: 32 }),
				title: `All ${closed} item${closed === 1 ? "" : "s"} ${closed === 1 ? "is" : "are"} closed`,
				action: /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Btn, {
					variant: "default",
					title: closedActionTitle,
					onClick: () => setClosedList(true),
					children: closedActionLabel
				}), /* @__PURE__ */ jsxs(Btn, {
					variant: "outline",
					onClick: () => openNewItem(null),
					children: [/* @__PURE__ */ jsx(Plus, { size: 13 }), "New"]
				})] }),
				children: /* @__PURE__ */ jsx("p", { children: "Closed items live in the Closed list, which the board hides by default. Show it to reopen one, or keep them as the record of what was done." })
			});
		}
		if (kind === "no-matches") {
			const parts = [];
			if (q.length > 0) parts.push(`\u201c${q}\u201d`);
			if (assigneeFilter.length > 0) parts.push(`@${shortActor(assigneeFilter)}`);
			if (labelFilter.length > 0) parts.push(`#${labelFilter}`);
			return /* @__PURE__ */ jsx(EmptyState, {
				icon: /* @__PURE__ */ jsx(Search, { size: 28 }),
				title: "No items match your filters",
				action: /* @__PURE__ */ jsx(Btn, {
					variant: "outline",
					onClick: clearFilters,
					children: "Clear filters"
				}),
				children: /* @__PURE__ */ jsxs("p", { children: [
					"Nothing matched ",
					parts.join(" · "),
					"."
				] })
			});
		}
		return /* @__PURE__ */ jsxs(EmptyState, {
			icon: /* @__PURE__ */ jsx(Columns3, { size: 32 }),
			title: "No items yet",
			action: /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsxs(Btn, {
				variant: "default",
				onClick: () => openNewItem(null),
				children: [/* @__PURE__ */ jsx(Plus, { size: 13 }), "New"]
			}), !closedShown && /* @__PURE__ */ jsx(Btn, {
				variant: "outline",
				title: closedActionTitle,
				onClick: () => setClosedList(true),
				children: closedActionLabel
			})] }),
			children: [/* @__PURE__ */ jsxs("p", { children: [
				"Press ",
				/* @__PURE__ */ jsx("b", { children: "+ New" }),
				" to add the first item",
				view.project !== null ? /* @__PURE__ */ jsxs(Fragment, { children: [
					" ",
					"to ",
					/* @__PURE__ */ jsx("code", { children: view.project })
				] }) : null,
				"."
			] }), /* @__PURE__ */ jsxs("p", {
				className: "text-[10.5px] text-faint",
				children: [
					"Agents can add one too: ",
					/* @__PURE__ */ jsx("code", { children: "/pi-panel:kanban new --project <id> \"title\"" }),
					"."
				]
			})]
		});
	};
	const renderBoard = (view) => {
		const dragState = drag !== null && drag.active && drag.kind === "card" ? drag : null;
		const columnDrag = drag !== null && drag.active && drag.kind === "column" ? drag : null;
		const labelColumns = labelListsOf(view.board.columns);
		const empty = emptyStateOf(view, filters);
		if (empty !== null) return renderEmpty(view, empty);
		const cols = view.board.columns;
		const activeName = cols[activeColumn]?.name ?? "";
		return /* @__PURE__ */ jsxs(Fragment, { children: [
			mobile && /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-cols-nav flex h-[45px] flex-[0_0_auto] items-center gap-0.5 overflow-x-auto overflow-y-hidden border-b border-border bg-background px-2 [scrollbar-width:none] max-[640px]:px-1.5",
				role: "group",
				"aria-label": "Board columns",
				ref: navRef,
				children: cols.map((column, index) => /* @__PURE__ */ jsxs("button", {
					type: "button",
					className: `pi-kanban-cols-tab inline-flex min-h-[44px] flex-none items-center gap-1.5 border-0 border-b-2 border-transparent bg-transparent px-2.5 text-[12.5px] font-semibold whitespace-nowrap transition-colors duration-100 touch-manipulation focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${index === activeColumn ? "border-primary text-foreground" : "text-muted-foreground"}`,
					"aria-current": index === activeColumn ? "true" : void 0,
					onClick: () => jumpToColumn(index),
					children: [
						/* @__PURE__ */ jsx(ToneDot, { tone: listTone(column) }),
						column.name,
						/* @__PURE__ */ jsx(ColumnCount, { count: column.items.length })
					]
				}, column.id))
			}),
			mobile && /* @__PURE__ */ jsx("span", {
				className: "pi-kanban-sr absolute -m-px size-px overflow-hidden border-0 p-0 whitespace-nowrap [clip-path:inset(50%)]",
				"aria-live": "polite",
				children: columnPositionLabel(activeColumn, cols.length, activeName)
			}),
			/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-board flex min-h-0 flex-[1_1_auto] items-stretch gap-2.5 overflow-x-auto overflow-y-hidden p-3 [scrollbar-color:var(--scrollbar-thumb)_transparent] [scrollbar-width:thin] max-[820px]:gap-2 max-[820px]:p-[10px_8px_12px] max-[820px]:[scrollbar-width:none] max-[640px]:[scroll-snap-type:x_mandatory] max-[820px]:[scroll-snap-type:x_proximity] max-[820px]:[scroll-padding-left:8px] max-[820px]:[overscroll-behavior-x:contain]",
				ref: boardRef,
				onScroll: mobile ? onBoardScroll : void 0,
				children: [cols.map((column, columnIndex) => {
					const labelIndex = labelColumns.findIndex((list) => list.id === column.id);
					const isColumnDragged = columnDrag !== null && columnDrag.id === column.id;
					const isTarget = dragState !== null && dragState.target !== null && dragState.target.column === column.id;
					const visible = dragState !== null ? column.items.filter((item) => itemKeyOf(item.project, item.number) !== dragState.key) : column.items;
					const dropIndex = isTarget && dragState !== null && dragState.target !== null ? Math.max(0, Math.min(visible.length, dragState.target.index)) : -1;
					const cardNodes = [];
					const dropBefore = dropLineIndex({
						keys: column.items.map((item) => itemKeyOf(item.project, item.number)),
						draggedKey: dragState !== null ? dragState.key : null,
						isTarget,
						dropIndex
					});
					for (let cardIndex = 0; cardIndex < column.items.length; cardIndex += 1) {
						const item = column.items[cardIndex];
						const key = itemKeyOf(item.project, item.number);
						const isDragged = dragState !== null && dragState.key === key;
						if (dropBefore === cardIndex) cardNodes.push(/* @__PURE__ */ jsx("div", { className: "pi-kanban-drop h-0.5 rounded-xs bg-primary shadow-[0_0_0_3px_var(--accent-soft)]" }, `drop-${column.id}`));
						cardNodes.push(/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-card-row relative min-w-0",
							children: [/* @__PURE__ */ jsx(BoardCard, {
								item,
								done: column.done,
								selected: detail?.kind === "item" && detail.project === item.project && detail.number === item.number,
								dragging: isDragged,
								showProject: view.scope === "all",
								meId,
								now,
								onOpen: (target) => openFromBoard(target.project, target.number),
								onDragStart: beginDrag,
								onClose: (target) => {
									run("archive", {
										project: target.project,
										number: target.number,
										archived: target.archived !== true,
										expectedRev: target.rev
									});
								},
								onDelete: (target) => {
									setCardDeleteError(null);
									setCardDelete(target);
								},
								onKeyDown: (event, target) => {
									if (event.target !== event.currentTarget) return;
									const key = event.key;
									if (key === "Enter" || key === " ") {
										event.preventDefault();
										openFromBoard(target.project, target.number);
										return;
									}
									if (key === "h" || key === "ArrowLeft") {
										event.preventDefault();
										moveByColumn(target, -1);
										return;
									}
									if (key === "l" || key === "ArrowRight") {
										event.preventDefault();
										moveByColumn(target, 1);
									}
								}
							}, item.id), /* @__PURE__ */ jsx(IconButton, {
								label: `Actions for ${key}`,
								tooltip: "Move or edit",
								icon: /* @__PURE__ */ jsx(EllipsisVertical, {}),
								className: "pi-kanban-card-more absolute top-1 right-1 hidden size-10 text-muted-foreground touch-manipulation max-[820px]:inline-flex",
								"aria-haspopup": "dialog",
								onClick: (event) => {
									sheetTriggerRef.current = event.currentTarget;
									setSheet({
										project: item.project,
										number: item.number
									});
								}
							})]
						}, item.id));
					}
					if (dropBefore === column.items.length) cardNodes.push(/* @__PURE__ */ jsx("div", { className: "pi-kanban-drop h-0.5 rounded-xs bg-primary shadow-[0_0_0_3px_var(--accent-soft)]" }, `drop-${column.id}-end`));
					const closedCount = column.closed ?? 0;
					const closedItems = `${closedCount} closed item${closedCount === 1 ? "" : "s"}`;
					const closedChipTitle = globalView ? `${closedItems} in ${column.name} — a global view shows them inline` : `${closedItems} in the Closed list — show it`;
					const closedChipLabel = globalView ? `Show ${closedItems} of ${column.name} (global view)` : `Show the Closed list (${closedItems} in ${column.name})`;
					return /* @__PURE__ */ jsxs("div", {
						className: `pi-kanban-col group/col flex max-w-[var(--kb-col-w)] min-w-0 flex-[0_0_var(--kb-col-w)] flex-col rounded-xl border bg-secondary transition-[border-color,box-shadow] duration-100 dark:bg-card data-[kanban-column-dragging=true]:opacity-60 max-[820px]:[scroll-snap-align:start] max-[820px]:[scroll-snap-stop:always] ${isTarget ? "drop border-primary-border shadow-[0_0_0_2px_var(--accent-soft)]" : "border-border"}`,
						"data-kanban-column": column.id,
						"data-kanban-list": column.kind,
						"data-kanban-column-dragging": isColumnDragged ? "true" : void 0,
						"data-active": mobile && columnIndex === activeColumn ? "true" : void 0,
						children: [/* @__PURE__ */ jsxs("div", {
							className: "flex min-w-0 flex-none items-center gap-[7px] p-[9px_10px_7px] max-[820px]:min-h-12 max-[820px]:p-[4px_6px_4px_10px]",
							children: [
								column.kind === "label" && !globalView && /* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-col-handle -ml-0.5 flex size-4 flex-none cursor-grab touch-none items-center justify-center rounded-xs border-0 bg-transparent p-0 text-faint opacity-0 transition-opacity duration-100 group-focus-within/col:opacity-100 group-hover/col:opacity-100 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary active:cursor-grabbing max-[820px]:hidden",
									"data-kanban-column-handle": column.id,
									"aria-label": `Reorder the ${column.name} list`,
									title: "Drag to reorder the list",
									onPointerDown: (event) => beginColumnDrag(event, column),
									children: /* @__PURE__ */ jsx(GripVertical, {
										size: 12,
										"aria-hidden": "true"
									})
								}),
								/* @__PURE__ */ jsx(ToneDot, { tone: listTone(column) }),
								/* @__PURE__ */ jsx("span", {
									className: `pi-kanban-col-name min-w-0 truncate text-xs font-bold tracking-[0.02em] max-[820px]:text-[13px] ${column.done ? "text-muted-foreground" : "text-foreground"}`,
									title: column.label ?? column.name,
									children: column.name
								}),
								/* @__PURE__ */ jsx(ColumnCount, {
									count: column.items.length,
									title: `${column.items.length} item(s)`
								}),
								column.kind === "label" && column.closed !== void 0 && column.closed > 0 && !closedShown && /* @__PURE__ */ jsx(Badge, {
									asChild: true,
									variant: "secondary",
									className: "pi-kanban-closed-chip h-[18px] flex-none border-transparent bg-[var(--bg-active)] px-1.5 py-0 text-[10px] font-semibold whitespace-nowrap text-muted-foreground tabular-nums hover:border-input hover:text-foreground max-[820px]:h-10 max-[820px]:px-2.5",
									children: /* @__PURE__ */ jsxs("button", {
										type: "button",
										title: closedChipTitle,
										"aria-label": closedChipLabel,
										onClick: () => setClosedList(true),
										children: [
											"+",
											column.closed,
											" closed"
										]
									})
								}),
								/* @__PURE__ */ jsxs("span", {
									className: "pi-kanban-col-actions ml-auto flex items-center gap-0.5 opacity-0 transition-opacity duration-100 group-focus-within/col:opacity-100 group-hover/col:opacity-100 max-[820px]:opacity-100",
									children: [column.kind !== "closed" && /* @__PURE__ */ jsx(IconButton, {
										label: `Add item to ${column.name}`,
										tooltip: "Add item to this list",
										icon: /* @__PURE__ */ jsx(Plus, {}),
										size: "icon-sm",
										className: "pi-kanban-col-btn text-faint hover:bg-accent hover:text-foreground",
										onClick: () => openNewItem(column)
									}), column.kind === "label" && !globalView && /* @__PURE__ */ jsxs(DropdownMenu, {
										modal: false,
										children: [/* @__PURE__ */ jsx(DropdownMenuTrigger, {
											asChild: true,
											children: /* @__PURE__ */ jsx(IconButton, {
												label: `List options for ${column.name}`,
												tooltip: "List options",
												icon: /* @__PURE__ */ jsx(EllipsisVertical, {}),
												size: "icon-sm",
												className: "pi-kanban-col-menu-btn text-faint hover:bg-accent hover:text-foreground",
												"data-kanban-column-menu": column.id
											})
										}), /* @__PURE__ */ jsxs(DropdownMenuContent, {
											"aria-label": `List options for ${column.name}`,
											align: "end",
											className: "pi-kanban-colmenu-content w-auto min-w-[168px]",
											children: [
												/* @__PURE__ */ jsx(DropdownMenuItem, {
													disabled: labelIndex <= 0,
													"data-kanban-column-move": "left",
													onSelect: () => reorderList(column.id, labelIndex - 1),
													children: "Move list left"
												}),
												/* @__PURE__ */ jsx(DropdownMenuItem, {
													disabled: labelIndex < 0 || labelIndex >= labelColumns.length - 1,
													"data-kanban-column-move": "right",
													onSelect: () => reorderList(column.id, labelIndex + 1),
													children: "Move list right"
												}),
												/* @__PURE__ */ jsx(DropdownMenuSeparator, {}),
												/* @__PURE__ */ jsx(DropdownMenuItem, {
													variant: "destructive",
													"data-kanban-column-remove": "",
													onSelect: () => removeList(column.id),
													children: "Remove list"
												})
											]
										})]
									})]
								})
							]
						}), /* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-col-items flex min-h-0 flex-[1_1_auto] flex-col gap-1.5 overflow-y-auto p-[0_8px_8px] [scrollbar-color:var(--scrollbar-thumb)_transparent] [scrollbar-width:thin] max-[820px]:gap-2",
							children: [cardNodes, column.items.length === 0 && !isTarget && /* @__PURE__ */ jsx("div", {
								className: "my-0.5 rounded-[var(--kb-radius-card)] border border-dashed border-border px-2 py-3.5 text-center text-[11px] text-faint",
								children: "No items"
							})]
						})]
					}, column.id);
				}), !globalView && /* @__PURE__ */ jsx("div", {
					className: "pi-kanban-addlist flex flex-none items-start",
					children: /* @__PURE__ */ jsxs(Btn, {
						variant: "outline",
						className: "pi-kanban-addlist-btn",
						title: "Add a label list to this board",
						"data-kanban-addlist": "",
						onClick: () => setAddListOpen(true),
						children: [/* @__PURE__ */ jsx(Plus, { size: 13 }), "Add list"]
					})
				})]
			})
		] });
	};
	return /* @__PURE__ */ jsx(KanbanTooltipRoot, { children: /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban",
		"data-kanban-layout": mobile ? "mobile" : "wide",
		"data-kanban-filters": filtersOpen ? "open" : void 0,
		children: [
			/* @__PURE__ */ jsx("style", {
				"data-plugin-css": "pi-panel.kanban",
				children: web_default
			}),
			/* @__PURE__ */ jsx("style", { children: CSS$1 }),
			filtersOpen && /* @__PURE__ */ jsx("div", {
				className: SHEET_SCRIM,
				onClick: closeFilters
			}),
			/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-bar flex min-w-0 flex-none flex-wrap items-center gap-1.5 border-b border-border bg-background px-3 py-2 max-[820px]:flex-nowrap max-[820px]:gap-1.5 max-[820px]:overflow-hidden max-[820px]:px-2.5 max-[820px]:py-1.5 max-[640px]:px-2",
				children: [
					/* @__PURE__ */ jsxs(Select, {
						value: selected.length === 0 ? SELECT_ALL_PROJECTS : selected,
						onValueChange: (next) => setSelected(next === SELECT_ALL_PROJECTS ? "" : next),
						children: [/* @__PURE__ */ jsx(SelectTrigger, {
							className: `pi-kanban-project ${SELECT_TRIGGER} font-semibold text-[12.5px] max-[820px]:order-1 max-[820px]:flex-[3_1_0]`,
							title: "Board view",
							"aria-label": "Board view",
							children: /* @__PURE__ */ jsx(SelectValue, {})
						}), /* @__PURE__ */ jsx(SelectContent, { children: /* @__PURE__ */ jsxs(SelectGroup, { children: [
							/* @__PURE__ */ jsx(SelectItem, {
								value: SELECT_ALL_PROJECTS,
								children: "All projects"
							}),
							projects.map((project) => /* @__PURE__ */ jsx(SelectItem, {
								value: project.id,
								children: project.name
							}, project.id)),
							selected.length > 0 && !projects.some((project) => project.id === selected) && /* @__PURE__ */ jsxs(SelectItem, {
								value: selected,
								children: [selected, " (unknown)"]
							})
						] }) })]
					}),
					/* @__PURE__ */ jsx(Btn, {
						variant: "outline",
						className: "max-[820px]:hidden",
						"data-kb-wide-only": true,
						title: "Create a new project",
						onClick: () => setDetail({ kind: "project-new" }),
						children: "New project"
					}),
					payload?.project != null && /* @__PURE__ */ jsx(IconButton, {
						label: "Project settings",
						icon: /* @__PURE__ */ jsx(Settings, {}),
						className: "max-[820px]:hidden",
						"data-kb-wide-only": true,
						onClick: () => setDetail({
							kind: "project",
							project: payload.project
						})
					}),
					/* @__PURE__ */ jsx("span", { className: "min-w-0 flex-[1_1_auto] max-[820px]:hidden" }),
					/* @__PURE__ */ jsxs("span", {
						className: `pi-kanban-live inline-flex items-center gap-[5px] text-[11px] whitespace-nowrap text-faint max-[820px]:order-5 max-[820px]:flex-none`,
						title: `Board stream (SSE): ${liveLabel}`,
						role: "status",
						"aria-label": `Board stream: ${liveLabel}`,
						children: [/* @__PURE__ */ jsx("i", {
							className: `size-1.5 rounded-full ${liveState === "live" ? "bg-primary shadow-[0_0_0_3px_var(--accent-soft)]" : liveState === "stale" ? "bg-warning shadow-[0_0_0_3px_var(--amber-soft)]" : "bg-destructive shadow-[0_0_0_3px_var(--red-soft)]"}`,
							"aria-hidden": "true"
						}), /* @__PURE__ */ jsx("span", {
							className: "max-[640px]:hidden",
							children: liveLabel
						})]
					}),
					/* @__PURE__ */ jsxs(Btn, {
						variant: "default",
						className: "pi-kanban-new-item max-[820px]:order-3 max-[820px]:flex-none",
						title: "Create a new item",
						onClick: () => openNewItem(null),
						children: [/* @__PURE__ */ jsx(Plus, { size: 13 }), "New"]
					}),
					/* @__PURE__ */ jsxs(DropdownMenu, {
						open: listMenuOpen,
						onOpenChange: setListMenuOpen,
						modal: false,
						children: [/* @__PURE__ */ jsx(DropdownMenuTrigger, {
							asChild: true,
							children: /* @__PURE__ */ jsx(IconButton, {
								label: "List options",
								className: "pi-kanban-listmenu-btn max-[820px]:hidden",
								icon: /* @__PURE__ */ jsx(SlidersHorizontal, {}),
								"data-kb-wide-only": true
							})
						}), /* @__PURE__ */ jsxs(DropdownMenuContent, {
							"aria-label": "List options",
							align: "end",
							className: "pi-kanban-listmenu-content w-auto min-w-[196px]",
							children: [
								/* @__PURE__ */ jsx(DropdownMenuLabel, {
									className: "text-[10px] font-bold tracking-[0.06em] text-faint uppercase",
									children: "List options"
								}),
								/* @__PURE__ */ jsx(DropdownMenuCheckboxItem, {
									checked: listOptions.showOpenList,
									disabled: globalView,
									"data-kanban-listoption": "show-open-list",
									onCheckedChange: () => setOpenList(!listOptions.showOpenList),
									children: "Show Open list"
								}),
								/* @__PURE__ */ jsx(DropdownMenuCheckboxItem, {
									checked: listOptions.showClosedList,
									disabled: globalView,
									"data-kanban-listoption": "show-closed-list",
									onCheckedChange: () => setClosedList(!listOptions.showClosedList),
									children: "Show Closed list"
								}),
								/* @__PURE__ */ jsx(DropdownMenuSeparator, {}),
								/* @__PURE__ */ jsx(DropdownMenuItem, {
									disabled: globalView,
									"data-kanban-listoption": "add-list",
									onSelect: () => setAddListOpen(true),
									children: "Add list…"
								}),
								globalView && /* @__PURE__ */ jsx("p", {
									className: "px-2 pt-1 pb-1.5 text-[10.5px] leading-[1.5] text-faint",
									children: "List options belong to a project — select a project to change them."
								})
							]
						})]
					}),
					/* @__PURE__ */ jsx(IconButton, {
						label: "Refresh",
						className: "pi-kanban-refresh max-[820px]:hidden",
						icon: /* @__PURE__ */ jsx(RefreshCw, {}),
						"data-kb-wide-only": true,
						onClick: () => void fetchBoard(genRef.current)
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-bar-break h-[3px] flex-[0_0_100%] max-[820px]:hidden",
						"aria-hidden": "true"
					}),
					/* @__PURE__ */ jsx(Input, {
						className: "pi-kanban-search h-[30px] w-[220px] flex-[0_1_220px] text-xs max-[820px]:order-2 max-[820px]:h-11 max-[820px]:w-auto max-[820px]:flex-[4_1_0] max-[820px]:text-base",
						type: "search",
						placeholder: "Search title or description…",
						"aria-label": "Search items",
						value: search,
						onChange: (event) => setSearch(event.target.value)
					}),
					/* @__PURE__ */ jsx(IconButton, {
						label: "Filters and board tools",
						className: "pi-kanban-filterbtn hidden max-[820px]:order-4 max-[820px]:inline-flex max-[820px]:flex-none",
						ref: filterBtnRef,
						"aria-haspopup": "dialog",
						"aria-expanded": filtersOpen,
						"aria-controls": "pi-kanban-filters",
						icon: /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx(Funnel, {}), activeFilters > 0 && /* @__PURE__ */ jsx("span", {
							className: "inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground tabular-nums",
							children: activeFilters
						})] }),
						onClick: () => setFiltersOpen((open) => !open)
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-filters flex min-w-0 flex-[1_1_auto] flex-wrap items-center gap-1.5",
						id: "pi-kanban-filters",
						ref: filtersRef,
						role: filtersOpen ? "dialog" : void 0,
						"aria-modal": filtersOpen ? true : void 0,
						"aria-labelledby": filtersOpen ? "pi-kanban-filters-title" : void 0,
						tabIndex: filtersOpen ? -1 : void 0,
						"data-kanban-sheet": filtersOpen ? "filters" : void 0,
						children: [
							filtersOpen && /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("div", {
								className: SHEET_GRIP,
								"aria-hidden": "true"
							}), /* @__PURE__ */ jsxs("div", {
								className: SHEET_HEAD,
								children: [
									/* @__PURE__ */ jsx("span", {
										className: SHEET_TITLE,
										id: "pi-kanban-filters-title",
										children: "Filters"
									}),
									/* @__PURE__ */ jsx("span", {
										className: SHEET_SUB,
										children: liveLabel
									}),
									/* @__PURE__ */ jsx(IconButton, {
										label: "Close",
										tooltip: "Close (Esc)",
										icon: /* @__PURE__ */ jsx(X$1, {}),
										onClick: closeFilters
									})
								]
							})] }),
							filtersOpen && /* @__PURE__ */ jsx("span", {
								className: SHEET_LABEL,
								children: "Assignee"
							}),
							/* @__PURE__ */ jsxs(Select, {
								value: assigneeFilter.length === 0 ? SELECT_ANY : assigneeFilter,
								onValueChange: (next) => setAssigneeFilter(next === SELECT_ANY ? "" : next),
								children: [/* @__PURE__ */ jsx(SelectTrigger, {
									className: SELECT_TRIGGER,
									title: "Filter by assignee",
									"aria-label": "Filter by assignee",
									children: /* @__PURE__ */ jsx(SelectValue, {})
								}), /* @__PURE__ */ jsx(SelectContent, { children: /* @__PURE__ */ jsxs(SelectGroup, { children: [/* @__PURE__ */ jsx(SelectItem, {
									value: SELECT_ANY,
									children: "Anyone"
								}), (payload?.assignees ?? []).map((assignee) => /* @__PURE__ */ jsx(SelectItem, {
									value: assignee,
									children: shortActor(assignee)
								}, assignee))] }) })]
							}),
							filtersOpen && /* @__PURE__ */ jsx("span", {
								className: SHEET_LABEL,
								children: "Label"
							}),
							/* @__PURE__ */ jsxs(Select, {
								value: labelFilter.length === 0 ? SELECT_ANY : labelFilter,
								onValueChange: (next) => setLabelFilter(next === SELECT_ANY ? "" : next),
								children: [/* @__PURE__ */ jsx(SelectTrigger, {
									className: SELECT_TRIGGER,
									title: "Filter by label",
									"aria-label": "Filter by label",
									children: /* @__PURE__ */ jsx(SelectValue, {})
								}), /* @__PURE__ */ jsxs(SelectContent, { children: [/* @__PURE__ */ jsx(SelectGroup, { children: /* @__PURE__ */ jsx(SelectItem, {
									value: SELECT_ANY,
									children: "Any label"
								}) }), labelOptions.length > 0 && /* @__PURE__ */ jsxs(SelectGroup, { children: [/* @__PURE__ */ jsx(SelectLabel, { children: "Labels" }), labelOptions.map((label) => /* @__PURE__ */ jsx(SelectItem, {
									value: label,
									children: label
								}, label))] })] })]
							}),
							assigneeFilter.length > 0 && /* @__PURE__ */ jsxs("button", {
								type: "button",
								className: "pi-kanban-filter-chip inline-flex h-6 cursor-pointer items-center gap-[5px] rounded-full border border-primary-border bg-primary-soft px-2 text-[11px] font-semibold text-primary hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:h-[34px] max-[820px]:px-2.5",
								title: `Clear the assignee filter (${assigneeFilter})`,
								onClick: () => setAssigneeFilter(""),
								children: [
									"@",
									shortActor(assigneeFilter),
									/* @__PURE__ */ jsx("span", {
										className: "text-[10px] text-muted-foreground",
										children: /* @__PURE__ */ jsx(X$1, { size: 10 })
									})
								]
							}),
							labelFilter.length > 0 && /* @__PURE__ */ jsxs("button", {
								type: "button",
								className: "pi-kanban-filter-chip inline-flex h-6 cursor-pointer items-center gap-[5px] rounded-full border border-primary-border bg-primary-soft px-2 text-[11px] font-semibold text-primary hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:h-[34px] max-[820px]:px-2.5",
								title: `Clear the label filter (${labelFilter})`,
								onClick: () => setLabelFilter(""),
								children: [
									"#",
									labelFilter,
									/* @__PURE__ */ jsx("span", {
										className: "text-[10px] text-muted-foreground",
										children: /* @__PURE__ */ jsx(X$1, { size: 10 })
									})
								]
							}),
							activeFilters > 0 && /* @__PURE__ */ jsx(Btn, {
								variant: "ghost",
								title: "Clear every filter",
								onClick: clearFilters,
								children: "Clear"
							}),
							/* @__PURE__ */ jsx("span", { className: "min-w-0 flex-[1_1_auto]" }),
							payload !== null && /* @__PURE__ */ jsxs("span", {
								className: "pi-kanban-resultcount text-[11px] whitespace-nowrap text-faint tabular-nums",
								title: `${activeFilters} active filter(s)`,
								children: [
									boardItemCount(payload.board),
									" item",
									boardItemCount(payload.board) === 1 ? "" : "s",
									" ·",
									" ",
									payload.board.columns.length,
									" list",
									payload.board.columns.length === 1 ? "" : "s"
								]
							}),
							filtersOpen && /* @__PURE__ */ jsxs(Fragment, { children: [
								/* @__PURE__ */ jsx("div", { className: SHEET_SEP }),
								/* @__PURE__ */ jsx("span", {
									className: SHEET_LABEL,
									children: "List options"
								}),
								/* @__PURE__ */ jsxs("label", {
									className: `${SHEET_ROW} pi-kanban-sheet-row cursor-pointer`,
									"data-kanban-sheet-row": "show-open-list",
									title: globalView ? "Select a project to change its lists" : "Show the Open list",
									children: [/* @__PURE__ */ jsx(Checkbox, {
										checked: listOptions.showOpenList,
										disabled: globalView,
										"aria-label": "Show Open list",
										onCheckedChange: () => setOpenList(!listOptions.showOpenList)
									}), "Show Open list"]
								}),
								/* @__PURE__ */ jsxs("label", {
									className: `${SHEET_ROW} pi-kanban-sheet-row cursor-pointer`,
									"data-kanban-sheet-row": "show-closed-list",
									title: globalView ? "Select a project to change its lists" : "Show the Closed list",
									children: [/* @__PURE__ */ jsx(Checkbox, {
										checked: closedShown,
										disabled: globalView,
										"aria-label": "Show Closed list",
										onCheckedChange: () => setClosedList(!listOptions.showClosedList)
									}), "Show Closed list"]
								}),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: `${SHEET_ROW} pi-kanban-sheet-row`,
									"data-kanban-sheet-row": "new-project",
									onClick: () => {
										setFiltersOpen(false);
										setDetail({ kind: "project-new" });
									},
									children: "New project"
								}),
								payload?.project != null && /* @__PURE__ */ jsx("button", {
									type: "button",
									className: `${SHEET_ROW} pi-kanban-sheet-row`,
									"data-kanban-sheet-row": "project-settings",
									onClick: () => {
										const project = payload?.project;
										if (project == null) return;
										setFiltersOpen(false);
										setDetail({
											kind: "project",
											project
										});
									},
									children: "Project settings"
								}),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: `${SHEET_ROW} pi-kanban-sheet-row`,
									"data-kanban-sheet-row": "refresh",
									onClick: () => void fetchBoard(genRef.current),
									children: "Refresh board"
								}),
								/* @__PURE__ */ jsxs("div", {
									className: SHEET_FOOT,
									children: [
										activeFilters > 0 && /* @__PURE__ */ jsx(Btn, {
											variant: "ghost",
											onClick: clearFilters,
											children: "Clear filters"
										}),
										/* @__PURE__ */ jsx("span", { className: "min-w-0 flex-[1_1_auto]" }),
										/* @__PURE__ */ jsx(Btn, {
											variant: "default",
											onClick: closeFilters,
											children: "Done"
										})
									]
								})
							] })
						]
					})
				]
			}),
			notice !== null && /* @__PURE__ */ jsxs("div", {
				className: NOTICE,
				role: "status",
				children: [
					/* @__PURE__ */ jsx("span", {
						className: NOTICE_ICON,
						children: /* @__PURE__ */ jsx(TriangleExclamationPoint, { size: 12 })
					}),
					/* @__PURE__ */ jsx("span", {
						className: "min-w-0 flex-[1_1_auto]",
						children: notice
					}),
					/* @__PURE__ */ jsx(IconButton, {
						label: "Dismiss",
						className: "pi-kanban-notice-dismiss",
						icon: /* @__PURE__ */ jsx(X$1, {}),
						onClick: () => setNotice(null)
					})
				]
			}),
			error !== null && /* @__PURE__ */ jsxs("div", {
				className: NOTICE,
				role: "alert",
				children: [
					/* @__PURE__ */ jsx("span", {
						className: NOTICE_ICON,
						children: /* @__PURE__ */ jsx(TriangleExclamationPoint, { size: 12 })
					}),
					/* @__PURE__ */ jsx("span", {
						className: "min-w-0 flex-[1_1_auto]",
						children: error
					}),
					/* @__PURE__ */ jsx(Btn, {
						variant: "outline",
						className: "pi-kanban-notice-retry",
						onClick: () => void fetchBoard(genRef.current),
						children: "Retry"
					})
				]
			}),
			payload !== null && payload.board.broken.length > 0 && /* @__PURE__ */ jsxs("div", {
				className: `${NOTICE} ${NOTICE_INFO}`,
				role: "status",
				children: [/* @__PURE__ */ jsx("span", {
					className: `${NOTICE_ICON} text-warning`,
					children: /* @__PURE__ */ jsx(TriangleExclamationPoint, { size: 12 })
				}), /* @__PURE__ */ jsxs("span", {
					className: "min-w-0 flex-[1_1_auto]",
					children: [payload.board.broken.length, " item file(s) could not be parsed and were skipped"]
				})]
			}),
			payload !== null && (payload.board.hiddenUnlabeled ?? 0) > 0 && /* @__PURE__ */ jsxs("div", {
				className: `${NOTICE} ${NOTICE_INFO} pi-kanban-unlabeled-notice`,
				role: "status",
				children: [/* @__PURE__ */ jsx("span", {
					className: `${NOTICE_ICON} text-warning`,
					children: /* @__PURE__ */ jsx(TriangleExclamationPoint, { size: 12 })
				}), /* @__PURE__ */ jsxs("span", {
					className: "min-w-0 flex-[1_1_auto]",
					children: [payload.board.hiddenUnlabeled, " unlabeled item(s) are hidden because the Open list is off — turn on Show Open list (List Options) or give them a label"]
				})]
			}),
			payload === null ? error !== null ? /* @__PURE__ */ jsx(EmptyState, {
				icon: /* @__PURE__ */ jsx(TriangleExclamationPoint, { size: 28 }),
				title: "Board unavailable.",
				children: /* @__PURE__ */ jsx("p", { children: "Use Retry above to read it again." })
			}) : /* @__PURE__ */ jsx(BoardSkeleton, {}) : renderBoard(payload),
			drawerVisible && /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-scrim absolute inset-0 z-[15] bg-[var(--kb-scrim)]",
				"aria-hidden": "true",
				onClick: () => {
					if (!draftDirty) setDetail(null);
				}
			}),
			detail !== null && detail.kind === "new" && payload !== null && /* @__PURE__ */ jsx(NewItemForm, {
				payload,
				busy,
				onDirtyChange: setDraftDirty,
				defaultLabels: newItemPreset.labels,
				defaultProject: (payload.project ?? "").length > 0 ? payload.project : payload.projects.length === 1 ? payload.projects[0].id : "",
				onCancel: () => setDetail(null),
				onCreate: (input) => {
					const params = {
						project: input.project,
						title: input.title,
						description: input.description
					};
					if (input.labels.length > 0) params.labels = input.labels;
					run("create", params).then((reply) => {
						if (reply === null) return;
						const created = reply.item;
						setDetail(null);
						if (typeof created?.number === "number") fetchBoard(genRef.current);
					});
				}
			}),
			addListOpen && payload !== null && /* @__PURE__ */ jsx(AddListDialog, {
				labels: sortLabels(payload.labels ?? []),
				lists: currentLists(),
				busy,
				onAdd: addList,
				onClose: () => setAddListOpen(false)
			}),
			detail !== null && detail.kind === "project-new" && /* @__PURE__ */ jsx(ProjectDialog, {
				mode: "new",
				project: null,
				busy,
				onDirtyChange: setDraftDirty,
				onClose: () => setDetail(null),
				onSave: (values) => {
					const params = { name: values.name.trim() };
					if (values.id.trim().length > 0) params.id = values.id.trim();
					if (values.description.trim().length > 0) params.description = values.description.trim();
					if (values.repos.trim().length > 0) params.repos = values.repos.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
					if (values.paths.trim().length > 0) params.paths = values.paths.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
					if (values.columns.trim().length > 0) params.columns = columnsFromText(values.columns);
					run("project_create", params).then((reply) => {
						if (reply === null) return;
						const created = reply.project;
						setDetail(null);
						if (typeof created?.id === "string") setSelected(created.id);
						fetchBoard(genRef.current);
					});
				}
			}),
			detail !== null && detail.kind === "project" && /* @__PURE__ */ jsx(ProjectDialog, {
				mode: "edit",
				project: projects.find((entry) => entry.id === detail.project) ?? null,
				busy,
				onDirtyChange: setDraftDirty,
				onClose: () => setDetail(null),
				onSave: (values, baseValues) => {
					const patch = projectPatchFromForm(baseValues, values, projects.find((entry) => entry.id === detail.project)?.repos ?? []);
					if (Object.keys(patch).length === 0) {
						setDetail(null);
						return;
					}
					run("project_update", {
						project: detail.project,
						patch
					}).then((reply) => {
						if (reply !== null) setDetail(null);
					});
				},
				onDelete: (force) => call("project_delete", {
					project: detail.project,
					force
				}).then((reply) => {
					if (reply.ok === true) {
						setDetail(null);
						setSelected("");
						fetchBoard(genRef.current);
						return null;
					}
					return reply;
				})
			}, detail.project),
			detail !== null && detail.kind === "item" && (itemData !== null && form !== null && base !== null ? /* @__PURE__ */ jsx(ItemDrawer, {
				data: itemData,
				form,
				base,
				labelPool: payload?.labels ?? [],
				assigneePool: payload?.assignees ?? [],
				meId,
				busy,
				now,
				actions: drawerActions,
				onDirtyChange: setDraftDirty,
				onConfirmChange: setConfirmInDrawer
			}, `${detailKey}:${itemData.view.item.number}`) : /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-drawer absolute top-0 right-0 bottom-0 z-20 flex w-[min(var(--kb-drawer-w),100%)] flex-col border-l border-border bg-card shadow-[var(--shadow-sheet)] [--kb-drawer-w:880px] max-[820px]:fixed max-[820px]:inset-0 max-[820px]:h-[100dvh] max-[820px]:w-full max-[820px]:border-l-0 max-[820px]:pt-[env(safe-area-inset-top,0px)]",
				"data-kanban-detail-loading": "",
				role: "dialog",
				"aria-modal": "true",
				tabIndex: -1,
				children: [/* @__PURE__ */ jsxs("div", {
					className: "flex min-h-11 min-w-0 flex-none items-center gap-2 border-b border-border px-3 py-2.5",
					children: [/* @__PURE__ */ jsxs("div", {
						className: "flex min-w-0 flex-[1_1_auto] items-baseline gap-1.5 overflow-hidden text-xs whitespace-nowrap text-ellipsis text-muted-foreground",
						children: [/* @__PURE__ */ jsxs("span", {
							className: "flex-none font-mono text-[10.5px] text-muted-foreground",
							children: ["#", detail.number]
						}), /* @__PURE__ */ jsx("span", {
							className: "truncate",
							children: detail.project
						})]
					}), /* @__PURE__ */ jsx(IconButton, {
						label: "Close",
						tooltip: "Close (Esc)",
						icon: /* @__PURE__ */ jsx(X$1, {}),
						onClick: () => setDetail(null)
					})]
				}), /* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-drawer-body pi-kanban-detail-body grid grid-cols-[minmax(0,1fr)_232px] items-start gap-0 overflow-y-auto bg-[linear-gradient(to_left,var(--bg)_232px,var(--border)_232px,var(--border)_233px,transparent_233px)] p-0 max-[820px]:grid-cols-1 max-[820px]:bg-none",
					children: [/* @__PURE__ */ jsx("div", {
						className: "pi-kanban-article flex min-w-0 flex-col gap-[18px] px-7 pt-[22px] pb-8 text-[13px] leading-[1.55] max-[820px]:gap-4 max-[820px]:p-[16px_16px_24px]",
						children: itemError !== null ? /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("span", {
							className: "text-[11px] text-warning",
							children: itemError
						}), /* @__PURE__ */ jsx("div", {
							className: `pi-kanban-composer-row ${ROW}`,
							children: /* @__PURE__ */ jsx(Btn, {
								variant: "outline",
								onClick: () => void loadItem({
									project: detail.project,
									number: detail.number
								}, false),
								children: "Retry"
							})
						})] }) : /* @__PURE__ */ jsxs(Fragment, { children: [
							/* @__PURE__ */ jsx(Skeleton, {
								className: SKEL,
								style: {
									width: "52%",
									height: 20
								}
							}),
							/* @__PURE__ */ jsx(Skeleton, {
								className: SKEL,
								style: {
									width: 120,
									height: 12
								}
							}),
							/* @__PURE__ */ jsx(Skeleton, {
								className: SKEL,
								style: {
									width: "100%",
									height: 10
								}
							}),
							/* @__PURE__ */ jsx(Skeleton, {
								className: SKEL,
								style: {
									width: "92%",
									height: 10
								}
							}),
							/* @__PURE__ */ jsx(Skeleton, {
								className: SKEL,
								style: {
									width: "70%",
									height: 10
								}
							})
						] })
					}), /* @__PURE__ */ jsx("div", {
						className: RAIL,
						children: /* @__PURE__ */ jsxs("div", {
							className: RAIL_BODY,
							children: [
								/* @__PURE__ */ jsx(Skeleton, {
									className: SKEL,
									style: {
										width: 70,
										height: 9
									}
								}),
								/* @__PURE__ */ jsx(Skeleton, {
									className: SKEL,
									style: {
										width: "100%",
										height: 14
									}
								}),
								/* @__PURE__ */ jsx(Skeleton, {
									className: SKEL,
									style: {
										width: 70,
										height: 9
									}
								}),
								/* @__PURE__ */ jsx(Skeleton, {
									className: SKEL,
									style: {
										width: "80%",
										height: 14
									}
								})
							]
						})
					})]
				})]
			})),
			payload !== null && sheet !== null && (() => {
				const item = findItemInBoard(payload.board, sheet.project, sheet.number);
				if (item === null) return null;
				const key = itemKeyOf(item.project, item.number);
				const targets = moveTargets({
					item,
					lists: projectBoardLists(payload.projects.find((entry) => entry.id === item.project)),
					board: payload.board
				});
				const closed = item.archived === true;
				return /* @__PURE__ */ jsx(Sheet, {
					open: true,
					onOpenChange: (next) => {
						if (!next) setSheet(null);
					},
					children: /* @__PURE__ */ jsxs(SheetContent, {
						side: "bottom",
						showCloseButton: false,
						className: "pi-kanban-sheet pi-kanban-move-sheet max-h-[82dvh] gap-0 rounded-t-2xl border-t border-border bg-card p-0 pb-[env(safe-area-inset-bottom,0px)] shadow-[var(--shadow-pop)]",
						"data-kanban-sheet": "move",
						"aria-modal": "true",
						"aria-label": `Move ${key}`,
						tabIndex: -1,
						ref: sheetRef,
						onCloseAutoFocus: (event) => event.preventDefault(),
						children: [
							/* @__PURE__ */ jsx("div", {
								className: SHEET_GRIP,
								"aria-hidden": "true"
							}),
							/* @__PURE__ */ jsxs("div", {
								className: SHEET_HEAD,
								children: [/* @__PURE__ */ jsxs("span", {
									className: SHEET_TITLE,
									children: [
										key,
										" · ",
										item.title
									]
								}), /* @__PURE__ */ jsx(IconButton, {
									label: "Close",
									tooltip: "Close (Esc)",
									icon: /* @__PURE__ */ jsx(X$1, {}),
									onClick: () => setSheet(null)
								})]
							}),
							/* @__PURE__ */ jsxs("div", {
								className: SHEET_BODY,
								children: [
									/* @__PURE__ */ jsx("span", {
										className: SHEET_LABEL,
										children: "Move to"
									}),
									targets.map((target) => /* @__PURE__ */ jsxs("button", {
										type: "button",
										className: `${SHEET_ROW} pi-kanban-sheet-row`,
										"data-kanban-sheet-row": "column",
										"data-kanban-sheet-column": target.id,
										"data-kanban-list": target.kind,
										"aria-current": target.current ? "true" : void 0,
										disabled: target.disabled,
										onClick: () => void moveFromSheet(item, target),
										children: [
											/* @__PURE__ */ jsx(ToneDot, { tone: listTone(target) }),
											target.name,
											target.count !== void 0 && /* @__PURE__ */ jsx("span", {
												className: "ml-auto",
												children: /* @__PURE__ */ jsx(ColumnCount, { count: target.count })
											}),
											target.current && /* @__PURE__ */ jsx("span", {
												className: "ml-auto text-[13px] text-primary",
												"aria-hidden": "true",
												children: "✓"
											})
										]
									}, target.id)),
									/* @__PURE__ */ jsx("div", { className: SHEET_SEP }),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: `${SHEET_ROW} pi-kanban-sheet-row`,
										"data-kanban-sheet-row": "open",
										onClick: () => {
											setSheet(null);
											openItem(item.project, item.number);
										},
										children: "Open details"
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: `${SHEET_ROW} pi-kanban-sheet-row`,
										"data-kanban-sheet-row": "archive",
										onClick: () => {
											setSheet(null);
											run("archive", {
												project: item.project,
												number: item.number,
												archived: !closed,
												expectedRev: item.rev
											});
										},
										children: closed ? "Reopen" : "Close"
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: `${SHEET_ROW} pi-kanban-sheet-row border-destructive-border text-destructive-foreground active:bg-destructive-soft`,
										"data-kanban-sheet-row": "delete",
										onClick: () => {
											sheetTriggerRef.current = null;
											setSheet(null);
											setCardDeleteError(null);
											setCardDelete(item);
										},
										children: "Delete…"
									})
								]
							})
						]
					})
				});
			})(),
			cardDelete !== null && (() => {
				const key = itemKeyOf(cardDelete.project, cardDelete.number);
				const closed = cardDelete.archived === true;
				return /* @__PURE__ */ jsx(ConfirmDialog, {
					title: `Delete ${key} for good?`,
					text: `“${cardDelete.title}” and its comments are deleted, and every child, link and reference to it is cleaned up. This can not be undone.`,
					warning: closed ? null : "This item is not closed — Delete anyway removes it with force.",
					confirmLabel: closed ? "Delete item" : "Delete anyway",
					busy,
					error: cardDeleteError,
					onCancel: () => {
						setCardDelete(null);
						setCardDeleteError(null);
					},
					onConfirm: () => {
						performDelete(cardDelete).then((failure) => {
							if (failure === null) return;
							if (failure.code === "conflict") setCardDelete(failure.current ?? null);
							else if (failure.code === "not-found") setCardDelete(null);
							setCardDeleteError(failure.code === "not-found" ? null : failure.error);
						});
					}
				});
			})(),
			drag !== null && drag.active && /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-ghost pointer-events-none fixed z-[90] max-w-[220px] -translate-x-1/2 -translate-y-1/2 rotate-1 overflow-hidden text-ellipsis whitespace-nowrap rounded-[var(--kb-radius-card)] border border-primary bg-popover px-[9px] py-1.5 text-xs text-foreground shadow-[var(--shadow-pop)]",
				style: {
					left: drag.x,
					top: drag.y
				},
				children: drag.kind === "column" ? /* @__PURE__ */ jsxs(Fragment, { children: [
					/* @__PURE__ */ jsx(GripVertical, {
						size: 11,
						className: "inline align-[-1px] text-faint",
						"aria-hidden": "true"
					}),
					" ",
					drag.name
				] }) : /* @__PURE__ */ jsxs(Fragment, { children: [
					/* @__PURE__ */ jsxs("span", {
						className: "flex-none font-mono text-[10.5px] text-muted-foreground",
						children: ["#", drag.number]
					}),
					" ",
					drag.title
				] })
			})
		]
	}) });
}
async function activate(ctx) {
	const disposeAction = ctx.slots.register("sidebar.actions", {
		id: `${KANBAN_PANEL_ID}.action`,
		order: 50,
		title: "Kanban"
	}, KanbanActionButton);
	const disposeView = ctx.slots.register("main", {
		id: KANBAN_PANEL_ID,
		order: 50,
		title: "Kanban"
	}, KanbanPanel);
	return () => {
		if (typeof disposeView === "function") disposeView();
		if (typeof disposeAction === "function") disposeAction();
	};
}
export { activate };
