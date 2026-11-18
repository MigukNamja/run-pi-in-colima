function braced(text) {
  const s = "} if (x) {";
  const t = '&& || ?? ?';
  return s + t + text;
}
