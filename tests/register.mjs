// Lets `node --test` load the app's TypeScript straight from lib/ without a
// build step: Node strips the types itself, and this hook adds the ".ts" that
// the app's extensionless imports ("./period") leave off.
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
      export async function resolve(specifier, context, next) {
        if ((specifier.startsWith(".") || specifier.startsWith("/")) && !/\\.[cm]?[jt]s$/.test(specifier)) {
          try { return await next(specifier + ".ts", context); } catch {}
        }
        return next(specifier, context);
      }
    `),
  import.meta.url
);
