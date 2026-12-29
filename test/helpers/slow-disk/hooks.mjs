// Redirects 'node:fs/promises' to slow-fs.mjs, but only when RK3326_TEST_SLOW_DISK=1. Test tooling, never shipped.
const SHIM = new URL('./slow-fs.mjs', import.meta.url).href

export async function resolve(specifier, context, next) {
  const fromShim = context.parentURL === SHIM
  if (!fromShim && specifier === 'node:fs/promises' && process.env.RK3326_TEST_SLOW_DISK === '1') {
    return { url: SHIM, shortCircuit: true, format: 'module' }
  }
  return next(specifier, context)
}
