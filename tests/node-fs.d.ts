// Minimal declaration for reading fixtures (the project does not depend on @types/node).
declare module 'node:fs' {
  export function readFileSync(path: URL | string, encoding: 'utf8'): string;
}
