/** Two forms whose answers are not pages: a JSON result, and a file to download. */
export default function Pay() {
  return (
    <>
      <h1>Pay</h1>
      <form method="post" action="/receipt">
        <input name="amount" aria-label="Amount" value="20" />
        <button type="submit" id="pay">
          Pay
        </button>
      </form>
      <form method="post" action="/export">
        <button type="submit" id="export">
          Export
        </button>
      </form>
    </>
  )
}
