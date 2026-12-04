// Only `main.tsx` imports a stylesheet, and only for its side effect. Bun's type
// checker follows TypeScript 7, which reports such an import it cannot resolve
// (TS2882) where `tsc` 5 stayed silent.
declare module '*.css';
