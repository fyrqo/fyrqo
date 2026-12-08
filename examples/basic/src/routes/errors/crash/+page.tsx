export function loader(): never {
  throw new Error('secret database detail')
}

export default function Crash() {
  return <p>unreachable</p>
}
