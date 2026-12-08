# Fyrqo brand

**Fyrqo** (pronounced *FEER-ko*). "Fyr" for fire and speed; the hard "q" makes the name unique and searchable.

Write the name as **Fyrqo** in prose and **fyrqo** in code, the CLI and the wordmark. Never write FYRQO or FyrQo.

## Mark

A four-point **spark** split into four shards, on an ember gradient tile. Three shards stay in place, dimmed;
the top-right one is lifted out and lit. No letters, so it reads the same in every language and at 16 px.
The spark is the "fyr" (fire, speed). The lifted shard is an island: a static page where only the interactive pieces ignite.

| File | Use |
| --- | --- |
| `logo.svg` | Primary app icon / avatar (GitHub org, npm, social) |
| `logo-dark.svg` | On light UI where an ink tile reads better, or as an alternative avatar |
| `logo-mono.svg` | One-colour contexts; uses `currentColor` (the shards are cut out of the tile) |
| `glyph.svg` | The spark alone, `currentColor`, for inline UI and very small sizes |
| `favicon.svg` | Browser favicon (same as `logo.svg`) |
| `wordmark.svg` / `wordmark-dark.svg` | Mark + "fyrqo", for light / dark backgrounds |
| `png/fyrqo-{16…1024}.png` | Raster exports (`bun run brand:export`) |

## Colour

| Token | Hex | Role |
| --- | --- | --- |
| Ember | `#FF6A00` | Primary |
| Flare | `#FF8A00` | Gradient start |
| Magenta | `#FF2D75` | Gradient end, accents |
| Ink | `#16121C` | Text, dark backgrounds |
| Paper | `#FFFAF5` | Light backgrounds |

The gradient always runs top-left to bottom-right: Flare → Ember → Magenta.

## Type

The wordmark uses **Space Grotesk 700**, lowercase, -1.5 letter spacing, with a fallback to Inter/system sans.
Before 1.0, convert the wordmark text to outlines so it renders the same everywhere.

## Clear space and sizing

- Keep clear space of at least 25% of the tile width on every side.
- Minimum size: 16 px for the tile, 12 px for `glyph.svg`.
- The tile corner radius is 15/64 of its width. Keep it when scaling.

## Don't

- Rotate, skew further, outline or add drop shadows to the mark.
- Recolour the gradient or swap its direction.
- Place the gradient tile on busy photography without a solid backing.
- Use the mark to imply official endorsement of a third-party product.

The code is MIT licensed. The **Fyrqo name and logo** identify the official project, so please don't use them for forks or products in a way that suggests endorsement. Linking to the project with the logo is fine.
