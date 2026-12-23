import type { LayoutProps } from 'fyrqo'
import { Shell } from '../../components/Shell.tsx'

export default function AppLayout(props: LayoutProps) {
  return <Shell client:load>{props.children}</Shell>
}
