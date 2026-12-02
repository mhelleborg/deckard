// Lets node --experimental-strip-types run the TypeScript sources: "./x.js" imports resolve to "./x.ts".
import { register } from "node:module";

register(
	"data:text/javascript," +
		encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); }
  catch (e) {
    if (specifier.startsWith(".") && specifier.endsWith(".js")) return next(specifier.slice(0, -3) + ".ts", context);
    throw e;
  }
}`),
	import.meta.url,
);
