import { defineConfig } from 'tsup'

// node22, not node24: the published bundle is plain JavaScript, and node:sqlite needs no flag from 22.13. Node 24 is
// a contributor requirement only: `node --test` reads the TypeScript sources directly via native type stripping.
export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  target: 'node22',
  clean: true,
  banner: { js: '#!/usr/bin/env node' },
  // Kept: node:sqlite exists only under its node: name, and stripping it imports a 'sqlite' package nobody has.
  removeNodeProtocol: false,
})
