import type { PageProps, RequestContext } from 'fyrqo'
import { Editor } from '../../../components/Editor.tsx'

export function loader(ctx: RequestContext) {
  return { id: Number(ctx.params.id) }
}

export default function Workspace(props: PageProps<{ id: number }>) {
  const { id } = props.data
  return (
    <>
      <h1>Workspace {id}</h1>
      <Editor saved="saved" />
      <a id="next" href={`/workspaces/${id + 1}`} data-no-prefetch>
        Next workspace
      </a>
    </>
  )
}
