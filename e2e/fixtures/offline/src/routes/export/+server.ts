/** A file to save, a few MB of it: a link to it is a visit like any other. */
export const GET = () =>
  new Response(new Uint8Array(4_000_000), {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="export.bin"',
    },
  })
