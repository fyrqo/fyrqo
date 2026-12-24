import type { ErrorProps } from 'fyrqo'

export const head = ({ data }: { data: ErrorProps }) => ({ title: `Error ${data.status}` })

export default function BillingError(props: ErrorProps) {
  return (
    <h1 class="billing-error">
      {props.status} in billing: {props.message}
    </h1>
  )
}
