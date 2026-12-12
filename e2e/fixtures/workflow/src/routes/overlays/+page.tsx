import { Overlays } from '../../components/Overlays.tsx'

export const head = { title: 'Overlays' }

/** A page whose menus, dialog and drawer hold links: `e2e/overlay.test.ts` follows them. */
export default function OverlaysPage() {
  return (
    <>
      <h1>Overlays</h1>
      <Overlays />
      {/* Two screens down, so going to it is a scroll the test can see. */}
      <h2 id="place" style="margin-block-start: 1600px">
        A place on this page
      </h2>
      <p style="block-size: 900px">The end</p>
    </>
  )
}
