/** Who runs the schedules of a jobs folder that several named apps have. */
export interface SharedSchedules {
  /** The folder, from the root of the project. */
  folder: string
  /** The apps that run them. */
  run: string[]
  /** The others: their servers run only what is sent to them. */
  left: string[]
}

const listed = new Intl.ListFormat('en')

/** What the build and the start say of them. */
export const schedulesNote = ({ folder, run, left }: SharedSchedules): string =>
  `jobs: the schedules of ${folder} run in ${listed.format(run)}, not in ${listed.format(left)} (another app runs them with \`server: { jobs: 'on' }\` of its own)`
