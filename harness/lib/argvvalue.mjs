import assert from "node:assert/strict";

export function argValue(args, flag) {
  assert(Array.isArray(args), `argValue looked for ${JSON.stringify(flag)} inside ${JSON.stringify(args)}, and it searches that list with indexOf — anything else throws before the caller reads the value it asked for`);
  assert(flag?.length > 0, `argValue looked for ${JSON.stringify(flag)} on the command line, and indexOf of an empty flag matches the first argument whatever it is — two different flags then read as the same value`);
  const i = args.indexOf(flag);
  if (i < 0 || i + 1 >= args.length) return null;
  return args[i + 1];
}
