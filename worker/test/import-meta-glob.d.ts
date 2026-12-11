// Vite's `import.meta.glob`, which vitest provides in the workers pool. Declared
// here because this package doesn't depend on vite (and its client types) directly.
interface ImportMeta {
  glob<T>(pattern: string, options: { eager: true; import: 'default' }): Record<string, T>;
}
