// Vitest 5 also picks up the compiled tests in dist/. Run only the sources.
export default { test: { exclude: ["**/node_modules/**", "**/dist/**"] } };
