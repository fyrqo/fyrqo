  // Each entry has its own routes and production listener.
  services: {
    {{front}}: { entry: 'src/server.ts', port: 3100{{localization}} },
    api: { entry: 'services/api/server.ts', port: 3101 },
  },
  isolation: 'error',
