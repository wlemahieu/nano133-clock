// Vite gives a file's text for an import that ends with "?raw". Vitest runs on Vite.
declare module "*?raw" {
  const text: string;
  export default text;
}
