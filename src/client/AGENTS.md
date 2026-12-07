# Client rules (`src/client/`)

React 19 + Vite + Tailwind 4. These add to the root `AGENTS.md`.

- **Where things go**: `main.tsx` and `App.tsx` are the entry. Each top-level screen is `components/<Name>Screen.tsx`, and its parts live in `components/<domain>/` (`app`, `shell`, `today`, `inbox`, `pipeline`, `sources`) behind an `index.ts`. Shared building blocks are in `ui/`, helpers in `utils/`, and types shared with the server in `src/shared/types.ts`. Reuse a `ui/` primitive before writing a new one.
- **Screens**: design for 1080p and 4K desktop screens. Mobile is optional. Every view must work in light and dark themes (`theme.ts`) and at each Display size (Compact, Default, Large, `displaySize.ts`).
- **Styling**: use the theme colours defined under `@theme` in `index.css` (`bg-surface`, `text-ink-muted`, `accent` and so on) instead of fixed hex values, so both themes stay correct.
- **Server calls**: only the endpoints in `docs/04-api-reference.md`. If a screen needs new data, add the endpoint on the server side first.
- **Accessibility**: controls are reachable by keyboard and have labels. `npm run test:a11y` checks this.
- **Checks**: component tests live in `tests/ui/` (jsdom). For a visible change, run `npm run test:visual` and `npm run test:a11y` once at the end.
- **Docs**: a change the operator can see updates `docs/10-operator-guide.md`, and the "main screens" list in `README.md` when a screen changes. Product decisions, such as the Inbox "Top picks plus categories" layout and the Track/Pass decision log, are recorded in `docs/12` and `docs/14`: read them before reshaping a screen.
