function greet(name, fallback) {
  const shown = `${name ?? `${fallback}`}`;
  const braces = { open: "{", close: "}" };
  return `${shown} ${braces.open}`;
}
