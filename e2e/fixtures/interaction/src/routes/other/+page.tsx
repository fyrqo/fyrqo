export const head = { title: 'Other' }

/** A page client navigation morphs into: 300 rows of server-rendered markup and a link back. */
export default function OtherPage() {
  return (
    <>
      <h1 id="other">Other</h1>
      <a href="/" id="to-home">
        Home
      </a>
      <ul>
        {Array.from({ length: 300 }, (_, i) => (
          <li>Line {i}</li>
        ))}
      </ul>
    </>
  )
}
