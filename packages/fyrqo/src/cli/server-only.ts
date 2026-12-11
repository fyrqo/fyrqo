/**
 * `import 'fyrqo/server-only'` marks the importing module as server-only (RFC 0015): the browser build fails,
 * with the import chain, when island code reaches it. There is nothing to run: the import itself is the mark.
 */
export {}
