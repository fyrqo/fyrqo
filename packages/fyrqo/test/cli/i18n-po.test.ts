import { describe, expect, test } from 'bun:test'
import vectors from '../../spec/fixtures/i18n.json'
import { evalPlural, formOrder, pluralRule } from '../../src/cli/i18n/plural.ts'
import {
  mergeCatalog,
  type PoFile,
  parseJsonCatalog,
  parsePo,
  pruneCatalog,
  similarity,
  writePo,
} from '../../src/cli/i18n/po.ts'

const PO = `msgid ""
msgstr ""
"Language: es\\n"
"Plural-Forms: nplurals=3; plural=n == 1 ? 0 : n != 0 && n % 1000000 == 0 ? 1 : 2;\\n"

# A person's comment
#. Shown on a button
#: src/a.tsx:3
#: src/b.tsx:9
#, ai, ai-model=x
msgctxt "verb"
msgid "Save"
msgstr "Guardar"

#: src/a.tsx:5
msgid "One \\"quoted\\" line"
msgstr ""

#: src/a.tsx:7
msgid "# item"
msgid_plural "# items"
msgstr[0] "# elemento"
msgstr[1] "# de elementos"
msgstr[2] "# elementos"

#~ msgid "Gone"
#~ msgstr "Ido"
`

describe('.po files', () => {
  test('read and written back byte for byte', () => {
    const file = parsePo(PO)
    expect(file.header).toEqual([
      ['Language', 'es'],
      ['Plural-Forms', 'nplurals=3; plural=n == 1 ? 0 : n != 0 && n % 1000000 == 0 ? 1 : 2;'],
    ])
    const save = file.entries[0]
    expect(save).toMatchObject({
      msgctxt: 'verb',
      msgid: 'Save',
      msgstr: ['Guardar'],
      references: ['src/a.tsx:3', 'src/b.tsx:9'],
      notes: ['Shown on a button'],
      comments: ["A person's comment"],
      flags: ['ai', 'ai-model=x'],
    })
    expect(file.entries[1]?.msgid).toBe('One "quoted" line')
    expect(file.entries[2]?.msgstr).toEqual(['# elemento', '# de elementos', '# elementos'])
    expect(file.entries[3]).toMatchObject({ msgid: 'Gone', obsolete: true })
    expect(parsePo(writePo(file))).toEqual(file)
    expect(writePo(parsePo(writePo(file)))).toBe(writePo(file))
  })

  test('what others wrote stays: comments above the header, the old source of a removed text', () => {
    const above = '# Spanish translation of Shop.\n# Jane Doe, 2026.\n#\n'
    const old = `
#, fuzzy
#~| msgctxt "noun"
#~| msgid "Guard"
#~ msgctxt "noun"
#~ msgid "Guards"
#~ msgstr "Guarda"
`
    const text = above + writePo(parsePo(PO)) + old
    expect(writePo(parsePo(text))).toBe(text)
    const messages = [msg('Save', 'src/a.tsx:3', { key: 'verb\u0004Save', context: 'verb' })]
    const merged = writePo(mergeCatalog(parsePo(text), messages, 3, undefined, true))
    expect(merged).toStartWith(above)
    // As one app of several that share the file writes it: the next one can read it.
    expect(writePo(parsePo(merged))).toBe(merged)
  })

  test('long lines wrap at a fixed width', () => {
    const long = 'word '.repeat(30).trim()
    const text = writePo({
      header: [],
      entries: [{ msgid: long, msgstr: [''], references: [], notes: [], comments: [], flags: [] }],
    })
    expect(text.split('\n').every((l) => l.length <= 79)).toBe(true)
    expect(parsePo(text).entries[0]?.msgid).toBe(long)
  })
})

const msg = (msgid: string, ref: string, extra: object = {}) => ({
  key: msgid,
  msgid,
  notes: [],
  references: [ref],
  ...extra,
})

describe('merging the code into a catalog', () => {
  test('human translations are kept; references follow the code; order is by first reference', () => {
    const file = parsePo(PO)
    const merged = mergeCatalog(
      file,
      [
        msg('New text', 'src/0.tsx:1'),
        { ...msg('Save', 'src/z.tsx:1'), key: 'verb\u0004Save', context: 'verb' },
      ],
      3,
    )
    expect(
      merged.entries.map((e) => [e.msgid, e.references[0] ?? '', e.obsolete ?? false]),
    ).toEqual([
      ['New text', 'src/0.tsx:1', false],
      ['Save', 'src/z.tsx:1', false],
      ['# item', '', true],
      ['Gone', '', true],
    ])
    expect(merged.entries[1]?.msgstr).toEqual(['Guardar'])
    expect(merged.entries[1]?.flags).toEqual(['ai', 'ai-model=x'])
  })

  describe('a refactor that renames slots', () => {
    const entry = (msgid: string, msgstr: string[], extra: object = {}) => ({
      ...{ msgid, msgstr, references: ['src/a.tsx:1'], notes: [], comments: ['ours'], flags: [] },
      ...extra,
    })
    /** The entry of the one message of the code, after the merge. */
    const after = (old: ReturnType<typeof entry>[], msgid: string, extra: object = {}) =>
      mergeCatalog({ header: [], entries: old }, [msg(msgid, 'src/a.tsx:9', extra)], 2).entries[0]

    test('keeps the approved translation, with the new names', () => {
      const old = entry('{0} min read', ['{0} min de lecture'])
      const code = [msg('{minutes} min read', 'src/b.tsx:4')]
      const [now, before] = mergeCatalog({ header: [], entries: [old] }, code, 2).entries
      expect(now).toEqual(
        entry('{minutes} min read', ['{minutes} min de lecture'], { references: ['src/b.tsx:4'] }),
      )
      expect(before).toMatchObject({ msgid: '{0} min read', obsolete: true })
    })

    test('in every place, form and tag, and in the order of the translation', () => {
      const several = entry('<0>{0}</0> of {1}, {0}', ['{1}: {0}, <0>{0}</0> \\{0}'])
      expect(after([several], '<0>{done}</0> of {all}, {done}')).toMatchObject({
        msgstr: ['{all}: {done}, <0>{done}</0> \\{0}'],
        flags: [],
      })
      const forms = entry('# file in {0}', ['# fichier dans {0}', '# fichiers dans {0}'], {
        msgid_plural: '# files in {0}',
      })
      expect(after([forms], '# file in {dir}', { plural: '# files in {dir}' })).toMatchObject({
        msgid_plural: '# files in {dir}',
        msgstr: ['# fichier dans {dir}', '# fichiers dans {dir}'],
        flags: [],
      })
    })

    test('a draft stays a draft', () => {
      for (const flag of ['fuzzy', 'ai'])
        expect(after([entry('{0} left', ['{0}'], { flags: [flag] })], '{n} left')?.flags).toEqual([
          flag,
        ])
    })

    test('other words, another number of slots or another order need a look', () => {
      for (const [was, is] of [
        ['{0} min read', '{minutes} min to read'],
        ['{0} of {1} pages', '{done} of {done} pages'],
        ['{a} of {a} pages', '{a} of {b} pages'],
        ['{a} of {b} pages', '{b} of {a} pages'],
        ['{a} of {b} pages', '{b} of {c} pages'],
        ['{0} min read', '{minutes} min read {0}'],
        ['<0>{0}</0> min read', '<1>{n}</1> min read'],
      ] as const) {
        const now = after([entry(was, [was])], is)
        // Carried over as a suggestion, or not at all.
        expect([was, is, now?.flags]).toEqual([was, is, now?.msgstr[0] ? ['fuzzy'] : []])
        expect(now?.msgstr[0] ?? '').toBe(now?.flags.length ? was : '')
      }
    })

    test('of two that say the same, the one from this place', () => {
      const two = [
        entry('{0} open', ['{0} ouvert'], { references: ['src/b.tsx:1'] }),
        entry('{1} open', ['{1} ouverts'], { references: ['src/a.tsx:9'] }),
      ]
      expect(after(two, '{n} open')).toMatchObject({ msgstr: ['{n} ouverts'], flags: [] })
      // Nothing says which one it was.
      const apart = two.map((e) => ({ ...e, references: [] }))
      expect(after(apart, '{n} open')?.flags).toEqual(['fuzzy'])
    })
  })

  test('a changed source keeps its translation as fuzzy, the old entry becomes obsolete', () => {
    const file = parsePo(PO)
    const merged = mergeCatalog(file, [msg('# items', 'src/a.tsx:7', { plural: '# items!' })], 3)
    // Same key, the plural changed: needs a look.
    expect(merged.entries[0]?.flags).toContain('fuzzy')
    const renamed = mergeCatalog(
      {
        header: [],
        entries: [
          {
            msgid: 'Start your free trial',
            msgstr: ['Empieza tu prueba gratis'],
            references: [],
            notes: [],
            comments: [],
            flags: [],
          },
        ],
      },
      [msg('Start your free trial now', 'src/a.tsx:1')],
      2,
    )
    expect(renamed.entries[0]).toMatchObject({
      msgid: 'Start your free trial now',
      msgstr: ['Empieza tu prueba gratis'],
      flags: ['fuzzy'],
      previous: { msgid: 'Start your free trial' },
    })
    // The exact old entry is kept, obsolete (a revert brings it back).
    expect(renamed.entries[1]).toMatchObject({ msgid: 'Start your free trial', obsolete: true })
    expect(similarity('kitten', 'sitting')).toBeCloseTo(1 - 3 / 7)
  })

  test('`i18n.fuzzyMatch` sets how alike two texts must be to carry a translation over', () => {
    const old = (): PoFile => ({
      header: [],
      entries: [
        {
          msgid: 'Start your free trial',
          msgstr: ['Empieza tu prueba gratis'],
          references: [],
          notes: [],
          comments: [],
          flags: [],
        },
      ],
    })
    const now = [msg('Start your free trial now', 'src/a.tsx:1')]
    // The two texts are 84% alike: kept at the default (0.6), not when the app asks for 0.9 or for exact (1).
    expect(similarity('Start your free trial', 'Start your free trial now')).toBeCloseTo(0.84)
    expect(mergeCatalog(old(), now, 2).entries[0]?.msgstr).toEqual(['Empieza tu prueba gratis'])
    expect(mergeCatalog(old(), now, 2, 0.9).entries[0]).toMatchObject({ msgstr: [''], flags: [] })
    expect(mergeCatalog(old(), now, 2, 1).entries[0]).toMatchObject({ msgstr: [''], flags: [] })
    // A looser match carries more over.
    expect(mergeCatalog(old(), [msg('Start now', 'src/a.tsx:1')], 2).entries[0]?.msgstr).toEqual([
      '',
    ])
    expect(
      mergeCatalog(old(), [msg('Start now', 'src/a.tsx:1')], 2, 0.2).entries[0]?.flags,
    ).toEqual(['fuzzy'])
  })

  test('removed text is obsolete until pruned; untranslated removed text goes', () => {
    const merged = mergeCatalog(parsePo(PO), [], 3)
    expect(merged.entries.every((e) => e.obsolete)).toBe(true)
    expect(merged.entries.map((e) => e.msgid)).not.toContain('One "quoted" line')
    expect(pruneCatalog(merged)).toEqual({ file: { ...merged, entries: [] }, removed: 3 })
  })

  test('extraction twice changes nothing', () => {
    const once = mergeCatalog(parsePo(PO), [msg('Save', 'src/a.tsx:3')], 3)
    expect(writePo(mergeCatalog(parsePo(writePo(once)), [msg('Save', 'src/a.tsx:3')], 3))).toBe(
      writePo(once),
    )
  })
})

describe('plural forms', () => {
  test('the gettext expression agrees with Intl.PluralRules', () => {
    for (const locale of [
      'en',
      'fr',
      'es',
      'pt',
      'de',
      'ru',
      'pl',
      'cs',
      'ar',
      'ja',
      'he',
      'lt',
      'lv',
      'ro',
      'sl',
      'ga',
      'cy',
      'uk',
      'br',
    ]) {
      const { categories, expr } = pluralRule(locale)
      const rules = new Intl.PluralRules(locale)
      for (let n = 0; n <= 300; n++)
        expect([locale, n, categories[evalPlural(expr, n)]]).toEqual([locale, n, rules.select(n)])
    }
  })
})

describe('the plural forms of a file from another tool', () => {
  // The rules of the gettext manual, and two that translation services write.
  const slavic = 'n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2'
  const files: [string, string, number[]][] = [
    ['es', 'nplurals=2; plural=(n != 1);', [0, 1, 1]],
    ['fr', 'nplurals=2; plural=(n > 1);', [0, 1, 1]],
    ['fr', 'nplurals=2; plural=n != 1', [0, 1, 1]],
    ['ru', `nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : ${slavic});`, [0, 1, 2, 2]],
    ['pl', `nplurals=3; plural=(n==1 ? 0 : ${slavic});`, [0, 1, 2, 2]],
    ['cs', 'nplurals=3; plural=(n==1) ? 0 : (n>=2 && n<=4) ? 1 : 2;', [0, 1, 2, 2]],
    ['lv', 'nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n != 0 ? 1 : 2);', [2, 0, 1]],
    [
      'sl',
      'nplurals=4; plural=(n%100==1 ? 1 : n%100==2 ? 2 : n%100==3 || n%100==4 ? 3 : 0);',
      [1, 2, 3, 0],
    ],
    ['he', 'nplurals=4; plural=(n==1) ? 0 : (n==2) ? 1 : (n>10 && n%10==0) ? 2 : 3;', [0, 1, 3]],
    ['ja', 'nplurals=1; plural=0;', [0]],
  ]
  for (const [locale, header, order] of files)
    test(`${locale}: ${header}`, () => {
      expect(formOrder(header, locale)?.order).toEqual(order)
      // These draw a line elsewhere: 10 to 20 in Latvian, 20, 30, … in Hebrew, 0 in the French one.
      if (['lv', 'he'].includes(locale) || header.endsWith('n != 1')) return
      const [, theirs = ''] = /plural=([^;]+)/.exec(header) ?? []
      const { expr } = pluralRule(locale)
      for (let n = 0; n <= 300; n++)
        expect([n, order[evalPlural(expr, n)]]).toEqual([n, evalPlural(theirs, n)])
    })
  test('a template says nothing; a rule that cannot be read is refused', () => {
    expect(formOrder('nplurals=INTEGER; plural=EXPRESSION;', 'es')).toBeUndefined()
    for (const [header, why] of [
      ['nplurals=2', '`nplurals` is not a number'],
      ['nplurals=2; plural=n / 2;', 'unexpected "/ 2"'],
      ['nplurals=2; plural=(n != 1;', '")" is missing'],
      ['nplurals=2; plural=n > 1 ? 1;', '":" is missing'],
      ['nplurals=2; plural=n >;', 'a number is missing'],
      ['nplurals=2; plural=n n;', 'unexpected "n"'],
      ['nplurals=2; plural=n > 1 ? 2 : 0;', '2 takes form 2 of 2'],
    ] as const)
      expect(() => formOrder(header, 'es')).toThrow(why)
  })
})

// The expressions the build writes give `Intl`'s category; Rust evaluates the same ones
// (crates/fyrqo/tests/i18n_spec.rs).
describe('plural rules (spec vectors)', () => {
  for (const c of vectors.plural)
    test(c.locale, () => {
      expect(pluralRule(c.locale)).toEqual({ categories: c.categories, expr: c.expr })
      expect(c.n.map((n) => evalPlural(c.expr, n))).toEqual(c.expect)
    })
})

test('catalog conflicts fail with the file and line, including repeated or malformed translation fields', () => {
  for (const bad of [
    '<<<<<<< HEAD',
    '=======',
    '>>>>>>> other',
    'msgstr "again"',
    'msgstr[0] "again"',
    '"unclosed',
    'msgstr[99999999] "value"',
  ]) {
    expect(() => parsePo(`msgid "Save"\nmsgstr "Guardar"\n${bad}\n`, 'es.po')).toThrow('es.po:3')
  }
  expect(parsePo('msgid "Save"\nmsgstr "Guar"\n"dar"').entries[0]?.msgstr).toEqual(['Guardar'])
})

describe('a message that a merge of two branches left twice', () => {
  const used = (text: string, flags = '') =>
    `${flags && `#, ${flags}\n`}#: src/b.tsx:4\nmsgid "Save changes"\nmsgstr "${text}"\n`
  const removed = (text: string, flags = '') =>
    `${flags && `#, ${flags}\n`}#~ msgid "Save changes"\n#~ msgstr "${text}"\n`
  const read = (...entries: string[]) => {
    const messages = [msg('Save changes', 'src/b.tsx:9')]
    const { entries: after } = mergeCatalog(parsePo(entries.join('\n'), 'es.po'), messages, 3)
    return after.map((e) => [e.msgstr[0], e.flags.join(), !!e.obsolete, e.references.join()])
  }
  const cases: [string, string, string, string, string][] = [
    ['the correction in use, not the removed text', 'Guardar cambios', '', 'Salvar cambios', ''],
    ['a draft in use, not a removed draft', 'Guardar', 'ai', 'Salvar', 'ai'],
    ['a rejected draft stays rejected', '', 'rejected', 'Salvar', 'ai'],
  ]
  for (const [name, text, flags, old, oldFlags] of cases)
    test(name, () => {
      const kept = [[text, flags, false, 'src/b.tsx:9']]
      expect(read(used(text, flags), removed(old, oldFlags))).toEqual(kept)
      expect(read(removed(old, oldFlags), used(text, flags))).toEqual(kept)
    })
  test('what a person approved, though it is the removed one, before a draft or nothing', () => {
    for (const [text, flags] of [
      ['Guardar', 'ai'],
      ['Guardar', 'fuzzy'],
      ['', ''],
    ] as const) {
      const kept = [['Salvar cambios', '', false, 'src/b.tsx:9']]
      expect(read(used(text, flags), removed('Salvar cambios'))).toEqual(kept)
      expect(read(removed('Salvar cambios'), used(text, flags))).toEqual(kept)
    }
  })
  test('the first forms of a plural that a person wrote, not a removed draft of all', () => {
    const forms = (texts: string[], start = '') =>
      [
        'msgid "# item"',
        'msgid_plural "# items"',
        ...texts.map((text, i) => `msgstr[${i}] "${text}"`),
      ]
        .map((line) => `${start}${line}\n`)
        .join('')
    const begun = forms(['# elemento', '', ''])
    const draft = `#, ai\n${forms(['# cosa', '# de cosas', '# cosas'], '#~ ')}`
    for (const text of [`${begun}\n${draft}`, `${draft}\n${begun}`])
      expect(parsePo(text).entries.map((e) => e.msgstr)).toEqual([['# elemento', '', '']])
  })
  test('in a JSON catalog too, and once when both are removed', () => {
    const entry = (text: string, obsolete: boolean) => ({
      msgid: 'Save changes',
      msgstr: [text],
      ...(obsolete ? { obsolete } : {}),
    })
    const json = (...entries: object[]) =>
      parseJsonCatalog(JSON.stringify({ entries })).entries.map((e) => [e.msgstr[0], !!e.obsolete])
    expect(json(entry('Guardar', false), entry('Salvar', true))).toEqual([['Guardar', false]])
    expect(json(entry('Salvar', true), entry('Guardar', false))).toEqual([['Guardar', false]])
    expect(json(entry('Salvar', true), entry('Guardar', true))).toEqual([['Guardar', true]])
  })
})

describe('a JSON catalog', () => {
  const read = (entry: object) =>
    parseJsonCatalog(JSON.stringify({ entries: [entry] }), 'es.json').entries

  test('takes a text for the translation of a message without plural forms', () => {
    const file = { header: [], entries: read({ msgid: 'Help', msgstr: 'Ayuda' }) }
    expect(mergeCatalog(file, [msg('Help', 'src/a.tsx:1')], 3).entries).toMatchObject([
      { msgid: 'Help', msgstr: ['Ayuda'], references: ['src/a.tsx:1'] },
    ])
  })
  test('keeps the fields of a tool and the order of all, and reads `null` as no field', () => {
    const entry = { msgctxt: 'verb', id: 7, msgid: 'Save', msgstr: ['Guardar'], msgid_plural: null }
    const lists = { references: [], notes: [], comments: [], flags: [] }
    const { msgid_plural: _, ...kept } = { ...entry, ...lists }
    expect(JSON.stringify(read(entry))).toBe(JSON.stringify([kept]))
  })
  test('is refused with its file and entry where a field is of another kind', () => {
    const cases: [object, string][] = [
      [{ msgstr: ['x'] }, 'es.json: Entry 1: `msgid` must be a text'],
      [{ msgid: 'Help', msgstr: 7 }, 'es.json: "Help": `msgstr` must be a list of texts'],
      [{ msgid: 'Help', msgstr: ['a', 1] }, 'es.json: "Help": `msgstr` must be a list of texts'],
      [
        { msgid: '# file', msgid_plural: '# files', msgstr: '# archivos' },
        'es.json: "# file": `msgstr` must be a list of texts, one for each plural form',
      ],
      [{ msgid: 'Help', flags: 'ai' }, 'es.json: "Help": `flags` must be a list of texts'],
      [{ msgid: 'Help', msgctxt: 1 }, 'es.json: "Help": `msgctxt` must be a text'],
      [{ msgid: 'Help', obsolete: 'no' }, 'es.json: "Help": `obsolete` must be a boolean'],
      [{ msgid: 'Help', previous: 'Aid' }, 'es.json: "Help": `previous` must be an object'],
    ]
    for (const [entry, message] of cases) expect(() => read(entry)).toThrow(message)
    const twice = [{ msgid: 'Help' }, { msgid: 'Help' }]
    for (const [data, message] of [
      [[], 'es.json: Expected an object with'],
      [{ entries: {} }, 'es.json: Expected an object with'],
      [{ header: { Language: 1 } }, 'es.json: The header `Language` must be a text'],
      [{ entries: twice }, 'es.json: "Help": Duplicate entry'],
    ] as const)
      expect(() => parseJsonCatalog(JSON.stringify(data), 'es.json')).toThrow(message)
  })
  test('is refused by line where a merge left its markers, else with the file', () => {
    const conflict = '{\n  "entries": [\n<<<<<<< HEAD\n  ]\n=======\n'
    expect(() => parseJsonCatalog(conflict, 'es.json')).toThrow(
      'es.json:3: Unresolved merge conflict',
    )
    expect(() => parseJsonCatalog('{"entries": [}', 'es.json')).toThrow('es.json: ')
  })
})

test('bounded fuzzy matching preserves exact distance decisions and always keeps exact translations', () => {
  const words = ['a', 'bc', 'axbc', 'abcde', 'kitten', 'sitting', 'x'.repeat(100)]
  for (const a of words)
    for (const b of words)
      for (const limit of [0.2, 0.6, 0.9, 1]) {
        const exact = similarity(a, b)
        const limited = similarity(a, b, limit)
        expect(limited >= limit).toBe(exact >= limit)
        if (exact >= limit) expect(limited).toBe(exact)
      }
  const entries = Array.from({ length: 600 }, (_, i) => ({
    msgid: `${i}${'a'.repeat(96)}`,
    msgstr: ['translated'],
    comments: [],
    flags: [],
    references: [],
    notes: [],
  }))
  const messages = entries.map((_, i) => ({
    key: `${i}${'z'.repeat(96)}`,
    msgid: `${i}${'z'.repeat(96)}`,
    references: [],
    notes: [],
  }))
  const exact = entries[0]?.msgid ?? 'first'
  messages.push({ key: exact, msgid: exact, references: [], notes: [] })
  const merged = mergeCatalog({ entries, header: [] }, messages, 2)
  expect(merged.entries.find((e) => e.msgid === exact)?.msgstr).toEqual(['translated'])
  expect(merged.entries.filter((e) => e.obsolete)).toHaveLength(599)
  expect(merged.entries.some((e) => e.flags.includes('fuzzy'))).toBe(false)
})
