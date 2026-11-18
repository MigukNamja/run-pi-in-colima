const shape = (n) => ({ n, size: n > 0 ? 1 : 0 });

function usesShape(n) {
  return shape(n);
}
