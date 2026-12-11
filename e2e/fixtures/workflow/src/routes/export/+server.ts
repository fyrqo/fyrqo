/** Answers a form with a file to keep. Only by POST: a GET for it would find nothing. */
export function POST() {
  return new Response('invoice,total\n1,20\n', {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="invoices.csv"',
    },
  })
}
