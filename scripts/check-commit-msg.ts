/** Validates a Conventional Commits header. Used by lefthook's commit-msg hook. */
const file = process.argv[2]
if (!file) process.exit(0)
const header = (await Bun.file(file).text()).split('\n')[0] ?? ''
const pattern =
  /^(feat|fix|perf|refactor|docs|test|build|ci|chore|revert|style)(\([\w-]+\))?!?: .{1,100}$/
if (!pattern.test(header) && !header.startsWith('Merge ') && !header.startsWith('Revert ')) {
  console.error(
    `Commit message must follow Conventional Commits, e.g. "feat(compiler): add source maps".\nGot: "${header}"`,
  )
  process.exit(1)
}

export {}
