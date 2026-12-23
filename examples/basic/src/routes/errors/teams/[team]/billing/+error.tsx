import type { ErrorProps } from 'fyrqo'

export default function BillingError(props: ErrorProps) {
  return (
    <h1 class="billing-error">
      {props.status} in billing: {props.message}
    </h1>
  )
}
