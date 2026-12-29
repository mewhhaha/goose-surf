# Leads that did not hold up in framework apps

Measured in production builds of small apps written for this round: React (plain list, MUI, router with
dnd-kit, Radix and TanStack Virtual, Recharts), Vue with Element Plus, Svelte, Solid, and Lit with Shoelace.

- **js 2, `setAttribute` and `classList` are never compiled:** true, but small. `setAttribute` is 46 of 5255 ms in Vue route changes and 33 of 1569 ms in the load. 1000 buttons with six such calls each take 53 ms (`attributes`; Chromium 3.5).
- **js 4, derived class constructors:** 4000 elements of a class three levels deep take 43 ms (`derived`; Chromium 7.3), about 10 microseconds each. A page has some hundred of them, so 1 to 5 ms. The slow Lit page had other causes (findings 1 and 4).
- **Writing `style.transform` over and over while dragging:** does not depend on the size of the page, 17 to 19 ms for 50 writes and reads at 250 to 1000 rows (`transformRead`). Only the first transform is slow (finding 3).
- **Starting many animations:** linear, 42 ms for 400 (`startAnimations`; Chromium 13). The cost of FLIP is the layout in between.
- **Tables:** prepending a row to 1000 rows takes 16 ms (`tableRow`; Chromium 5.8), linear. Part of finding 5, no cause of its own.
- **Changing one plain element beside many shadow roots:** restyles only what changed, 1.4 ms at 400 roots. Only a new or changed sheet is slow (finding 4).
- **Screenshots after a change:** often faster than in Chromium. The slow ones came from findings 2 and 4.
- **Virtual lists, routing and Radix dialogs in React:** near Chromium or better, except for drag and drop (210 against 57 ms to start a drag, not explained).

## Seen, but not followed to a finding

- **Garbage collection between commands:** 17% of the page's CPU time in the MUI app, 8% in Vue, 7% in Svelte, about 50 to 70 ms each time and sometimes before a screenshot. No small case and no experiment yet; `gc_idle` in `src/es_gc.goose` is the place to look.
- **Opening a Shoelace dialog or menu:** still 0.7 to 1.4 seconds of script with finding 1 patched. Profiled only for adding and removing items.

## On the new version without C and JIT (6a32e8e)

No finding is gone. The numbers above are from the old version. Measured again:

- **js 2:** there is no compiler any more, so the lead is void. The same 1000 buttons take 109 ms instead of 53, about 18 microseconds a call.
- **js 4:** void for the same reason. 4000 elements take 80 ms instead of 43.
- **Repeated `style.transform`:** still does not hold up, 9 to 16 ms.
- **Starting animations:** 85 ms for 400, still linear. **Tables:** 28 ms for 1000 rows.
- **Whole apps:** steps that are mostly the page's own JavaScript take 2 to 4 times as long, for example 791 instead of 286 ms to open a MUI dialog. That is the interpreter, not a cause of its own.
