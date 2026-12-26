/**
 * The Release workflow, as far as it can be run without GitHub: which jobs run in each situation, and the shell
 * scripts that publish, with stand-ins for `npm`, `cargo`, `curl` and `gh` that note what they are called with.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ancestors, runStep, simulate, stepOf, workflow, writes } from './workflow-model.ts'

const release = workflow('release.yml')

describe('which jobs run', () => {
  const fyrqo = '["fyrqo@0.23.0"]'
  /** What `plan` answers on a commit whose changesets were just made into a version. */
  const fresh = { version: 'false', releases: fyrqo, npm: fyrqo, crates: fyrqo }
  const nothing = { version: 'false', releases: '[]', npm: '[]', crates: '[]' }
  const ran = (
    plan: Partial<typeof fresh>,
    ends: Record<string, string> = {},
    dryRun = false,
  ): string => {
    const outputs = Object.fromEntries(
      Object.entries({ ...nothing, ...plan }).map(([name, value]) => [`plan.${name}`, value]),
    )
    const look = (path: string): unknown =>
      path === 'github.repository' ? 'fyrqo/fyrqo' : path === 'inputs.dry-run' ? dryRun : undefined
    const results = simulate(release.jobs, { ends, outputs, look })
    return Object.keys(results)
      .filter((id) => results[id] !== 'skipped')
      .join(' ')
  }

  test('nothing is missing: the run ends after its first job', () => {
    expect(ran(nothing)).toBe('plan')
  })

  test('a fork releases nothing', () => {
    const results = simulate(release.jobs, { look: () => 'somebody/fyrqo' })
    expect(new Set(Object.values(results))).toEqual(new Set(['skipped']))
  })

  test('changesets wait: the version pull request, and no release', () => {
    expect(ran({ version: 'true' })).toBe('plan verified version version-pr')
  })

  test('a new version goes to npm, then crates.io, then gets its GitHub release', () => {
    expect(ran(fresh)).toBe('plan verified assemble starters crates-check publish crates announce')
    expect(ran({ ...fresh, crates: '[]' })).toBe('plan verified assemble starters publish announce')
  })

  test('a run again does only what is missing', () => {
    expect(ran({ ...fresh, npm: '[]' })).toBe(
      'plan verified assemble starters crates-check crates announce',
    )
    expect(ran({ ...fresh, npm: '[]', crates: '[]' })).toBe(
      'plan verified assemble starters announce',
    )
  })

  test('nothing goes out after a check that failed', () => {
    expect(ran(fresh, { verified: 'failure' })).toBe('plan verified')
    expect(ran({ version: 'true' }, { verified: 'failure' })).toBe('plan verified')
    expect(ran({ version: 'true' }, { version: 'failure' })).toBe('plan verified version')
    expect(ran(fresh, { assemble: 'failure' })).toBe('plan verified assemble')
    expect(ran(fresh, { starters: 'failure' })).toBe('plan verified assemble starters crates-check')
    expect(ran(fresh, { 'crates-check': 'failure' })).toBe(
      'plan verified assemble starters crates-check',
    )
    // The crates belong to an npm version that has to be out first; the GitHub release does not wait for them.
    expect(ran(fresh, { publish: 'failure' })).toBe(
      'plan verified assemble starters crates-check publish',
    )
    expect(ran(fresh, { crates: 'failure' })).toBe(
      'plan verified assemble starters crates-check publish crates announce',
    )
  })

  test('a dry run tries everything and has no job that writes', () => {
    expect(ran(fresh, {}, true)).toBe(
      'plan verified assemble starters crates-check publish-dry-run',
    )
    expect(ran({ ...fresh, version: 'true' }, {}, true)).toBe(
      'plan verified version assemble starters crates-check publish-dry-run',
    )
    const tried = ran({ ...fresh, version: 'true' }, {}, true).split(' ')
    for (const job of release.jobs.filter((j) => tried.includes(j.id)))
      expect({ id: job.id, writes: writes(job), environment: job.environment }).toEqual({
        id: job.id,
        writes: [],
        environment: '',
      })
  })

  test('whatever else happens, a job that writes runs only after CI has passed', () => {
    const writing = release.jobs.filter((job) => writes(job).length > 0)
    expect(writing.map((j) => j.id)).toEqual(['version-pr', 'publish', 'crates', 'announce'])
    for (const job of writing) expect(ancestors(release.jobs, job.id)).toContain('verified')
    // Every mix of failures among the jobs others wait for, of what is missing, and of a waiting changeset; and each
    // of them as a dry run.
    const needed = new Set(release.jobs.flatMap((job) => job.needs))
    const ids = [...needed].filter((id) => id !== 'plan')
    const wrong: string[] = []
    for (let mix = 0; mix < 2 ** (ids.length + 4); mix++) {
      const bit = (n: number): boolean => ((mix >> n) & 1) === 1
      const ends = Object.fromEntries(ids.map((id, n) => [id, bit(n) ? 'failure' : 'success']))
      const [version, releases, npm, crates] = [0, 1, 2, 3].map((n) => bit(ids.length + n))
      const list = (missing: boolean | undefined): string => (missing ? fyrqo : '[]')
      const what = { releases: list(releases), npm: list(npm), crates: list(crates) }
      const jobs = ran({ version: String(version), ...what }, ends).split(' ')
      const passed = jobs.includes('verified') && ends.verified === 'success'
      const tried = ran({ version: String(version), ...what }, ends, true).split(' ')
      for (const { id } of writing)
        if ((jobs.includes(id) && !passed) || tried.includes(id)) wrong.push(`${id} (${mix})`)
    }
    expect(wrong).toEqual([])
  })
})

describe('the scripts', () => {
  const dirs: string[] = []
  const temp = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'fyrqo-release-test-'))
    dirs.push(dir)
    return dir
  }
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })

  const hash = (algorithm: 'sha256' | 'sha512', file: string, as: 'hex' | 'base64'): string =>
    new Bun.CryptoHasher(algorithm).update(readFileSync(file)).digest(as)

  /** Writes an npm archive of the package `id` (`name@version`) with this text in it. */
  function archive(file: string, id: string, text = ''): void {
    const [name, version] = id.split('@')
    const pack = temp()
    mkdirSync(join(pack, 'package'))
    writeFileSync(join(pack, 'package/package.json'), JSON.stringify({ name, version, text }))
    Bun.spawnSync(['tar', '-czf', file, 'package'], { cwd: pack })
  }

  /** A release's folder as the artifact brings it: `files` by path, a `.tgz` as the archive of the package it names. */
  function artifact(files: Record<string, string>): { dir: string; sums: string } {
    const dir = temp()
    for (const [path, content] of Object.entries(files)) {
      const file = join(dir, 'release', path)
      mkdirSync(join(file, '..'), { recursive: true })
      if (path.endsWith('.tgz')) archive(file, content)
      else writeFileSync(file, content)
    }
    const sums = Object.keys(files).map(
      (path) => `${hash('sha256', join(dir, 'release', path), 'hex')}  ${path}`,
    )
    return { dir, sums: sums.join('\n') }
  }

  describe('wait for CI', () => {
    const step = stepOf(release, 'verified', '')
    const wait = (...answers: string[]) => {
      const dir = temp()
      writeFileSync(join(dir, 'answers'), `${answers.join('\n')}\n`)
      // Answers one line after the other, and fails on `down`.
      const gh = `line=$(head -1 "${dir}/answers"); sed -i 1d "${dir}/answers"; [ "$line" != down ] && echo "$line"`
      const env = { GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'c0ffee' }
      return runStep(step, dir, { gh, sleep: '' }, env)
    }

    test('until the run of this very commit has passed, over an answer that did not come', () => {
      const { code, calls } = wait('null null', 'in_progress null', 'down', 'completed success')
      expect(code).toBe(0)
      expect(calls.filter((c) => c.startsWith('sleep'))).toHaveLength(3)
      expect(calls[0]).toContain('ci.yml/runs?head_sha=c0ffee&event=push')
    })

    test('and stop at any other end', () => {
      for (const end of ['failure', 'cancelled', 'timed_out']) {
        const { code, out } = wait('in_progress null', `completed ${end}`)
        expect(code).toBe(1)
        expect(out).toContain(`::error::CI on c0ffee: ${end}.`)
      }
    })

    test('a dry run does not wait', () => {
      expect(step.if).toBe("env.DRY_RUN != 'true'")
    })
  })

  describe('publish to npm', () => {
    const step = stepOf(release, 'publish', 'Publish')
    const both = {
      'fyrqo@0.23.0/fyrqo-0.23.0.tgz': 'fyrqo@0.23.0',
      'create-fyrqo@0.11.9/create-fyrqo-0.11.9.tgz': 'create-fyrqo@0.11.9',
    }
    /** `there`: what npm has, the integrity by `name@version`. It shows what it is sent from the next question on. */
    const publish = (
      { dir, sums }: { dir: string; sums: string },
      packages: string[],
      there: Record<string, string> = {},
      dryRun = false,
    ) => {
      const known = Object.entries(there).map(([id, sri]) => `'view ${id} '*) echo ${sri} ;;`)
      const npm = `case "$*" in ${known.join(' ')}
        view*) cat "${dir}/sent-$2" 2> /dev/null || exit 1 ;;
        *--dry-run=false) id=$(basename "$(dirname "$2")")
          echo "sha512-$(openssl dgst -sha512 -binary "$2" | base64 -w0)" > "${dir}/sent-$id" ;;
      esac`
      const env = { PACKAGES: JSON.stringify(packages), SUMS: sums, DRY_RUN: String(dryRun) }
      const { code, out, calls } = runStep(step, dir, { npm, sleep: '' }, env)
      return { code, out, sent: calls.filter((c) => c.startsWith('npm publish')) }
    }
    const names = ['fyrqo@0.23.0', 'create-fyrqo@0.11.9']
    const flags = '--ignore-scripts --provenance --access public'

    test('each archive, in the order of the plan', () => {
      const files = artifact(both)
      const { code, sent } = publish(files, names)
      expect(code).toBe(0)
      const at = join(files.dir, 'release')
      expect(sent).toEqual([
        `npm publish ${at}/fyrqo@0.23.0/fyrqo-0.23.0.tgz ${flags} --dry-run=false`,
        `npm publish ${at}/create-fyrqo@0.11.9/create-fyrqo-0.11.9.tgz ${flags} --dry-run=false`,
      ])
    })

    test('but not one that npm has already', () => {
      const files = artifact(both)
      const file = join(files.dir, 'release/fyrqo@0.23.0/fyrqo-0.23.0.tgz')
      const mine = `sha512-${hash('sha512', file, 'base64')}`
      const { code, sent } = publish(files, names, { 'fyrqo@0.23.0': mine })
      expect(code).toBe(0)
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain('create-fyrqo')
      // Other bytes under this version: this release is not the one that is out.
      const other = publish(files, names, { 'fyrqo@0.23.0': 'sha512-other' })
      expect(other).toMatchObject({ code: 1, sent: [] })
      expect(other.out).toContain('::error::')
    })

    test('nor one an attempt before this one sent, which npm refuses before it shows it', () => {
      const files = artifact(both)
      const file = join(files.dir, 'release/fyrqo@0.23.0/fyrqo-0.23.0.tgz')
      const mine = `sha512-${hash('sha512', file, 'base64')}`
      /** npm answers `refusal` to fyrqo, and shows it as `shown` from the third question on. */
      const again = (refusal: string, shown: string) => {
        const count = join(files.dir, 'asked')
        writeFileSync(count, '')
        const npm = `case "$*" in
          'view fyrqo@'*) echo >> "${count}"; [ "$(wc -l < "${count}")" -gt 2 ] && echo "${shown}" ;;
          view*) exit 1 ;;
          *fyrqo@0.23.0/*) echo "npm error ${refusal}" >&2; exit 1 ;;
        esac`
        const env = { PACKAGES: JSON.stringify(names), SUMS: files.sums, DRY_RUN: 'false' }
        const { code, calls } = runStep(step, files.dir, { npm, sleep: '' }, env)
        const sent = calls.filter((c) => c.startsWith('npm publish') && c.includes('/create-'))
        return { code, sent: sent.length, waits: calls.filter((c) => c.startsWith('sleep')).length }
      }
      const refusal = 'You cannot publish over the previously published versions: 0.23.0.'
      expect(again(refusal, mine)).toEqual({ code: 0, sent: 1, waits: 2 })
      expect(again(refusal, 'sha512-other')).toEqual({ code: 1, sent: 0, waits: 2 })
      const never = again(refusal, '')
      expect(never).toMatchObject({ code: 1, sent: 0 })
      // Longer than the five minutes npm's servers may keep an older answer.
      expect(never.waits * 30).toBeGreaterThan(300)
      // Any other failure ends the job at once.
      expect(again('code E403', mine)).toEqual({ code: 1, sent: 0, waits: 0 })
    })

    test('and the next only when npm shows the one before, which it installs', () => {
      const files = artifact(both)
      const file = join(files.dir, 'release/fyrqo@0.23.0/fyrqo-0.23.0.tgz')
      const mine = `sha512-${hash('sha512', file, 'base64')}`
      /** npm takes both, and shows fyrqo as `shown` from the fourth question on. */
      const sent = (shown: string) => {
        const count = join(files.dir, 'asked')
        writeFileSync(count, '')
        const npm = `case "$*" in
          'view fyrqo@'*) echo >> "${count}"; [ "$(wc -l < "${count}")" -gt 3 ] && echo "${shown}" ;;
          view*) exit 1 ;;
        esac`
        const env = { PACKAGES: JSON.stringify(names), SUMS: files.sums, DRY_RUN: 'false' }
        const { code, calls } = runStep(step, files.dir, { npm, sleep: '' }, env)
        const order = calls.filter((c) => /^(sleep|npm publish)/.test(c))
        return { code, order: order.map((c) => /^sleep|(create-)?fyrqo(?=@)/.exec(c)?.[0]) }
      }
      const waits = ['sleep', 'sleep', 'sleep']
      expect(sent(mine)).toEqual({ code: 0, order: ['fyrqo', ...waits, 'create-fyrqo'] })
      expect(sent('sha512-other')).toEqual({ code: 1, order: ['fyrqo', ...waits] })
      expect(sent('').order).not.toContain('create-fyrqo')
    })

    test('and nothing at all when a file is not the one that was checked', () => {
      const files = artifact(both)
      archive(join(files.dir, 'release/fyrqo@0.23.0/fyrqo-0.23.0.tgz'), 'fyrqo@0.23.0', 'other')
      const { code, sent } = publish(files, names)
      expect(code).not.toBe(0)
      expect(sent).toEqual([])
    })

    test('nor a package that is not named, versioned or listed as it should be', () => {
      const wrong = artifact({ 'fyrqo@0.23.0/fyrqo-0.23.0.tgz': 'fyrqo@0.22.0' })
      expect(publish(wrong, ['fyrqo@0.23.0'])).toMatchObject({ code: 1, sent: [] })
      const foreign = artifact({ 'left-pad@1.0.0/left-pad-1.0.0.tgz': 'left-pad@1.0.0' })
      expect(publish(foreign, ['left-pad@1.0.0'])).toMatchObject({ code: 1, sent: [] })
      // In the folder, but with no checksum of the job that packed.
      const extra = artifact(both)
      const sums = extra.sums.split('\n')[0] ?? ''
      const { code, sent } = publish({ ...extra, sums }, ['create-fyrqo@0.11.9'])
      expect(code).toBe(1)
      expect(sent).toEqual([])
      // A list that cannot be read publishes nothing, and does not pass for a release.
      expect(publish(artifact(both), [])).toMatchObject({ sent: [] })
      expect(publish(artifact(both), []).code).not.toBe(0)
    })

    test('a dry run sends nothing, also for a version that is out', () => {
      const files = artifact(both)
      const { code, sent } = publish(files, names, { 'fyrqo@0.23.0': 'sha512-other' }, true)
      expect(code).toBe(0)
      expect(sent).toHaveLength(1)
      expect(sent[0]).toEndWith('--dry-run=true')
    })
  })

  describe('publish to crates.io', () => {
    const step = stepOf(release, 'crates', 'Publish')
    const publish = (status: string) => {
      // `fyrqo-macros` is out; everything else gets `status`.
      const curl = `case "$*" in */fyrqo-macros/0.23.0) echo 200 ;; *) echo ${status} ;; esac`
      const env = {
        CRATES: '["fyrqo-macros@0.23.0","fyrqo@0.23.0","fyrqo-server@0.23.0"]',
        GITHUB_REPOSITORY: 'o/r',
      }
      const { code, out, calls } = runStep(step, temp(), { curl, cargo: '' }, env)
      return { code, out, sent: calls.filter((c) => c.startsWith('cargo')) }
    }

    test('what is missing, in the order of the plan, without compiling', () => {
      expect(publish('404')).toMatchObject({
        code: 0,
        sent: [
          'cargo publish -p fyrqo --locked --no-verify',
          'cargo publish -p fyrqo-server --locked --no-verify',
        ],
      })
      expect(publish('200')).toMatchObject({ code: 0, sent: [] })
    })

    test('and stop when crates.io does not answer the question', () => {
      const { code, out, sent } = publish('503')
      expect(code).toBe(1)
      expect(sent).toEqual([])
      expect(out).toContain('::error::crates.io answered 503 for fyrqo@0.23.0')
    })

    test('only the files that were compiled', () => {
      const same = stepOf(release, 'crates', 'The crates are the files')
      expect(stepOf(release, 'crates-check', 'The crates are the files')).toEqual(same)
      const { dir, sums } = artifact({
        'fyrqo@0.23.0/fyrqo-0.23.0.tgz': 'fyrqo@0.23.0',
        'fyrqo@0.23.0/fyrqo-0.23.0.crate': 'crate',
        'fyrqo@0.23.0/fyrqo-0.23.0.crate.cdx.json': 'sbom',
        'fyrqo@0.23.0.md': 'notes',
      })
      writeFileSync(join(dir, 'fyrqo-0.23.0.crate'), 'crate')
      expect(runStep(same, dir, {}, { SUMS: sums }).code).toBe(0)
      writeFileSync(join(dir, 'fyrqo-0.23.0.crate'), 'another')
      expect(runStep(same, dir, {}, { SUMS: sums }).code).not.toBe(0)
      // No crate listed at all is no proof.
      expect(runStep(same, dir, {}, { SUMS: sums.split('\n')[0] ?? '' }).code).not.toBe(0)
    })
  })

  describe('announce', () => {
    const files = {
      'fyrqo@0.23.0/fyrqo-0.23.0.tgz': 'fyrqo@0.23.0',
      'fyrqo@0.23.0/fyrqo-0.23.0.crate': 'crate',
      'fyrqo@0.23.0/fyrqo-0.23.0.crate.cdx.json': 'sbom',
      'fyrqo@0.23.0.md': 'What is new',
      'create-fyrqo@0.11.9/create-fyrqo-0.11.9.tgz': 'create-fyrqo@0.11.9',
      'create-fyrqo@0.11.9.md': 'New apps',
    }
    /** `there`: the files of the releases GitHub has, by tag. */
    const announce = (cratesAreOut: boolean, there: Record<string, string[]> = {}, tags = '') => {
      const { dir, sums } = artifact(files)
      // Not made by the job that packed: never attested, never attached.
      writeFileSync(join(dir, 'release/fyrqo@0.23.0/planted.tgz'), 'x')
      const checked = runStep(
        stepOf(release, 'announce', 'The files are'),
        dir,
        {},
        { SUMS: sums, CRATES_ARE_OUT: String(cratesAreOut) },
      )
      expect(checked.code).toBe(0)
      const known = Object.entries(there).map(
        ([tag, names]) => `*releases/tags/${tag}\\ *) printf '%s\\n' ${names.join(' ')} ;;`,
      )
      const gh = `case "$*" in ${known.join(' ')} *releases/tags/*) exit 1 ;; *git/ref/tags/*) [[ "$*" == *"${tags || 'none'}" ]] ;; esac`
      const env = {
        GH_REPO: 'o/r',
        GITHUB_SHA: 'c0ffee',
        RELEASES: '["fyrqo@0.23.0","create-fyrqo@0.11.9"]',
      }
      const run = runStep(stepOf(release, 'announce', 'Tag and release'), dir, { gh }, env)
      expect(run.code).toBe(0)
      return {
        subjects: readFileSync(join(dir, 'subjects'), 'utf8')
          .replace(/^\w+ {2}/gm, '')
          .split('\n'),
        written: run.calls.filter((c) => /git\/refs|^gh release/.test(c)),
      }
    }
    const create = 'gh release create'

    test('tags this commit and makes each release with its text and its files', () => {
      const { subjects, written } = announce(true)
      expect(subjects.filter(Boolean)).toEqual([
        'fyrqo-0.23.0.tgz',
        'fyrqo-0.23.0.crate',
        'fyrqo-0.23.0.crate.cdx.json',
        'create-fyrqo-0.11.9.tgz',
      ])
      const f = 'fyrqo@0.23.0/fyrqo-0.23.0'
      expect(written).toEqual([
        'gh api repos/o/r/git/refs -f ref=refs/tags/fyrqo@0.23.0 -f sha=c0ffee',
        `${create} fyrqo@0.23.0 ${f}.tgz ${f}.crate ${f}.crate.cdx.json --verify-tag --title fyrqo@0.23.0 --notes-file fyrqo@0.23.0.md --latest=true`,
        'gh api repos/o/r/git/refs -f ref=refs/tags/create-fyrqo@0.11.9 -f sha=c0ffee',
        `${create} create-fyrqo@0.11.9 create-fyrqo@0.11.9/create-fyrqo-0.11.9.tgz --verify-tag --title create-fyrqo@0.11.9 --notes-file create-fyrqo@0.11.9.md --latest=false`,
      ])
    })

    test('leaves the crates out until crates.io has them, and adds them then', () => {
      const without = announce(false)
      expect(without.subjects.join(' ')).not.toMatch(/\.crate( |$)/)
      expect(without.written[1]).not.toMatch(/\.crate /)
      expect(without.written[1]).toContain('.crate.cdx.json')
      const { written } = announce(true, {
        'fyrqo@0.23.0': ['fyrqo-0.23.0.tgz', 'fyrqo-0.23.0.crate.cdx.json'],
        'create-fyrqo@0.11.9': ['create-fyrqo-0.11.9.tgz'],
      })
      expect(written).toEqual(['gh release upload fyrqo@0.23.0 fyrqo@0.23.0/fyrqo-0.23.0.crate'])
    })

    test('keeps a tag that is there', () => {
      const { written } = announce(
        true,
        { 'create-fyrqo@0.11.9': [files['create-fyrqo@0.11.9.md']] },
        'fyrqo@0.23.0',
      )
      expect(written[0]).toStartWith(`${create} fyrqo@0.23.0`)
    })
  })
})
