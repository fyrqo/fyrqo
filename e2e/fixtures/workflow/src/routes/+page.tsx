export const head = { title: 'Workflow' }

export default function Home() {
  return (
    <>
      <h1>Workflow</h1>
      <a id="legacy" href="/legacy" data-no-prefetch>
        The record's old address
      </a>
      <a id="direct" href="/records/1" data-no-prefetch>
        Record 1
      </a>
    </>
  )
}
