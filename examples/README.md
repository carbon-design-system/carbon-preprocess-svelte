# Examples

Runnable set-ups, which the end-to-end tests build. Each one's README has its commands.

| Example | Bundler | Svelte | Shows |
| :--- | :--- | :--- | :--- |
| [sveltekit](sveltekit) | SvelteKit | latest | `optimizeImports`, `optimizeCss` |
| [sveltekit-matrix@svelte-5](sveltekit-matrix@svelte-5) | SvelteKit | 5 | sizes with each optimization, prerendered and hydrated |
| [astro](astro) | Astro | 5 | all three, on an island |
| [vite](vite) | Vite 5 | 4 | `optimizeImports`, `optimizeCss` |
| [vite@svelte-5](vite@svelte-5) | Vite | 5 | `optimizeCss` on one small app per component |
| [vite@carbon-0.85](vite@carbon-0.85) | Vite 5 | 4 | an older Carbon |
| [vite-matrix@svelte-4](vite-matrix@svelte-4) | Vite 5 | 4 | sizes with each optimization |
| [vite-matrix@svelte-5](vite-matrix@svelte-5) | Vite | 5 | the same, and `hydration: false` |
| [rollup](rollup) | Rollup | 4 | all three |
| [rolldown](rolldown) | Rolldown | 4 | all three |
| [webpack](webpack) | webpack | 4 | all three |
| [webpack@svelte-5](webpack@svelte-5) | webpack | 5 | all three |
| [rspack](rspack) | Rspack | 5 | all three |

"All three" are `optimizeImports`, the CSS pruning and, with `build:optimized`, the component rewriting.
