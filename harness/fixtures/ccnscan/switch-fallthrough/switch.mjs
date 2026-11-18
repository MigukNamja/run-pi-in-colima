function label(kind) {
  switch (kind) {
    case "a":
    case "b":
      return "ab";
    case "c":
      return "c";
    default:
      return "?";
  }
}
