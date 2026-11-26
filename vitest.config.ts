import { defineConfig } from 'vitest/config';

// Only this repo's own packages; the vendored engine packages are tested in the engine repo.
export default defineConfig({
  test: {
    projects: ['packages/*'],
  },
});
