/**
 * Node ESM resolve hook for @material/material-color-utilities@0.4.0, whose
 * internal ESM imports omit file extensions (bundler-safe, but raw Node ESM
 * rejects them). Retries failed relative/file: specifiers with ".js".
 *
 * Usage: node --loader ./scripts/m3-extensionless-loader.mjs <script.mjs>
 */
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    if (specifier.startsWith(".") || specifier.startsWith("file:")) {
      return next(specifier + ".js", context);
    }
    throw err;
  }
}
