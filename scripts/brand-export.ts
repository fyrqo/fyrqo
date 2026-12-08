/**
 * Exports brand/logo.svg to PNG app icons (favicons, Apple touch icon, PWA, store listings).
 * Uses a local Chrome/Chromium through playwright-core; set CHROME_PATH if it is not at the default path.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const brand = join(import.meta.dir, '..', 'brand')
const out = join(brand, 'png')
mkdirSync(out, { recursive: true })
const svg = await Bun.file(join(brand, 'logo.svg')).text()
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
})
for (const size of [16, 32, 48, 180, 192, 512, 1024]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } })
  await page.setContent(
    `<html><body style="margin:0">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`,
  )
  await page.screenshot({ path: join(out, `fyrqo-${size}.png`), omitBackground: true })
  await page.close()
  console.log(`brand/png/fyrqo-${size}.png`)
}
await browser.close()
